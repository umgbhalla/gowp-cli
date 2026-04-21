# 05 — Request Execution Engine

| Field   | Value |
|---------|-------|
| Status  | **Draft** |
| Authors | gws-mcp team |
| Created | 2026-04-16 |
| Depends | `04-discovery-tools.md`, `02-auth.md`, `03-multi-account.md` |
| Feeds   | `06-dynamic-workers.md`, `08-security.md` |

---

## 1. Purpose

This document specifies how the GWS MCP server constructs, validates, sends, and handles HTTP requests to Google Workspace APIs. It covers URL construction from Discovery path templates, parameter encoding, request body assembly, response handling (JSON, media, pagination, errors), rate limiting, retry strategy, and error translation to MCP error codes.

The execution engine is the runtime counterpart to the Discovery-driven tool registration specified in `04-discovery-tools.md`. While that document defines *what* tools exist, this document defines *how* a tool call becomes an HTTP request and its response becomes an MCP `CallToolResult`.

---

## 2. Goals and Non-Goals

### 2.1 Goals

1. Correctly construct Google API HTTP requests from MCP tool call parameters and Discovery metadata.
2. Handle path parameter substitution with proper percent-encoding.
3. Validate request bodies against Discovery schemas before sending.
4. Translate Google API error responses into structured MCP errors.
5. Support auto-pagination for list endpoints.
6. Support media uploads (multipart/related) and media downloads.
7. Enforce per-user, per-service rate limits.
8. Retry transient failures (429, 5xx) with exponential backoff.

### 2.2 Non-Goals

1. Implementing Google API client libraries. The engine uses raw HTTP via Discovery metadata.
2. Response post-processing beyond JSON serialization. The MCP client receives raw API responses.
3. Streaming large file uploads from client to Google (Phase 2 via Dynamic Workers; see `06-dynamic-workers.md`).

---

## 3. Request Lifecycle

Every tool call follows this sequence:

```
MCP Tool Call
    │
    ▼
┌─────────────────────────┐
│ 1. Resolve Method       │  Match tool name or discover params to RestMethod
│    (04-discovery §7)    │
└────────────┬────────────┘
             │
             ▼
┌─────────────────────────┐
│ 2. Resolve Account      │  Determine which Google account to use
│    (03-multi-account §6)│
└────────────┬────────────┘
             │
             ▼
┌─────────────────────────┐
│ 3. Validate Inputs      │  Check required params, type-check body
│    (this doc §6)        │
└────────────┬────────────┘
             │
             ▼
┌─────────────────────────┐
│ 4. Build URL            │  Substitute path params, collect query params
│    (this doc §4)        │
└────────────┬────────────┘
             │
             ▼
┌─────────────────────────┐
│ 5. Build HTTP Request   │  Set method, headers, auth, body
│    (this doc §7)        │
└────────────┬────────────┘
             │
             ▼
┌─────────────────────────┐
│ 6. Send Request         │  With retry on 429/5xx
│    (this doc §12)       │
└────────────┬────────────┘
             │
             ▼
┌─────────────────────────┐
│ 7. Handle Response      │  Parse JSON, handle media, paginate
│    (this doc §8–§9)     │
└────────────┬────────────┘
             │
             ▼
┌─────────────────────────┐
│ 8. Return MCP Result    │  CallToolResult with content items
│    (this doc §8.5)      │
└────────────────────────-┘
```

---

## 4. URL Construction

### 4.1 Base URL Resolution

The base URL for an API request is derived from the Discovery Document:

```
if doc.baseUrl is defined:
  baseUrl = doc.baseUrl
else:
  baseUrl = doc.rootUrl + doc.servicePath
```

Example: For Drive v3, `baseUrl = "https://www.googleapis.com/drive/v3/"`.

### 4.2 Path Template Selection

Discovery Documents provide two path representations:
- `path`: uses RFC 6570 URI template operators (e.g., `v1/{+name}`)
- `flatPath`: simplified form without RFC 6570 operators (e.g., `v1/{name}`)

The server MUST use the following selection algorithm:

```
function selectPathTemplate(method: RestMethod): string:
  if method.flatPath is defined:
    // Verify all path parameters are present as placeholders
    allMatch = true
    for (paramName, param) in method.parameters:
      if param.location == "path":
        if flatPath does not contain "{paramName}" and
           flatPath does not contain "{+paramName}":
          allMatch = false
          break
    if allMatch:
      return method.flatPath
  return method.path
```

