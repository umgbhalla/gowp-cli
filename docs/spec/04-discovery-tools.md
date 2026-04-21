# 04 — Discovery-Driven Tool Generation

| Field   | Value |
|---------|-------|
| Status  | **Draft** |
| Authors | gws-mcp team |
| Created | 2026-04-16 |
| Depends | `00-overview.md`, `02-auth.md`, `03-multi-account.md` |
| Feeds   | `05-execution.md`, `06-dynamic-workers.md` |

---

## 1. Purpose

This document specifies how the GWS MCP server generates MCP tools from Google API Discovery Documents at runtime. It defines the Discovery domain model, tool naming conventions, tiered exposure strategy, parameter-to-schema mapping, caching architecture, and tool annotation rules.

The core design principle is: **the server never hardcodes Google API surface**. All tool definitions — names, descriptions, parameters, response schemas — are derived from Discovery Documents fetched and cached from Google's Discovery Service. The only manual input is the Service Registry (Section 5), which maps friendly aliases to Discovery API identifiers.

---

## 2. Goals and Non-Goals

### 2.1 Goals

1. Expose Google Workspace APIs as MCP tools without per-API code generation.
2. Provide a curated Tier 1 tool set (~30 tools) for the most common operations.
3. Provide a meta-tool (`google_workspace_discover`) for ad-hoc access to any Discovery method.
4. Map Google Discovery parameter definitions to valid MCP `inputSchema` (JSON Schema).
5. Cache Discovery Documents efficiently across a multi-tenant Cloudflare Worker.
6. Apply correct MCP tool annotations (`readOnlyHint`, `destructiveHint`, `idempotentHint`) from HTTP method semantics.

### 2.2 Non-Goals

1. Wrapping every Google Cloud API. Only Workspace-centric services listed in the Service Registry (Section 5) are exposed.
2. Schema-level validation of request bodies at tool-registration time. Validation happens at execution time (see `05-execution.md` Section 6).
3. Google API client library generation. This server calls Google APIs via raw HTTP using Discovery metadata.

---

## 3. Discovery Domain Model

The Google API Discovery Service exposes a JSON document for each API that fully describes its resources, methods, parameters, and schemas. This section defines the types the MCP server MUST parse.

### 3.1 RestDescription (Top-Level Document)

The root object of a Discovery Document.

```
RestDescription
├── name: string              // API identifier, e.g. "drive"
├── version: string           // API version, e.g. "v3"
├── title: string?            // Human-readable name, e.g. "Google Drive API"
├── description: string?      // API description
├── rootUrl: string           // API root, e.g. "https://www.googleapis.com/"
├── servicePath: string       // Path prefix, e.g. "drive/v3/"
├── baseUrl: string?          // If present, overrides rootUrl + servicePath
├── resources: Map<string, RestResource>
├── schemas: Map<string, JsonSchema>      // Request/response body types
├── parameters: Map<string, MethodParameter>  // Global query parameters
└── auth: AuthDescription?    // OAuth2 scope definitions
```

**Invariant**: `baseUrl`, if absent, is computed as `rootUrl + servicePath`. Implementations MUST apply this fallback.

### 3.2 RestResource

A named API resource, which contains methods and/or nested sub-resources.

```
RestResource
├── methods: Map<string, RestMethod>
└── resources: Map<string, RestResource>   // Recursive nesting
```

Example: `drive.resources["files"]` contains methods `list`, `get`, `create`, `update`, `delete`, and sub-resource `permissions`.

### 3.3 RestMethod

A single API operation.

```
RestMethod
├── id: string?               // Canonical ID, e.g. "drive.files.list"
├── description: string?      // Human-readable purpose
├── httpMethod: string         // "GET", "POST", "PUT", "PATCH", "DELETE"
├── path: string              // URL template with RFC 6570 operators, e.g. "files/{fileId}"
├── flatPath: string?         // Simplified template (no RFC 6570 operators)
├── parameters: Map<string, MethodParameter>
├── parameterOrder: string[]  // Ordered list of required path parameters
├── request: SchemaRef?       // Request body schema reference
├── response: SchemaRef?      // Response body schema reference
├── scopes: string[]          // Required OAuth2 scopes
├── supportsMediaDownload: boolean
├── supportsMediaUpload: boolean
└── mediaUpload: MediaUpload? // Upload endpoint metadata
```

### 3.4 MethodParameter

A single parameter definition, used for both method-level and global parameters.

```
MethodParameter
├── type: string?             // "string", "integer", "boolean"
├── description: string?
├── location: string?         // "path" or "query"
├── required: boolean
├── format: string?           // "int32", "int64", "uint32", "date-time", etc.
├── default: string?          // Default value as string
├── enum: string[]?           // Allowed values
├── enumDescriptions: string[]?
├── repeated: boolean         // If true, accepts arrays (multiple query params)
├── minimum: string?          // Min value (as string, for integers)
├── maximum: string?          // Max value (as string, for integers)
└── deprecated: boolean
```

### 3.5 JsonSchema and JsonSchemaProperty

Used for request/response body definitions. See `05-execution.md` Section 6 for how the server validates bodies against these schemas at execution time.

```
JsonSchema
├── id: string?               // Schema name, e.g. "File"
├── type: string?             // "object", "array", etc.
├── description: string?
├── properties: Map<string, JsonSchemaProperty>
├── $ref: string?             // Reference to another schema by name
├── items: JsonSchemaProperty? // For arrays
├── required: string[]
└── additionalProperties: JsonSchemaProperty?

JsonSchemaProperty
├── type: string?
├── description: string?
├── $ref: string?
├── format: string?
├── items: JsonSchemaProperty?
├── properties: Map<string, JsonSchemaProperty>
├── readOnly: boolean
├── default: string?
├── enum: string[]?
└── additionalProperties: JsonSchemaProperty?
```

### 3.6 SchemaRef

A reference from a method to a schema.

```
SchemaRef
├── $ref: string?             // Schema name, e.g. "File"
└── parameterName: string?    // For media uploads
```

### 3.7 MediaUpload

```
MediaUpload
├── protocols: { simple: { path: string, multipart: boolean? }? }?
└── accept: string[]?         // Accepted MIME types, e.g. ["image/*", "application/pdf"]
```

---

## 4. Tool Naming Convention

### 4.1 Canonical Name Format

Every tool name MUST follow this pattern:

```
{service}_{resource}_{method}
```

Where:
- `{service}` is the primary alias from the Service Registry (Section 5).
- `{resource}` is the resource name from the Discovery Document, with nested resources flattened using underscores.
- `{method}` is the method name from the Discovery Document.

All segments are lowercase. Hyphens in resource names are converted to underscores.

### 4.2 Examples

| Discovery `method.id`                  | MCP Tool Name                         |
|----------------------------------------|---------------------------------------|
| `drive.files.list`                     | `drive_files_list`                    |
| `drive.files.get`                      | `drive_files_get`                     |
| `drive.permissions.create`             | `drive_permissions_create`            |
| `gmail.users.messages.list`            | `gmail_users_messages_list`           |
| `gmail.users.messages.send`            | `gmail_users_messages_send`           |
| `sheets.spreadsheets.values.get`       | `sheets_spreadsheets_values_get`      |
| `calendar.events.list`                 | `calendar_events_list`                |
| `admin.activities.list` (reports)      | `reports_activities_list`             |

### 4.3 Nested Resource Flattening

For resources nested more than one level, each level is joined with an underscore:

```
Discovery path:  gmail → users → messages → attachments → get
MCP tool name:   gmail_users_messages_attachments_get
```

### 4.4 Disambiguation

If two services produce the same tool name (unlikely given service prefixes), the server MUST reject the collision at startup and log an error. This is a configuration bug in the Service Registry.

### 4.5 Composite Tool Naming (Tier 3)

Composite tools (Section 7.3) use the pattern:

```
{service}_{verb}
```

Examples: `gmail_send`, `drive_upload`, `sheets_read_range`. These names are manually assigned and MUST NOT collide with any Discovery-derived tool name.

---

## 5. Service Registry

The Service Registry maps friendly aliases to Google Discovery API identifiers. It is the single source of truth for which APIs the MCP server exposes. This table is defined normatively in this specification and versioned here (compatibility fixture: `service-registry-v1.json`).

### 5.1 Registry Table

| Alias | API Name | Version | Description |
|-------|----------|---------|-------------|
| `drive` | `drive` | `v3` | Manage files, folders, and shared drives |
| `sheets` | `sheets` | `v4` | Read and write spreadsheets |
| `gmail` | `gmail` | `v1` | Send, read, and manage email |
| `calendar` | `calendar` | `v3` | Manage calendars and events |
| `docs` | `docs` | `v1` | Read and write Google Docs |
| `slides` | `slides` | `v1` | Read and write presentations |
| `tasks` | `tasks` | `v1` | Manage task lists and tasks |
| `people` | `people` | `v1` | Manage contacts and profiles |
| `chat` | `chat` | `v1` | Manage Chat spaces and messages |
| `classroom` | `classroom` | `v1` | Manage classes, rosters, and coursework |
| `forms` | `forms` | `v1` | Read and write Google Forms |
| `keep` | `keep` | `v1` | Manage Google Keep notes |
| `meet` | `meet` | `v2` | Manage Google Meet conferences |
| `events` | `workspaceevents` | `v1` | Subscribe to Google Workspace events |
| `reports` | `admin` | `reports_v1` | Audit logs and usage reports |
| `modelarmor` | `modelarmor` | `v1` | Filter user-generated content for safety |
| `script` | `script` | `v1` | Manage Google Apps Script projects |