**Rationale**: Some Discovery Documents have flatPath placeholders that don't match parameter names (e.g., Slides `presentations.get` uses `{presentationsId}` in flatPath but the parameter is `presentationId`). The fallback to `path` handles these mismatches. See `executor.rs` test `test_build_url_flatpath_fallback_on_mismatch`.

### 4.3 Path Parameter Substitution

Path templates contain placeholders in two forms:

| Placeholder | Meaning | Encoding Rule |
|-------------|---------|---------------|
| `{param}` | Standard substitution | Full percent-encoding (Section 5.1) |
| `{+param}` | Reserved expansion (RFC 6570) | Encode all characters EXCEPT `/` (Section 5.2) |

**Substitution algorithm** (pseudocode):

```
function renderPathTemplate(template: string, params: Record<string, unknown>): string:
  result = ""
  cursor = 0

  while cursor < template.length:
    openIdx = template.indexOf("{", cursor)
    if openIdx == -1:
      result += template.slice(cursor)
      break

    result += template.slice(cursor, openIdx)
    closeIdx = template.indexOf("}", openIdx)
    if closeIdx == -1:
      result += template.slice(openIdx)
      break

    token = template.slice(openIdx + 1, closeIdx)

    if token.startsWith("+"):
      key = token.slice(1)
      isReservedExpansion = true
    else:
      key = token
      isReservedExpansion = false

    value = params[key]
    if value is undefined:
      // Leave placeholder as-is (will be caught by validation in step 3)
      result += template.slice(openIdx, closeIdx + 1)
    else:
      valueStr = String(value)
      if isReservedExpansion:
        validateResourceName(valueStr)  // Rejects .., ?, #, control chars
        result += encodePathPreservingSlashes(valueStr)
      else:
        result += encodePathSegment(valueStr)

    cursor = closeIdx + 1

  return result
```

### 4.4 Full URL Assembly

```
function buildUrl(doc, method, params, isUpload):
  if isUpload:
    uploadPath = method.mediaUpload.protocols.simple.path
    renderedPath = renderPathTemplate(uploadPath, params)
    fullUrl = doc.rootUrl.trimEnd("/") + renderedPath
  else:
    baseUrl = resolveBaseUrl(doc)
    pathTemplate = selectPathTemplate(method)
    renderedPath = renderPathTemplate(pathTemplate, params)
    fullUrl = baseUrl + renderedPath

  return fullUrl
```

### 4.5 Query Parameter Collection

Parameters not consumed by path substitution become query parameters:

```
function collectQueryParams(method, params):
  pathParams = extractTemplatePathParameters(pathTemplate)
  queryParams = []

  for (key, value) in params:
    // Skip path parameters (already substituted)
    if key in pathParams:
      continue

    // Verify non-path params declared as "path" are actually in the template
    paramDef = method.parameters[key]
    if paramDef?.location == "path" and key not in pathParams:
      error("Path parameter '{key}' is not present in URL template")

    // Handle repeated parameters (expand arrays)
    if paramDef?.repeated and value is Array:
      for item in value:
        queryParams.push([key, String(item)])
      continue

    queryParams.push([key, String(value)])

  return queryParams
```

**Query parameter encoding**: Query parameters MUST be encoded by the HTTP client library (equivalent to `reqwest.query()` or the `URLSearchParams` API). The execution engine MUST NOT manually percent-encode query values.

---

## 5. Path Parameter Encoding

### 5.1 Standard Encoding (`{param}`)

For standard path placeholders, every character outside the unreserved set (RFC 3986 §2.3) MUST be percent-encoded:

```
Unreserved = ALPHA / DIGIT / "-" / "." / "_" / "~"
```

All other characters — including `/`, `!`, `#`, `?`, `{`, `}`, spaces, and Unicode — are encoded.

**Examples**:

| Input | Encoded |
|-------|---------|
| `abc123` | `abc123` |
| `hash#1!A1:B2` | `hash%231%21A1%3AB2` |
| `file with spaces` | `file%20with%20spaces` |
| `abc/123` | `abc%2F123` |
| `literal-{child}-value` | `literal%2D%7Bchild%7D%2Dvalue` |

### 5.2 Reserved Expansion (`{+param}`)

For reserved expansion placeholders, slashes (`/`) are preserved but all other special characters are encoded. Additionally, the value MUST be validated as a safe resource name before encoding.

**Validation rules** (MUST reject with an error):
- MUST NOT contain `..` segments (path traversal).
- MUST NOT contain `?` or `#` (URL-breaking characters).
- MUST NOT contain control characters (U+0000–U+001F, U+007F).