**Note**: `workflow` is intentionally omitted — it is not a Google Discovery API service. The `admin-reports` alternate alias is collapsed to `reports` as the primary alias.

### 5.2 Registry Data Structure

```typescript
interface ServiceEntry {
  alias: string;            // Primary alias used in tool names
  apiName: string;          // Discovery API identifier
  version: string;          // Discovery API version
  description: string;      // Human-readable purpose
  tier1Methods?: string[];  // Curated Tier 1 method IDs (Section 7.1)
}
```

### 5.3 Extensibility

New services MAY be added to the registry without code changes by:
1. Adding an entry to the registry data file (JSON or TypeScript constant).
2. Redeploying the Worker.

The server MUST validate at startup that every registered service's Discovery Document is fetchable.

### 5.4 Discovery URL Resolution

The server MUST attempt two URL patterns for each service, in order:

```
1. https://www.googleapis.com/discovery/v1/apis/{apiName}/{version}/rest
2. https://{apiName}.googleapis.com/$discovery/rest?version={version}
```

Pattern 2 is required for newer APIs (Forms, Keep, Meet) that use the `$discovery/rest` endpoint.

---

## 6. Parameter Mapping: Discovery → MCP inputSchema

Each MCP tool's `inputSchema` is a JSON Schema object generated from the corresponding `RestMethod`'s parameter definitions. This section specifies the mapping rules.

### 6.1 Top-Level Schema Structure

For every tool, the `inputSchema` is a JSON Schema `object` with properties derived from the method's parameters plus optional `body` and `account` fields.

```json
{
  "type": "object",
  "properties": {
    "fileId": {
      "type": "string",
      "description": "The ID of the file."
    },
    "fields": {
      "type": "string",
      "description": "Selector specifying which fields to include in the response."
    },
    "body": {
      "type": "object",
      "description": "Request body (JSON). See schema: File"
    },
    "account": {
      "type": "string",
      "description": "Google account email to use. Defaults to the tenant's default account."
    }
  },
  "required": ["fileId"]
}
```

### 6.2 Parameter Type Mapping

| Discovery `type` | Discovery `format` | JSON Schema `type` | JSON Schema `format` |
|-------------------|--------------------|--------------------|----------------------|
| `string`          | —                  | `string`           | —                    |
| `string`          | `int64`            | `string`           | `int64` (note 1)     |
| `string`          | `uint64`           | `string`           | `uint64` (note 1)    |
| `string`          | `date-time`        | `string`           | `date-time`          |
| `string`          | `byte`             | `string`           | `byte` (base64)      |
| `integer`         | `int32`            | `integer`          | `int32`              |
| `integer`         | `uint32`           | `integer`          | —                    |
| `boolean`         | —                  | `boolean`          | —                    |

**Note 1**: Google uses `string` type with `int64`/`uint64` format because JSON numbers cannot reliably represent 64-bit integers. The MCP schema preserves this as a string type with a format hint.

### 6.3 Enum Parameters

When a Discovery parameter defines `enum` values, the MCP schema MUST include them:

```json
{
  "type": "string",
  "enum": ["OWNER", "ORGANIZER", "WRITER", "COMMENTER", "READER"],
  "description": "The role granted by this permission."
}
```

If `enumDescriptions` are present, they SHOULD be appended to the `description` field.

### 6.4 Repeated Parameters

When `repeated: true`, the parameter is represented as an array:

```json
{
  "type": "array",
  "items": { "type": "string" },
  "description": "Metadata headers to include (can be specified multiple times)."
}
```

### 6.5 Default Values

When a parameter defines a `default`, it SHOULD be included as `"default"` in the JSON Schema.

### 6.6 Required vs Optional

A parameter is marked `required` in the MCP `inputSchema` if and only if `MethodParameter.required == true`.

### 6.7 Deprecated Parameters

When `deprecated: true`, the parameter SHOULD be included in the schema with `"deprecated": true` and a note in the description: `"(Deprecated) ..."`.

### 6.8 The `body` Property

If the `RestMethod` declares a `request` schema reference, the tool's `inputSchema` MUST include a `body` property of type `object`. The description SHOULD reference the schema name:

```json
{
  "body": {
    "type": "object",
    "description": "Request body. Schema: File (see google_workspace_schema tool for details)."
  }
}
```

The server does NOT expand the full body schema into `inputSchema.properties.body.properties` — body schemas can be deeply nested with circular references. Instead, the `google_workspace_schema` meta-tool (Section 7.2) provides schema introspection on demand.

### 6.9 The `account` Property