**Encoding**: Percent-encode all characters except `/` and the unreserved set.

**Examples**:

| Input | Result |
|-------|--------|
| `projects/p1/locations/us/topics/t1` | `projects/p1/locations/us/topics/t1` (unchanged) |
| `projects/p1 with space/topics/t1` | `projects/p1%20with%20space/topics/t1` |
| `projects/../../etc/passwd` | **ERROR**: path traversal detected |
| `projects/p1#frag?x=y` | **ERROR**: contains `?` or `#` |

### 5.3 Security Considerations

Path encoding is a critical security boundary. The server MUST:
1. Encode user-supplied values BEFORE embedding them in URLs.
2. Validate reserved-expansion values against path traversal.
3. Never allow raw user input to appear in a URL path unencoded.
4. Log and reject values containing control characters.

See `08-security.md` Section 4 for the full input validation threat model.

---

## 6. Request Validation

### 6.1 Required Parameter Enforcement

Before constructing the URL, the server MUST verify that all required parameters are present:

```
function validateRequiredParams(method, params):
  for (paramName, paramDef) in method.parameters:
    if paramDef.required and paramName not in params:
      error("Required parameter '{paramName}' is missing")

  // Also check parameterOrder for ordered path params
  for paramName in method.parameterOrder:
    paramDef = method.parameters[paramName]
    if paramDef?.required and paramDef?.location == "path":
      if paramName not in params:
        error("Required path parameter '{paramName}' is missing")
```

### 6.2 Parameter Type Validation

The server SHOULD validate parameter types before sending:

| Discovery Type | Valid JSON Types |
|---------------|-----------------|
| `string` | `string` |
| `integer` | `number` (integer), `string` (for int64/uint64) |
| `boolean` | `boolean` |

The server SHOULD warn (but not reject) when a parameter value doesn't match the expected type, since Google APIs sometimes accept coerced values.

### 6.3 Enum Validation

If a parameter declares `enum` values, the server MUST validate the provided value is in the allowed set:

```
if paramDef.enum and value not in paramDef.enum:
  error("Value '{value}' is not valid for '{paramName}'. Allowed: {paramDef.enum}")
```

### 6.4 Body Schema Validation

If the method declares a `request` schema reference and the tool call includes a `body`, the server MUST validate the body against the referenced schema in the Discovery Document.

**Validation rules**:

1. **Unknown properties**: If the body object contains keys not listed in the schema's `properties`, the server MUST reject with an error listing valid properties.
2. **Required properties**: If the schema declares `required` fields, they MUST be present.
3. **Type checking**: Each property's value MUST match the expected type (`string`, `integer`, `number`, `boolean`, `array`, `object`).
4. **Enum checking**: String properties with `enum` constraints MUST be validated.
5. **Nested objects**: Properties with `$ref` references MUST be validated recursively against the referenced schema.
6. **Array items**: Array properties with `items` schemas MUST validate each element.

**Validation algorithm** (pseudocode):

```
function validateBody(body: object, schemaName: string, doc: RestDescription):
  schema = doc.schemas[schemaName]
  if schema is null:
    error("Schema '{schemaName}' not found in Discovery document")

  errors = []
  validateObject(body, schema, doc, "$", errors)

  if errors.length > 0:
    error("Request body validation failed:\n" + errors.join("\n"))

function validateObject(value, schema, doc, path, errors):
  if schema.type == "object" or schema.properties is not empty:
    if value is not object:
      errors.push("{path}: Expected object, got {typeof value}")
      return

    validKeys = schema.properties.keys()

    // Check required
    for key in schema.required:
      if key not in value:
        errors.push("{path}: Missing required property '{key}'")

    // Check each provided key
    for (key, val) in value:
      if key not in validKeys:
        errors.push("{path}.{key}: Unknown property. Valid: {validKeys}")
        continue
      propSchema = schema.properties[key]
      validateProperty(val, propSchema, doc, "{path}.{key}", errors)

function validateProperty(value, propSchema, doc, path, errors):
  // Resolve $ref
  if propSchema.$ref:
    validateObject(value, doc.schemas[propSchema.$ref], doc, path, errors)
    return

  // Type check
  if propSchema.type:
    if not typeMatches(value, propSchema.type):
      errors.push("{path}: Expected '{propSchema.type}', got {typeof value}")
      return

  // Enum check
  if propSchema.enum and value is string:
    if value not in propSchema.enum:
      errors.push("{path}: '{value}' not in allowed values {propSchema.enum}")

  // Recurse into arrays
  if propSchema.type == "array" and propSchema.items:
    for (i, item) in value:
      validateProperty(item, propSchema.items, doc, "{path}[{i}]", errors)

  // Recurse into nested objects
  if propSchema.type == "object" and propSchema.properties is not empty:
    if value is object:
      validateObject(value, propSchema, doc, path, errors)
```