Every tool MUST include an optional `account` property (type `string`) for multi-account selection. See `03-multi-account.md` Section 6 for resolution semantics.

### 6.10 Global Parameters

Discovery Documents define global parameters (e.g., `fields`, `key`, `prettyPrint`, `quotaUser`). The server SHOULD include `fields` in every tool's schema (it controls response field masking and is commonly used). Other global parameters MAY be omitted to reduce schema noise.

### 6.11 Mapping Algorithm (Pseudocode)

```
function buildInputSchema(method: RestMethod, hasGlobalFields: boolean): JSONSchema:
  properties = {}
  required = []

  // Method-specific parameters
  for (name, param) in method.parameters:
    if param.deprecated:
      continue  // Omit deprecated params from Tier 1 tools
    prop = mapParameterToSchema(param)
    properties[name] = prop
    if param.required:
      required.push(name)

  // Global "fields" parameter
  if hasGlobalFields:
    properties["fields"] = {
      type: "string",
      description: "Selector specifying a subset of fields to include in the response."
    }

  // Request body
  if method.request is not null:
    schemaName = method.request.$ref or "object"
    properties["body"] = {
      type: "object",
      description: "Request body. Schema: {schemaName}."
    }

  // Multi-account selector
  properties["account"] = {
    type: "string",
    description: "Google account email to use. Defaults to the tenant's default account."
  }

  return { type: "object", properties, required }

function mapParameterToSchema(param: MethodParameter): JSONSchemaProperty:
  if param.repeated:
    return {
      type: "array",
      items: { type: param.type or "string" },
      description: param.description
    }

  prop = { type: mapType(param.type), description: param.description }

  if param.format:
    prop.format = param.format
  if param.enum:
    prop.enum = param.enum
  if param.default:
    prop.default = param.default
  if param.minimum:
    prop.minimum = parseInt(param.minimum)
  if param.maximum:
    prop.maximum = parseInt(param.maximum)

  return prop
```

---

## 7. Tiered Tool Exposure

The MCP server exposes Google Workspace APIs through three tiers. This tiered approach balances discoverability (LLMs work best with a focused tool set) against completeness (any Discovery method should be reachable).

### 7.1 Tier 1 — Curated High-Value Tools

Tier 1 tools are individually registered with the MCP server. They appear in `tools/list` responses and are directly callable by name. These represent the most commonly used Google Workspace operations.

**Selection criteria**: high frequency of use by AI agents, clear single-purpose semantics, well-understood parameter space.

#### Tier 1 Tool List

**Drive (7 tools)**

| Tool Name | Discovery ID | HTTP | Description |
|-----------|-------------|------|-------------|
| `drive_files_list` | `drive.files.list` | GET | List files and folders |
| `drive_files_get` | `drive.files.get` | GET | Get file metadata |
| `drive_files_create` | `drive.files.create` | POST | Create a new file |
| `drive_files_update` | `drive.files.update` | PATCH | Update file metadata |
| `drive_files_delete` | `drive.files.delete` | DELETE | Delete a file |
| `drive_files_copy` | `drive.files.copy` | POST | Copy a file |
| `drive_permissions_create` | `drive.permissions.create` | POST | Share a file |

**Gmail (5 tools)**

| Tool Name | Discovery ID | HTTP | Description |
|-----------|-------------|------|-------------|
| `gmail_users_messages_list` | `gmail.users.messages.list` | GET | List messages |
| `gmail_users_messages_get` | `gmail.users.messages.get` | GET | Get a message |
| `gmail_users_messages_send` | `gmail.users.messages.send` | POST | Send a message |
| `gmail_users_labels_list` | `gmail.users.labels.list` | GET | List labels |
| `gmail_users_drafts_create` | `gmail.users.drafts.create` | POST | Create a draft |

**Sheets (4 tools)**

| Tool Name | Discovery ID | HTTP | Description |
|-----------|-------------|------|-------------|
| `sheets_spreadsheets_get` | `sheets.spreadsheets.get` | GET | Get spreadsheet metadata |
| `sheets_spreadsheets_values_get` | `sheets.spreadsheets.values.get` | GET | Read cell values |
| `sheets_spreadsheets_values_update` | `sheets.spreadsheets.values.update` | PUT | Write cell values |
| `sheets_spreadsheets_values_append` | `sheets.spreadsheets.values.append` | POST | Append rows |

**Calendar (4 tools)**

| Tool Name | Discovery ID | HTTP | Description |
|-----------|-------------|------|-------------|
| `calendar_events_list` | `calendar.events.list` | GET | List events |
| `calendar_events_get` | `calendar.events.get` | GET | Get an event |
| `calendar_events_insert` | `calendar.events.insert` | POST | Create an event |
| `calendar_events_delete` | `calendar.events.delete` | DELETE | Delete an event |

**Docs (3 tools)**

| Tool Name | Discovery ID | HTTP | Description |
|-----------|-------------|------|-------------|
| `docs_documents_get` | `docs.documents.get` | GET | Get document content |
| `docs_documents_create` | `docs.documents.create` | POST | Create a document |
| `docs_documents_batchUpdate` | `docs.documents.batchUpdate` | POST | Apply edits to a document |

**Slides (2 tools)**

| Tool Name | Discovery ID | HTTP | Description |
|-----------|-------------|------|-------------|
| `slides_presentations_get` | `slides.presentations.get` | GET | Get presentation content |
| `slides_presentations_create` | `slides.presentations.create` | POST | Create a presentation |

**Tasks (3 tools)**

| Tool Name | Discovery ID | HTTP | Description |
|-----------|-------------|------|-------------|
| `tasks_tasklists_list` | `tasks.tasklists.list` | GET | List task lists |
| `tasks_tasks_list` | `tasks.tasks.list` | GET | List tasks in a list |
| `tasks_tasks_insert` | `tasks.tasks.insert` | POST | Create a task |

**People (1 tool)**

| Tool Name | Discovery ID | HTTP | Description |
|-----------|-------------|------|-------------|
| `people_people_connections_list` | `people.people.connections.list` | GET | List contacts |

**Chat (2 tools)**

| Tool Name | Discovery ID | HTTP | Description |
|-----------|-------------|------|-------------|
| `chat_spaces_list` | `chat.spaces.list` | GET | List Chat spaces |
| `chat_spaces_messages_create` | `chat.spaces.messages.create` | POST | Send a Chat message |

**Total: 31 Tier 1 tools.**

### 7.2 Tier 2 — Meta-Tools for Discovery Access

Tier 2 provides two meta-tools that give access to any method in any registered service's Discovery Document, without pre-registering individual tools.

#### `google_workspace_discover`

Executes any API method by specifying the service, resource path, and method name.

```json
{
  "name": "google_workspace_discover",
  "description": "Execute any Google Workspace API method by specifying the service, resource, and method. Use google_workspace_schema to inspect available methods and their parameters.",
  "inputSchema": {
    "type": "object",
    "properties": {
      "service": {
        "type": "string",
        "description": "Service alias (e.g. 'drive', 'gmail', 'sheets'). Use google_workspace_schema to list available services.",
        "enum": ["drive", "sheets", "gmail", "calendar", "docs", "slides", "tasks", "people", "chat", "classroom", "forms", "keep", "meet", "events", "reports", "modelarmor", "script"]
      },
      "resource": {
        "type": "string",
        "description": "Dot-separated resource path (e.g. 'files', 'users.messages', 'spreadsheets.values')."
      },
      "method": {
        "type": "string",
        "description": "Method name (e.g. 'list', 'get', 'create', 'update', 'delete')."
      },
      "params": {
        "type": "object",
        "description": "URL and query parameters as key-value pairs."
      },
      "body": {
        "type": "object",
        "description": "Request body (JSON)."
      },
      "account": {
        "type": "string",
        "description": "Google account email to use."
      }
    },
    "required": ["service", "resource", "method"]
  },
  "annotations": {
    "title": "Google Workspace API Explorer",
    "openWorldHint": true
  }
}
```

**Resolution algorithm** (pseudocode):

```
function resolveMethod(service, resourcePath, methodName):
  entry = serviceRegistry.get(service)
  if entry is null: error("Unknown service: {service}")

  doc = discoveryCache.get(entry.apiName, entry.version)
  if doc is null: error("Discovery document unavailable for {service}")

  // Walk the resource tree: "users.messages" → doc.resources["users"].resources["messages"]
  segments = resourcePath.split(".")
  current = doc.resources
  for segment in segments:
    resource = current[segment]
    if resource is null:
      error("Unknown resource: {segment} in path {resourcePath}")
    current = resource.resources  // Descend for next segment, unless last

  method = resource.methods[methodName]
  if method is null:
    error("Unknown method: {methodName} on resource {resourcePath}")

  return (doc, method)
```

#### `google_workspace_schema`

Introspects the Discovery Document to list services, resources, methods, and their parameter schemas. This enables AI agents to explore the API surface without consulting external documentation.

```json
{
  "name": "google_workspace_schema",
  "description": "Introspect Google Workspace API schemas. List services, resources, methods, parameters, and request/response body schemas.",
  "inputSchema": {
    "type": "object",
    "properties": {
      "service": {
        "type": "string",
        "description": "Service alias. If omitted, lists all available services."
      },
      "resource": {
        "type": "string",
        "description": "Resource path. If omitted, lists all resources for the service."
      },
      "method": {
        "type": "string",
        "description": "Method name. If omitted, lists all methods for the resource."
      },
      "schema": {
        "type": "string",
        "description": "Schema name to inspect (e.g. 'File', 'Message'). Returns the full JSON Schema."
      }
    }
  },
  "annotations": {
    "readOnlyHint": true,
    "title": "Google Workspace Schema Explorer"
  }
}
```