### 6.5 Validation Errors as MCP Errors

Validation failures MUST be returned as MCP errors with `isError: true` and a descriptive message. They MUST NOT be sent as HTTP requests to Google.

```json
{
  "content": [{
    "type": "text",
    "text": "Validation error: Required path parameter 'fileId' is missing. Provide it in the tool call parameters."
  }],
  "isError": true
}
```

---

## 7. HTTP Request Construction

### 7.1 Method Selection

The HTTP method is taken directly from `RestMethod.httpMethod`:

| `httpMethod` | HTTP Verb |
|-------------|-----------|
| `GET` | `GET` |
| `POST` | `POST` |
| `PUT` | `PUT` |
| `PATCH` | `PATCH` |
| `DELETE` | `DELETE` |

Any other value MUST be rejected with an internal error.

### 7.2 Headers

Every request MUST include:

| Header | Value | Notes |
|--------|-------|-------|
| `Authorization` | `Bearer {access_token}` | From resolved account (see `03-multi-account.md` §5) |
| `Content-Type` | `application/json` | When body is present (non-upload) |
| `Content-Length` | `0` | For POST/PUT/PATCH with no body and no upload |
| `x-goog-user-project` | `{project_id}` | Only emitted when `quota_mode=tenant_project`. Default `quota_mode=shared_project` omits this header. See §14. |

### 7.3 Request Body

If the method declares a `request` schema and the tool call includes `body`:
1. Serialize the `body` object as JSON.
2. Set `Content-Type: application/json`.
3. Set the serialized JSON as the request body.

If the method is POST/PUT/PATCH but no `body` is provided and no upload is present:
1. Set `Content-Length: 0`.
2. Send no body.

### 7.4 Media Uploads (Multipart/Related)

When the method supports media upload (`supportsMediaUpload: true`) and the tool call includes upload content:

1. Construct a `multipart/related` body with two parts:
   - **Part 1**: JSON metadata (`Content-Type: application/json; charset=UTF-8`)
   - **Part 2**: Media content (`Content-Type: {resolved_mime}`)
2. Use the upload endpoint from `method.mediaUpload.protocols.simple.path`.
3. Add `uploadType=multipart` query parameter.
4. Set the `Content-Type` header to `multipart/related; boundary={boundary}`.

**Boundary generation**: `gws_boundary_{random_hex_16}` — a 16-character random hex suffix.

**MIME type resolution** priority:
1. Explicit `contentType` parameter (if provided by the tool call).
2. File extension inference.
3. Metadata `mimeType` field (from body).
4. Fallback: `application/octet-stream`.

**MIME type sanitization**: All resolved MIME types MUST have control characters (CR, LF) stripped to prevent header injection.

**Multipart body structure**:

```
--{boundary}\r\n
Content-Type: application/json; charset=UTF-8\r\n
\r\n
{metadata_json}\r\n
--{boundary}\r\n
Content-Type: {media_mime}\r\n
\r\n
{media_bytes}\r\n
--{boundary}--\r\n
```

### 7.5 Media Upload via R2 Staging (Phase 2)

For large file uploads in the MCP context (where the MCP client cannot stream file bytes directly), Phase 2 introduces R2-based staging:

1. The MCP server provides a signed upload URL to R2.
2. The client uploads the file to R2.
3. The server streams from R2 to Google's upload endpoint.

This is specified in `06-dynamic-workers.md` Section 4. Phase 1 supports only metadata-based file creation (no media bytes via MCP transport).

### 7.6 Quota attribution (`quota_mode`)

Google API calls can optionally attribute quota and billing to a caller-owned
project via the `x-goog-user-project` header. The server supports two modes,
selected per deployment (and overridable per tenant by operator policy):

| Mode (value)        | `x-goog-user-project` emitted? | Quota attribution                                    | When to use                                                |
|---------------------|--------------------------------|------------------------------------------------------|------------------------------------------------------------|
| `shared_project` (default) | No                      | Hosted deployment's GCP project(s) carry quota.      | Default hosted `gws-mcp` service. Zero-gcloud for users.   |
| `tenant_project`    | Yes (tenant-configured project) | Tenant's own GCP project carries quota.             | Enterprise / BYO-client tenants needing quota isolation.   |