**Query modes** (selected by which parameters are provided):

| `service` | `resource` | `method` | `schema` | Output |
|-----------|-----------|----------|----------|--------|
| —         | —         | —        | —        | List all services with descriptions |
| ✓         | —         | —        | —        | List resources for the service |
| ✓         | ✓         | —        | —        | List methods for the resource |
| ✓         | ✓         | ✓        | —        | Full method details: params, scopes, request/response refs |
| ✓         | —         | —        | ✓        | Full JSON Schema for the named type |

### 7.3 Tier 3 — Composite Tools

Composite tools implement the composite orchestration pattern for multi-step workflows that cross API boundaries or require format translation beyond what a single Discovery method provides.

**Selection criteria for Tier 3** (from `helpers/README.md`):
- Multi-step orchestration (e.g., create document + set permissions).
- Format translation (e.g., Markdown → Google Docs JSON).
- Multi-API composition (e.g., Calendar events → Gmail summary).

Composite tools MUST NOT duplicate a single Discovery method already available via Tier 1 or Tier 2.

**Initial Tier 3 tools** (subject to expansion):

| Tool Name | Description | APIs Used |
|-----------|-------------|-----------|
| `gmail_send` | Compose and send an email from Markdown with optional attachments | Gmail |
| `drive_upload` | Upload a file with metadata in a single operation | Drive |
| `sheets_read_range` | Read a spreadsheet range and return as structured rows | Sheets |
| `docs_append_markdown` | Append Markdown content to a Google Doc | Docs |

Composite tool specifications are defined in `06-dynamic-workers.md` Section 3, since they may leverage Dynamic Worker execution for complex orchestration in Phase 2.

---

## 8. Tool Annotations

MCP tool annotations convey execution hints to the client. The server MUST derive annotations from the Discovery method's HTTP method and properties.

### 8.1 Annotation Mapping Rules

| HTTP Method | `readOnlyHint` | `destructiveHint` | `idempotentHint` |
|-------------|----------------|--------------------|--------------------|
| `GET`       | `true`         | `false`            | `true`             |
| `POST`      | `false`        | `false`            | `false`            |
| `PUT`       | `false`        | `false`            | `true`             |
| `PATCH`     | `false`        | `false`            | `false` (note 1)   |
| `DELETE`    | `false`        | `true`             | `true`             |

**Note 1**: Google API PATCH operations are generally not idempotent because they use field masks — applying the same PATCH twice may produce different results if intervening changes occurred.

### 8.2 Additional Annotations

All tools MUST include:
- `openWorldHint: true` — every tool interacts with external Google APIs.
- `title`: A human-readable title derived from the Discovery method description, truncated to 80 characters.

### 8.3 Annotation Generation (Pseudocode)

```
function buildAnnotations(method: RestMethod): ToolAnnotations:
  httpMethod = method.httpMethod.toUpperCase()
  return {
    readOnlyHint: httpMethod == "GET",
    destructiveHint: httpMethod == "DELETE",
    idempotentHint: httpMethod in ["GET", "PUT", "DELETE"],
    openWorldHint: true,
    title: truncate(method.description or method.id, 80)
  }
```

---

## 9. Discovery Document Caching

Discovery Documents are public, user-independent metadata. A single cached copy serves all tenants. The caching strategy uses two layers with stale-while-revalidate semantics.

### 9.1 Cache Architecture

```
┌────────────────────────────────────────────────────────┐
│  Request: "I need drive v3 Discovery doc"              │
│                                                         │
│  Layer 1: Worker Memory (per-isolate)                   │
│  ├── Map<"drive:v3", { doc, fetchedAt }>               │
│  ├── TTL: 1 hour                                        │
│  ├── Hit: return immediately (~0ms)                     │
│  └── Miss: fall through to Layer 2                      │
│                                                         │
│  Layer 2: Cloudflare KV (gws-discovery-cache)           │
│  ├── Key: "discovery:drive:v3"                          │
│  ├── Value: JSON string                                 │
│  ├── Metadata: { fetchedAt: ISO8601 }                   │
│  ├── KV expirationTtl: 90000 (25 hours)                │
│  ├── Freshness: 24 hours from fetchedAt                 │
│  ├── Hit (fresh): return, populate Layer 1 (~5-10ms)    │
│  ├── Hit (stale): return stale, trigger background      │
│  │   refresh via waitUntil()                            │
│  └── Miss: fall through to Layer 3                      │
│                                                         │
│  Layer 3: Google Discovery Service (origin)             │
│  ├── URL pattern 1: googleapis.com/discovery/v1/apis/…  │
│  ├── URL pattern 2: {api}.googleapis.com/$discovery/…   │
│  ├── Latency: 100-300ms                                 │
│  ├── Success: populate Layer 1 + Layer 2, return        │
│  └── Failure: error (or return stale from Layer 2 if    │
│       within 25-hour KV TTL window)                     │
└────────────────────────────────────────────────────────┘
```