**Requirements:**

- In `shared_project` mode the server MUST NOT emit `x-goog-user-project`.
- In `tenant_project` mode the server MUST validate the configured project ID
  using `validateResourceName()` (see `08-security §5.3`) before every request.
- The mode defaults to `shared_project`; switching to `tenant_project` is an
  operator / admin-console action, never a runtime tool-call parameter.
- This contract works with `auth_mode` (see `03-multi-account.md §2.3`): a
  BYO-client (`auth_mode=byo_client`) deployment SHOULD typically also run
  `quota_mode=tenant_project`.

---

## 8. Response Handling

### 8.1 Success Responses (2xx)

#### JSON Responses

When the response `Content-Type` is `application/json` or `text/json`:

1. Parse the response body as JSON.
2. Return as an MCP `CallToolResult` with a single `text` content item:

```json
{
  "content": [{
    "type": "text",
    "text": "{stringified_json}"
  }],
  "isError": false
}
```

The server MUST pretty-print the JSON for readability. Maximum response size: 1 MB of stringified JSON. If the response exceeds this limit, the server MUST truncate and include a `_truncated: true` annotation.

#### Media Downloads

When the response `Content-Type` is NOT JSON (e.g., `application/pdf`, `image/png`):

1. If the response is small (≤ 256 KB), return as base64-encoded `resource` content:

```json
{
  "content": [{
    "type": "resource",
    "resource": {
      "uri": "data:{mimeType};name={filename}",
      "mimeType": "{mimeType}",
      "blob": "{base64_content}"
    }
  }]
}
```

2. If the response is large (> 256 KB), store in R2 and return a reference:

```json
{
  "content": [{
    "type": "text",
    "text": "{\"status\":\"downloaded\",\"mimeType\":\"application/pdf\",\"bytes\":524288,\"downloadUrl\":\"https://...\"}"
  }]
}
```

### 8.2 Empty Responses

Some API methods (e.g., DELETE) return `204 No Content` or an empty body:

```json
{
  "content": [{
    "type": "text",
    "text": "{\"status\":\"success\",\"httpStatus\":204}"
  }]
}
```

### 8.3 Response Field Masking

If the tool call includes a `fields` parameter, it is passed as a query parameter to Google. Google returns only the requested fields. The server does not perform any server-side field filtering — it relies entirely on Google's `fields` parameter support.

### 8.4 Content-Type Detection

The server determines response type by checking the `Content-Type` header:

```
function isJsonResponse(contentType: string): boolean:
  return contentType.includes("application/json") or
         contentType.includes("text/json") or
         contentType == ""  // Treat empty content-type as JSON (Google sometimes omits it)
```

### 8.5 MCP CallToolResult Format

All tool responses MUST conform to the MCP `CallToolResult` schema:

```typescript
interface CallToolResult {
  content: Array<TextContent | ImageContent | AudioContent | ResourceContent>;
  isError?: boolean;
  _meta?: Record<string, unknown>;
}
```

The `_meta` field MAY include:
- `httpStatus`: The HTTP status code.
- `httpMethod`: The HTTP method used.
- `apiMethod`: The Discovery method ID.
- `latencyMs`: Request round-trip time in milliseconds.
- `pagesFetched`: Number of pages fetched (for paginated responses).

---

## 9. Pagination

### 9.1 nextPageToken Protocol

Google APIs use a cursor-based pagination pattern:
- List responses include a `nextPageToken` field when more results are available.
- The client sends `pageToken={nextPageToken}` as a query parameter to fetch the next page.

### 9.2 Auto-Pagination

The MCP server supports automatic pagination when the tool call includes `pageAll: true`:

```
function executeWithPagination(doc, method, params, body, account, options):
  allResults = []
  pageToken = null
  pagesFetched = 0
  maxPages = options.pageLimit or 10

  loop:
    if pageToken:
      params["pageToken"] = pageToken

    response = executeHttpRequest(doc, method, params, body, account)
    json = parseJSON(response.body)

    allResults.push(json)
    pagesFetched += 1

    nextToken = json["nextPageToken"]
    if nextToken is null or pagesFetched >= maxPages:
      break

    pageToken = nextToken

    // Rate-limit inter-page requests
    if options.pageDelay > 0:
      await sleep(options.pageDelay)

  // Return results as NDJSON (one JSON object per line)
  return {
    content: [{
      type: "text",
      text: allResults.map(r => JSON.stringify(r)).join("\n")
    }],
    _meta: { pagesFetched }
  }
```

### 9.3 Pagination Configuration

The following parameters control pagination behavior:

| Parameter | Type | Default | Description |
|-----------|------|---------|-------------|
| `pageAll` | `boolean` | `false` | Enable auto-pagination |
| `pageLimit` | `integer` | `10` | Maximum pages to fetch |
| `pageDelay` | `integer` | `100` | Delay between pages (ms) |

These parameters MUST be included in every Tier 1 tool that corresponds to a list method (methods whose response schema contains `nextPageToken`).

### 9.4 Pagination Safety

The server MUST enforce a hard upper bound of 100 pages per tool call, regardless of the `pageLimit` parameter. This prevents runaway pagination that could exhaust rate limits or Worker CPU time.

---

## 10. Error Handling

### 10.1 Google API Error Format

Google APIs return errors in a standard format:

```json
{
  "error": {
    "code": 403,
    "message": "The caller does not have permission.",
    "status": "PERMISSION_DENIED",
    "errors": [{
      "message": "The caller does not have permission.",
      "domain": "global",
      "reason": "forbidden"
    }]
  }
}
```

**Reason extraction**: The `reason` is found at `error.errors[0].reason` or `error.reason` (some APIs use the top-level form). The server MUST check both locations.

### 10.2 Google API Error → MCP Error Translation

| Google HTTP Status | Google Reason | MCP `isError` | MCP Error Code | User-Facing Message |
|-------------------|---------------|----------------|----------------|---------------------|
| 400 | `badRequest` | `true` | `InvalidParams` | Original Google message |
| 400 | `invalidArgument` | `true` | `InvalidParams` | Original Google message |
| 401 | `authError` | `true` | `InvalidRequest` | "Authentication failed. Token may be expired. Try reconnecting the Google account." |
| 403 | `forbidden` | `true` | `InvalidRequest` | Original Google message |
| 403 | `accessNotConfigured` | `true` | `InvalidRequest` | "This API is temporarily unavailable. A support incident has been logged (id: {incident_id})." (see Section 10.3) |
| 403 | `rateLimitExceeded` | `true` | `InvalidRequest` | "Google API rate limit exceeded. Try again in a moment." |
| 403 | `userRateLimitExceeded` | `true` | `InvalidRequest` | "Per-user rate limit exceeded. Try again in a moment." |
| 404 | `notFound` | `true` | `InvalidParams` | Original Google message |
| 409 | `conflict` | `true` | `InvalidRequest` | Original Google message |
| 429 | (any) | — | — | Retried automatically (Section 12) |
| 500 | `backendError` | — | — | Retried automatically (Section 12) |
| 503 | `serviceUnavailable` | — | — | Retried automatically (Section 12) |

### 10.3 API Not Enabled Error

When Google returns `reason: "accessNotConfigured"`, this indicates an
operator configuration issue with the hosted deployment — **not** a user setup
step. End users MUST NOT be instructed to enable APIs in the Google Cloud
Console. The server MUST:

1. Generate an opaque `incident_id` (e.g., ULID) and return a user-safe
   message: `"This API is temporarily unavailable. A support incident has
   been logged (id: {incident_id})."`
2. Extract the underlying enable URL from the Google message **only for
   operator telemetry** using pattern matching, and log it server-side with
   the `incident_id`:
   - Look for `"visiting "` followed by an `http` URL.
   - Trim trailing punctuation (`.`, `,`, `)`, etc.).
3. Never surface the enable URL to the MCP client.

```
function extractEnableUrlForLogging(message: string): string | null:
  idx = message.indexOf("visiting ")
  if idx == -1: return null

  urlStart = idx + "visiting ".length
  urlEnd = message.indexOf(" ", urlStart)
  url = message.slice(urlStart, urlEnd or message.length)
  url = url.trimEnd(".,;:)]\"'")

  if url.startsWith("http"):
    return url
  return null
```

This preserves operator visibility while enforcing the zero-gcloud end-user
contract (see `00-overview.md` G-10 / NG-6).

### 10.4 Auth Error Handling

When the server receives a 401 or 403 and no Google credentials were available for the account:

```json
{
  "content": [{
    "type": "text",
    "text": "Access denied. No Google account connected. Use the google_connect_account tool to link a Google account."
  }],
  "isError": true
}
```

When credentials existed but the request was still rejected (expired/revoked token):

```json
{
  "content": [{
    "type": "text",
    "text": "Authentication failed: Request had invalid authentication credentials. The Google account may need to be reconnected. Use google_account_status to check, or google_connect_account to re-authorize."
  }],
  "isError": true
}
```