### 9.2 Cache Key Format

```
KV key: "discovery:{apiName}:{version}"
```

Examples: `discovery:drive:v3`, `discovery:gmail:v1`, `discovery:sheets:v4`.

### 9.3 Cache Warming

The server SHOULD proactively warm the cache for all registered services. This is triggered by:

1. **Worker startup**: On first request after a deployment or cold start, the server SHOULD fetch all registered Discovery documents concurrently via `Promise.allSettled()`, populating both KV and in-memory caches.
2. **Cron trigger**: A Cloudflare scheduled event running every 12 hours MUST refresh all Discovery documents in KV.

Warming is best-effort. If a service's Discovery document fails to fetch, the server logs a warning and continues. The service is still available if the KV cache has a stale copy.

### 9.4 Stale-While-Revalidate

When a KV cache hit is stale (older than 24 hours but within the 25-hour KV TTL):
1. Return the stale document to the caller immediately.
2. Use `ctx.waitUntil(refreshDiscoveryDoc(apiName, version))` to fetch a fresh copy in the background.
3. The fresh copy overwrites both KV and in-memory caches.

This ensures the user never waits for a Discovery fetch on hot paths.

### 9.5 Cache Invalidation

- **Automatic**: KV `expirationTtl` of 25 hours deletes stale entries.
- **Manual**: The `google_workspace_schema` tool with a `refresh: true` parameter MAY force-refresh a specific service's cache.
- **Deployment**: Deploying a new Worker version clears in-memory caches (V8 isolates are recreated). KV cache persists across deployments.

### 9.6 Size Budget

Typical Discovery document sizes:

| Service | Approximate Size |
|---------|-----------------|
| Drive v3 | ~800 KB |
| Gmail v1 | ~600 KB |
| Calendar v3 | ~400 KB |
| Sheets v4 | ~350 KB |
| Others | ~100-300 KB each |
| **Total (17 services)** | **~6 MB** |

KV max value size is 25 MB per key — no issues. Total KV storage for Discovery is negligible.

---

## 10. Tool Listing and Pagination

### 10.1 tools/list Response

When the MCP client calls `tools/list`, the server returns all Tier 1 tools plus the two Tier 2 meta-tools (`google_workspace_discover` and `google_workspace_schema`) and any registered Tier 3 composite tools.

### 10.2 Pagination Strategy

The MCP protocol supports optional pagination via `cursor` in `tools/list` requests. The server SHOULD support pagination with a default page size of 20 tools.

**Cursor format**: An opaque base64-encoded string containing the index offset.

```
function handleToolsList(cursor?: string):
  allTools = [...tier1Tools, ...tier2Tools, ...tier3Tools]
  offset = cursor ? decodeCursor(cursor) : 0
  pageSize = 20
  page = allTools.slice(offset, offset + pageSize)
  nextCursor = offset + pageSize < allTools.length
    ? encodeCursor(offset + pageSize)
    : undefined
  return { tools: page, nextCursor }
```

### 10.3 tools/listChanged Notification

The server MUST declare `capabilities.tools.listChanged: true` in its initialization response. When a new service is added to the registry or a Discovery document update adds/removes methods, the server SHOULD send a `notifications/tools/list_changed` notification to connected clients.

In practice, tool list changes are rare (only when the Service Registry is updated), so this notification primarily handles:
- Dynamic service registration via admin tools (future).
- Discovery document updates that add or remove methods (uncommon).

---

## 11. Discovery Fetch Algorithm

### 11.1 Fetch with Fallback (Pseudocode)

```
async function fetchDiscoveryDocument(apiName: string, version: string):
  // Pattern 1: Standard Discovery URL
  url1 = `https://www.googleapis.com/discovery/v1/apis/${encode(apiName)}/${encode(version)}/rest`
  resp1 = await fetch(url1)

  if resp1.ok:
    return parseJSON(resp1.body) as RestDescription

  // Pattern 2: Service-specific $discovery URL (Forms, Keep, Meet, etc.)
  url2 = `https://${encode(apiName)}.googleapis.com/$discovery/rest?version=${encode(version)}`
  resp2 = await fetch(url2)

  if resp2.ok:
    return parseJSON(resp2.body) as RestDescription

  throw DiscoveryError(
    `Failed to fetch Discovery for ${apiName}/${version}: ` +
    `HTTP ${resp1.status} (standard) / HTTP ${resp2.status} ($discovery)`
  )