### 10.5 MCP Error Response Format

All error responses MUST use the `isError: true` pattern:

```json
{
  "content": [{
    "type": "text",
    "text": "{\"error\":{\"code\":404,\"message\":\"File not found: abc123\",\"reason\":\"notFound\"}}"
  }],
  "isError": true
}
```

The text content MUST be a JSON-serialized error object to enable structured parsing by MCP clients that support it.

---

## 11. Rate Limiting

### 11.1 Per-User, Per-Service Limits

The server MUST enforce rate limits to prevent a single user from exhausting Google API quotas:

| Scope | Window | Limit | Notes |
|-------|--------|-------|-------|
| Per-user, per-service | 1 minute | 60 requests | Covers individual API calls |
| Per-user, global | 1 minute | 200 requests | Across all services |
| Per-user, per-service | 1 day | 10,000 requests | Daily budget |

### 11.2 Implementation

Rate limit state is tracked using Cloudflare's Rate Limiting API or a simple KV-backed counter:

```
KV key: "ratelimit:{tenantId}:{service}:{window}"
Value: { count: number, resetAt: number }
```

When a rate limit is exceeded, the server MUST return:

```json
{
  "content": [{
    "type": "text",
    "text": "Rate limit exceeded for drive. Try again in 45 seconds."
  }],
  "isError": true,
  "_meta": { "retryAfterSeconds": 45 }
}
```

### 11.3 Google's Own Rate Limits

Google APIs enforce their own per-user and per-project rate limits. When Google returns 429 or `rateLimitExceeded`, the server retries (Section 12) rather than immediately returning an error.

---

## 12. Retry Strategy

### 12.1 Retryable Conditions

The server MUST retry on:

| HTTP Status | Condition | Max Retries |
|-------------|-----------|-------------|
| 429 | Too Many Requests | 3 |
| 500 | Internal Server Error | 2 |
| 502 | Bad Gateway | 2 |
| 503 | Service Unavailable | 2 |

The server MUST NOT retry on:
- 400, 401, 403, 404, 409 (client errors).
- Any 2xx response.
- Validation errors (never sent to Google).

### 12.2 Exponential Backoff

```
function calculateBackoff(attempt: number, baseMs: number = 1000): number:
  delay = baseMs * (2 ** attempt)
  jitter = random(0, delay * 0.5)
  return min(delay + jitter, 30000)  // Cap at 30 seconds
```

| Attempt | Base Delay | Jitter Range | Effective Range |
|---------|-----------|--------------|-----------------|
| 0 | 1s | 0–500ms | 1.0–1.5s |
| 1 | 2s | 0–1s | 2.0–3.0s |
| 2 | 4s | 0–2s | 4.0–6.0s |

### 12.3 Retry-After Header

If Google includes a `Retry-After` header (in seconds), the server MUST use it instead of the calculated backoff, subject to the 30-second cap.

### 12.4 Retry Budget

The total time spent retrying a single tool call MUST NOT exceed 60 seconds. If retries are exhausted or the budget is exceeded, the server returns the last error to the MCP client.

---

## 13. Dry Run Mode

The server MAY support a `dryRun: true` parameter on tool calls. When enabled:

1. Validate all inputs (params, body) normally.
2. Construct the URL normally.
3. **Do NOT send the HTTP request.**
4. Return the would-be request details:

```json
{
  "content": [{
    "type": "text",
    "text": "{\"dryRun\":true,\"url\":\"https://www.googleapis.com/drive/v3/files/abc123\",\"method\":\"GET\",\"queryParams\":[[\"fields\",\"name,size\"]],\"body\":null}"
  }]
}
```

This enables AI agents to preview requests before executing them, particularly useful for destructive operations.

---

## 14. Observability

### 14.1 Request Logging

Every API request MUST be logged with structured fields:

| Field | Description |
|-------|-------------|
| `tenantId` | Authenticated tenant identifier |
| `account` | Google account email used |
| `apiMethod` | Discovery method ID (e.g., `drive.files.list`) |
| `httpMethod` | HTTP verb |
| `httpStatus` | Response status code |
| `latencyMs` | Round-trip time |
| `isUpload` | Whether the request was a media upload |
| `page` | Page number (for paginated requests) |
| `retryAttempt` | Retry attempt number (0 for first try) |
| `error` | Error reason (if applicable) |

### 14.2 Latency Tracking

Request latency SHOULD be returned in `_meta.latencyMs` for every tool call response. This enables MCP clients to monitor API performance.

### 14.3 Error Logging

Error responses MUST be logged at `WARN` level (client errors) or `ERROR` level (server errors / retries exhausted).

---

## 15. Conformance Checklist

### 15.1 URL Construction

- [ ] Base URL resolved from `baseUrl` or `rootUrl + servicePath` (Section 4.1).
- [ ] Path template selection prefers `flatPath` with parameter-match validation; falls back to `path` (Section 4.2).
- [ ] Standard path parameters (`{param}`) are fully percent-encoded (Section 5.1).
- [ ] Reserved expansion parameters (`{+param}`) preserve slashes and validate against traversal (Section 5.2).
- [ ] Upload URLs use `mediaUpload.protocols.simple.path` with path parameter substitution (Section 4.4).
- [ ] Query parameters are collected from non-path params and encoded by the HTTP client (Section 4.5).
- [ ] Repeated parameters expand arrays into multiple query entries (Section 4.5).

### 15.2 Request Validation

- [ ] Required parameters are enforced before URL construction (Section 6.1).
- [ ] Enum parameters are validated against allowed values (Section 6.3).
- [ ] Request bodies are validated against Discovery schemas recursively (Section 6.4).
- [ ] Validation errors return MCP `isError: true` without sending HTTP requests (Section 6.5).

### 15.3 HTTP Request

- [ ] Correct HTTP method from `RestMethod.httpMethod` (Section 7.1).
- [ ] `Authorization: Bearer {token}` header on every request (Section 7.2).
- [ ] `Content-Length: 0` for bodyless POST/PUT/PATCH (Section 7.3).
- [ ] Multipart/related uploads with correct boundary and MIME resolution (Section 7.4).
- [ ] MIME types sanitized to strip control characters (Section 7.4).

### 15.4 Response Handling

- [ ] JSON responses returned as pretty-printed text content (Section 8.1).
- [ ] Small media responses (≤ 256 KB) returned as base64 resource content (Section 8.1).
- [ ] Empty/204 responses return success status (Section 8.2).
- [ ] MCP `_meta` includes `httpStatus`, `latencyMs`, `apiMethod` (Section 8.5).

### 15.5 Pagination

- [ ] Auto-pagination via `pageAll` parameter with `pageLimit` and `pageDelay` (Section 9.2).
- [ ] Hard upper bound of 100 pages per tool call (Section 9.4).
- [ ] Paginated results returned as NDJSON (Section 9.2).

### 15.6 Error Handling

- [ ] Google API errors parsed from `error.errors[0].reason` and `error.reason` (Section 10.1).
- [ ] Error translation table implemented (Section 10.2).
- [ ] `accessNotConfigured` errors extract enable URL (Section 10.3).
- [ ] Auth errors include reconnection instructions (Section 10.4).
- [ ] All errors use `isError: true` with JSON-serialized error text (Section 10.5).

### 15.7 Rate Limiting and Retries

- [ ] Per-user, per-service rate limits enforced (Section 11.1).
- [ ] Rate limit exceeded returns `retryAfterSeconds` in `_meta` (Section 11.2).
- [ ] Retries on 429, 500, 502, 503 with exponential backoff (Section 12.1–12.2).
- [ ] `Retry-After` header respected (Section 12.3).
- [ ] Total retry budget capped at 60 seconds (Section 12.4).

### 15.8 Observability

- [ ] Structured request logging with all fields in Section 14.1.
- [ ] Latency returned in `_meta.latencyMs` (Section 14.2).
- [ ] Error responses logged at WARN/ERROR level (Section 14.3).

---

## 16. Open Questions

1. **Request body size limits**: Should the server enforce a maximum body size for tool calls? Current Cloudflare Worker limits: 128 MB for request body (paid plan). Google API limits vary by service.

2. **Response truncation threshold**: The 1 MB limit for JSON responses (Section 8.1) is arbitrary. Should it be configurable per-service? Some APIs (e.g., Sheets bulk reads) can return very large responses.

3. **Streaming responses**: Should the server support SSE-based streaming for long-running operations (e.g., large file exports)? This would require MCP protocol extensions.

4. **Batch requests**: Google's batch API (`POST /batch`) allows multiple API calls in a single HTTP request. Should the server support batch execution for efficiency?

5. **Model Armor integration**: Model Armor sanitization of responses can be enforced server-side (increased latency, policy centralized) or delegated to the MCP client. Decide between these two; the spec already allows server-side enforcement via `SANITIZE_TEMPLATE` / `SANITIZE_MODE` in `08-security §5.5`.