```

### 11.2 Input Validation

Before constructing Discovery URLs, the server MUST validate `apiName` and `version` against the Service Registry. User-supplied values in the `google_workspace_discover` tool MUST match a registered alias — the server MUST NOT fetch arbitrary Discovery documents based on untrusted input.

This prevents:
- URL injection via crafted service names.
- SSRF via redirected Discovery URLs.
- Cache poisoning via unregistered API identifiers.

---

## 12. Tool Registration Lifecycle

### 12.1 Startup Sequence

```
1. Load Service Registry (compile-time constant or config file).
2. For each service in registry:
   a. Fetch Discovery Document (via cache layers).
   b. Parse RestDescription.
   c. For each Tier 1 method ID:
      i.  Resolve the RestMethod from the document.
      ii. Build inputSchema via Section 6 algorithm.
      iii. Build annotations via Section 8 algorithm.
      iv. Register as an MCP tool.
3. Register Tier 2 meta-tools (static definitions).
4. Register Tier 3 composite tools (static definitions).
5. Log: "{N} tools registered ({T1} Tier 1, {T2} Tier 2, {T3} Tier 3)".
```

### 12.2 Lazy Initialization Option

For faster cold starts, the server MAY defer Discovery fetches until a service is first used:

```
1. Register Tier 2 and Tier 3 tools immediately (they don't depend on Discovery).
2. Register Tier 1 tools with placeholder inputSchemas.
3. On first call to a Tier 1 tool, fetch the Discovery document, rebuild the schema, and execute.
4. On tools/list, if a service's Discovery doc is not yet cached, fetch it synchronously.
```

This trades slightly slower first-use latency for much faster startup. The server SHOULD prefer eager initialization when running behind a cron-warmed KV cache.

---

## 13. Conformance Checklist

### 13.1 Core Conformance

- [ ] Parses all fields in `RestDescription`, `RestResource`, `RestMethod`, `MethodParameter`, `JsonSchema`, and `SchemaRef` as defined in Section 3.
- [ ] Tool names follow the `{service}_{resource}_{method}` convention (Section 4).
- [ ] Service Registry contains all 17 services listed in Section 5.1.
- [ ] Discovery URL resolution tries both URL patterns (Section 5.4).
- [ ] `inputSchema` for every Tier 1 tool is generated from Discovery parameters per Section 6 rules.
- [ ] Every tool includes the `account` property (Section 6.9).
- [ ] Enum, repeated, default, and format fields in Discovery parameters are correctly mapped to JSON Schema (Sections 6.2–6.7).
- [ ] Tool annotations (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`) are derived from HTTP method (Section 8.1).
- [ ] All 31 Tier 1 tools are registered (Section 7.1).
- [ ] `google_workspace_discover` meta-tool resolves service/resource/method to the correct `RestMethod` (Section 7.2).
- [ ] `google_workspace_schema` meta-tool supports all five query modes (Section 7.2).

### 13.2 Caching Conformance

- [ ] Two-layer cache (Worker memory + KV) with the architecture in Section 9.1.
- [ ] KV cache key format: `discovery:{apiName}:{version}` (Section 9.2).
- [ ] Stale-while-revalidate: stale KV entries are served immediately and refreshed in background (Section 9.4).
- [ ] Cache warming for all registered services via cron trigger (Section 9.3).
- [ ] Worker memory cache TTL ≤ 1 hour (Section 9.1).

### 13.3 Security Conformance

- [ ] Only services listed in the Service Registry can be fetched via Discovery (Section 11.2).
- [ ] User input in `google_workspace_discover` is validated against the registry before URL construction.
- [ ] Discovery URLs use percent-encoded `apiName` and `version` segments.

### 13.4 Protocol Conformance

- [ ] `tools/list` returns paginated results with opaque cursors (Section 10.2).
- [ ] Server declares `capabilities.tools.listChanged: true` (Section 10.3).
- [ ] `tools/list_changed` notification is sent when tool set changes (Section 10.3).

---

## 14. Open Questions

1. **Body schema expansion depth**: Should `google_workspace_schema` expand `$ref` references recursively, or stop at the first level and require follow-up queries? Deep expansion risks very large responses for schemas like `Message` or `Event`.

2. **Tier 1 tool selection governance**: How should the curated tool list evolve? Options: usage analytics from production, community proposals, or a fixed list per release.

3. **Global parameter inclusion**: Should all global Discovery parameters (e.g., `prettyPrint`, `quotaUser`, `alt`) be exposed, or only `fields`? More parameters increase schema noise but enable fine-grained control.

4. **Discovery document versioning**: Should the server support pinning to a specific Discovery document snapshot (for reproducibility), or always use the latest?
