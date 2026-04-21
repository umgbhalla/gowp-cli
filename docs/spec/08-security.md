# GWS MCP Server — Security Model

| Field    | Value                                             |
|----------|---------------------------------------------------|
| Status   | **Draft**                                         |
| Version  | 0.1.0                                             |
| Date     | 2026-04-16                                        |
| Authors  | (Architecture Team)                               |
| Tracking | `spec/08-security.md`                             |

> **Prerequisites.** This document depends on `00-overview.md` (Glossary),
> `01-architecture.md` (Components, Layers), `02-auth.md` (OAuth flows),
> `03-multi-account.md` (Credential storage), `06-dynamic-workers.md`
> (Code Mode, capabilities), and `07-infrastructure.md` (KV, D1, DO config).

> **Notation.** RFC 2119 keywords: **MUST**, **MUST NOT**, **SHOULD**, **SHOULD
> NOT**, **MAY**.

---

## 1. Threat Model

### 1.1 System Context

The GWS MCP Server is a **multi-tenant credential custodian**. It stores
Google OAuth refresh tokens for many users and executes API calls on their
behalf. This makes it a high-value target. The threat model must account for:

- Adversarial MCP clients (AI agents submitting crafted inputs).
- Compromised tenants attempting cross-tenant access.
- Network-level attackers intercepting tokens in transit.
- Insider threats (compromised Worker code or secrets).
- AI-generated code executing within Dynamic Workers (Phase 2).

### 1.2 Trust Boundaries

```
┌─────────────────────────────────────────────────────────────────────┐
│  UNTRUSTED                                                          │
│                                                                     │
│  ┌───────────────┐    ┌───────────────────────────────────────┐    │
│  │ MCP Client    │    │ AI-Generated Code (Dynamic Workers)   │    │
│  │ (tool args,   │    │ (Phase 2 — arbitrary JS in sandbox)   │    │
│  │  headers)     │    │                                       │    │
│  └───────┬───────┘    └──────────────────┬────────────────────┘    │
│          │                                │                         │
├──────────┼────────────────────────────────┼─────────────────────────┤
│  BOUNDARY A: Transport                    │ BOUNDARY C: Capability  │
│  (TLS, JWT verification,                  │ (Cap'n Web RPC,         │
│   CORS, rate limiting)                    │  globalOutbound)        │
├──────────┼────────────────────────────────┼─────────────────────────┤
│          │                                │                         │
│  SEMI-TRUSTED                             │                         │
│                                           │                         │
│  ┌───────▼───────────────────────────────▼────────────────────┐    │
│  │ Worker Entry Point (stateless)                              │    │
│  │ • Validates JWT, extracts Tenant ID                         │    │
│  │ • Routes to correct DO                                      │    │
│  └──────────────────────────┬─────────────────────────────────┘    │
│                              │                                      │
├──────────────────────────────┼──────────────────────────────────────┤
│  BOUNDARY B: DO Addressing   │                                      │
│  (idFromName(tenantId),      │                                      │
│   single-threaded DO)        │                                      │
├──────────────────────────────┼──────────────────────────────────────┤
│                              │                                      │
│  TRUSTED                     │                                      │
│                              │                                      │
│  ┌──────────────────────────▼─────────────────────────────────┐    │
│  │ SessionAgent Durable Object (per tenant)                    │    │
│  │ • Decrypts credentials with Tenant Key                      │    │
│  │ • Executes Google API calls with user's Bearer token        │    │
│  │ • Single-writer: no concurrent mutation                     │    │
│  └────────────────────────────────────────────────────────────┘    │
│                                                                     │
│  ┌───────────────────────────────────────────────────────────────┐  │
│  │ Worker Secrets (Master Key, OAuth Client Secret)              │  │
│  │ • Encrypted at rest by Cloudflare                             │  │
│  │ • Available only within Worker runtime memory                 │  │
│  └───────────────────────────────────────────────────────────────┘  │
│                                                                     │
└─────────────────────────────────────────────────────────────────────┘
```

### 1.3 Threat Enumeration

| ID    | Threat                                | Boundary  | Impact    | Likelihood | Mitigation Section |
|-------|---------------------------------------|-----------|-----------|------------|---------------------|
| T-1   | Cross-tenant credential access        | B         | Critical  | Medium     | §3 (Tenant Isolation) |
| T-2   | MCP client sends path traversal in tool args | A   | High      | High       | §5 (Input Validation) |
| T-3   | JWT forgery or replay                 | A         | Critical  | Low        | §2.1 (JWT Verification) |
| T-4   | Google refresh token exfiltration     | B, Trust  | Critical  | Low        | §4 (Credential Encryption) |
| T-5   | Dynamic Worker escapes sandbox        | C         | Critical  | Low        | §6 (Network Isolation) |
| T-6   | Dynamic Worker exfiltrates data       | C         | High      | Medium     | §6.2 (Egress Gateway) |
| T-7   | Token confused-deputy attack          | A         | High      | Medium     | §2.3 (Resource Binding) |
| T-8   | OAuth state parameter CSRF            | A         | Medium    | Medium     | §2.4 (CSRF Protection) |
| T-9   | Prompt injection via API response     | N/A       | Medium    | Medium     | §5.5 (Model Armor) |
| T-10  | Credential rotation race condition    | B         | Medium    | Medium     | §4.4 (Token Refresh) |
| T-11  | Master Key compromise                 | Trust     | Critical  | Very Low   | §4.6 (Key Rotation) |
| T-12  | KV data leak (backup, replication)    | Trust     | High      | Very Low   | §4.1 (Encryption at Rest) |
| T-13  | DNS rebinding attack                  | A         | Low       | Low        | §2.5 (Host Validation) |
| T-14  | Denial of service via tool call flood | A         | Medium    | High       | §7 (Rate Limiting) |
| T-15  | Audit log tampering                   | Trust     | Medium    | Low        | §8.3 (Log Integrity) |

---

## 2. Transport Security

### 2.1 JWT Verification

Every authenticated request MUST carry a `Bearer` token in the `Authorization`
header. The token is a JWT issued by WorkOS AuthKit.

**Verification algorithm:**

```
function verifyWorkOSJwt(token: string, env: Env):
  // 1. Fetch JWKS from cache or WorkOS
  jwks = await getCachedJwks(env.JWKS_CACHE, WORKOS_JWKS_URL)

  // 2. Verify signature, expiry, issuer
  payload = jwtVerify(token, jwks, {
    issuer: WORKOS_ISSUER,             // "https://<project>.authkit.app"
    algorithms: ["RS256"],
    clockTolerance: 30,                // 30 seconds clock skew tolerance
  })

  // 3. Extract tenant identity
  return {
    tenantId: payload.sub,             // "user_01HBE..."
    orgId: payload.org_id,             // optional
    sessionId: payload.sid,
    roles: payload.roles,
    permissions: payload.permissions,
    expiresAt: payload.exp,
  }
```

**Requirements:**

- The server MUST verify the JWT signature against the WorkOS JWKS endpoint.
- The server MUST reject tokens with expired `exp` claims (with up to 30s clock tolerance).
- The server MUST verify the `iss` claim matches the configured WorkOS project.
- The server MUST cache JWKS keys in KV with a 1-hour TTL (`JWKS_CACHE` namespace).
- The server MUST NOT accept unsigned tokens, tokens with `alg: "none"`, or tokens signed with symmetric algorithms.

### 2.2 TLS

All communication between MCP clients and the server is over TLS 1.2+, enforced
by Cloudflare's edge. The server MUST NOT serve unencrypted HTTP.

Communication between the Worker and Durable Objects uses Cloudflare's internal
network, which is encrypted in transit.

### 2.3 Resource Binding (RFC 8707)

To prevent token confused-deputy attacks (T-7), the OAuth flow MUST include the
`resource` parameter binding the token to this MCP server's URL:

```
resource=https://gws-mcp.example.com/mcp
```

This parameter MUST be included in both the authorization request and token
exchange. WorkOS AuthKit validates the resource binding and includes it in the
token's audience. The server SHOULD verify the `aud` claim if present.

### 2.4 CSRF Protection for Google OAuth

The Google OAuth consent flow (see `03-multi-account §4`) uses a `state` token
for CSRF protection:

```
function createOAuthState(tenantId, scopes, env):
  stateToken = base64url(crypto.getRandomValues(32 bytes))
  nonce = base64url(crypto.getRandomValues(16 bytes))

  await env.OAUTH_STATE.put(
    "oauth-state:" + stateToken,
    JSON.stringify({ tenantId, scopes, nonce, createdAt: Date.now() }),
    { expirationTtl: 300 }    // 5-minute TTL
  )

  return stateToken
```

**Requirements:**

- The state token MUST be a cryptographically random value (≥256 bits of entropy).
- The state token MUST be stored in KV with a 5-minute TTL.
- On callback, the server MUST validate that: (a) the state token exists in KV,
  (b) the `tenantId` in the stored state matches the authenticated session, and
  (c) the token has not expired.
- The state token MUST be deleted from KV after single use.
- The server MUST reject callbacks with missing, expired, or invalid state tokens.

### 2.5 Host Header Validation

For local development, the server SHOULD enable DNS rebinding protection via
the Hono middleware's `hostHeaderValidation()` function. In production, this
is less relevant (traffic arrives via Cloudflare's proxy), but the middleware
SHOULD still validate that the `Host` header matches the configured domain.

### 2.6 CORS

See `01-architecture §5.5`. CORS headers are permissive (`Access-Control-Allow-Origin: *`)
because MCP clients may run from any origin. Authentication is enforced via
Bearer tokens, not origin restrictions.

---

## 3. Tenant Isolation

### 3.1 Isolation Architecture

Tenant isolation is enforced at three independent layers. Compromise of any
single layer does not grant cross-tenant access.

```
┌─────────────────────────────────────────────────────────────────┐
│                    Three Layers of Isolation                     │
│                                                                 │
│  Layer 1: Authentication                                        │
│  ┌───────────────────────────────────────────────────────────┐  │
│  │ JWT verification extracts tenantId from verified claims.  │  │
│  │ tenantId is NEVER derived from client-supplied input.     │  │
│  │ All downstream operations use this server-extracted ID.   │  │
│  └───────────────────────────────────────────────────────────┘  │
│                                                                 │
│  Layer 2: Structural (Durable Object Addressing)                │
│  ┌───────────────────────────────────────────────────────────┐  │
│  │ Each tenant's data lives in a DO addressed by             │  │
│  │ idFromName(tenantId). There is no API to enumerate DOs    │  │
│  │ or access a DO without knowing its exact ID. The Worker   │  │
│  │ constructs the ID from the verified JWT — a tenant        │  │
│  │ cannot influence which DO receives their request.         │  │
│  └───────────────────────────────────────────────────────────┘  │
│                                                                 │
│  Layer 3: Cryptographic (Per-Tenant Encryption)                 │
│  ┌───────────────────────────────────────────────────────────┐  │
│  │ Even if Layer 1 or 2 were bypassed, credential records   │  │
│  │ are encrypted with per-tenant derived keys. Accessing     │  │
│  │ another tenant's DO storage yields only ciphertext that   │  │
│  │ cannot be decrypted without that tenant's derived key.    │  │
│  └───────────────────────────────────────────────────────────┘  │
└─────────────────────────────────────────────────────────────────┘
```

### 3.2 Structural Isolation Rules

1. The `tenantId` used for DO addressing MUST be extracted from the verified
   JWT `sub` claim, never from request parameters, headers, or tool arguments.

2. The Worker MUST NOT expose any endpoint that enumerates tenant IDs, lists
   DOs, or provides cross-tenant queries. Admin queries (if needed) go through
   D1 with separate admin authentication.

3. The DiscoveryCache DO is shared across tenants. It MUST NOT store any
   tenant-specific data. Discovery Documents are public Google metadata.

4. D1 audit tables include `tenant_id` columns. Queries MUST always filter by
   the authenticated `tenant_id`. There MUST be no endpoint that returns
   unfiltered cross-tenant data.

### 3.3 Organization-Level Isolation

WorkOS organizations (`org_id` claim) provide an additional isolation dimension:

- Organization-level settings (e.g., allowed Google domains) MAY be stored in
  D1 keyed by `org_id`.
- Organization admins MAY manage which Google accounts are permitted for members.
- The server SHOULD enforce organization-level policies when `org_id` is present
  in the JWT claims.

---

## 4. Credential Encryption

### 4.1 Encryption at Rest

All Google OAuth credentials (refresh tokens, client secrets) MUST be encrypted
before storage. The encryption scheme uses per-tenant derived keys.

### 4.2 Key Derivation

```
Master Key (256 bits)
  │
  │  HKDF-SHA256
  │  salt  = "gws-mcp-credentials" (fixed, 20 bytes)
  │  info  = tenantId (e.g., "user_01HBEQKA6K4QJAS93VPE39W1JT")
  │  length = 32 bytes (256 bits)
  │
  ▼
Tenant Key (256 bits, AES-256-GCM)
```

**Pseudocode:**

```
function deriveTenantKey(masterKey: CryptoKey, tenantId: string):
  // Import tenantId as info parameter
  info = new TextEncoder().encode(tenantId)
  salt = new TextEncoder().encode("gws-mcp-credentials")

  // Derive using Web Crypto HKDF
  tenantKeyMaterial = await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt: salt, info: info },
    masterKey,
    256      // 256 bits
  )

  return crypto.subtle.importKey(
    "raw", tenantKeyMaterial, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]
  )
```

**Requirements:**

- The Master Key MUST be stored as a Cloudflare Worker secret, never in KV, D1,
  or source code.
- The Master Key MUST be at least 256 bits of cryptographic randomness.
- The salt MUST be a fixed, application-specific string.
- The info parameter MUST include the `tenantId` to ensure distinct keys per tenant.
- Tenant Keys MUST NOT be cached outside the Worker's runtime memory (they are
  derived on every request from the in-memory Master Key).

### 4.3 Encryption and Decryption

**Encrypt:**

```
function encryptCredential(tenantKey: CryptoKey, plaintext: string):
  iv = crypto.getRandomValues(new Uint8Array(12))    // 96-bit IV
  plaintextBytes = new TextEncoder().encode(plaintext)

  ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: iv },
    tenantKey,
    plaintextBytes
  )

  // Return: IV (12 bytes) || ciphertext (includes 16-byte GCM tag)
  result = new Uint8Array(12 + ciphertext.byteLength)
  result.set(iv, 0)
  result.set(new Uint8Array(ciphertext), 12)
  return result
```

**Decrypt:**

```
function decryptCredential(tenantKey: CryptoKey, data: Uint8Array):
  iv = data.slice(0, 12)
  ciphertext = data.slice(12)

  plaintextBytes = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: iv },
    tenantKey,
    ciphertext
  )

  return new TextDecoder().decode(plaintextBytes)
```

**Requirements:**

- The IV MUST be 12 bytes (96 bits) of cryptographic randomness, generated fresh
  for every encryption operation.
- The IV MUST NOT be reused with the same key.
- The GCM authentication tag (16 bytes) is included automatically by Web Crypto.
- The server MUST reject decryption failures (corrupted ciphertext, wrong key)
  gracefully, returning an MCP error to the client (not the raw crypto error).

### 4.4 Token Refresh and Rotation

Google MAY return a new refresh token when an existing one is used for token
exchange. This creates a critical window where the old token becomes invalid.

```
function refreshGoogleToken(tenantId, email, credential):
  // 1. Exchange refresh token for access token
  response = POST https://oauth2.googleapis.com/token
    client_id = credential.clientId
    client_secret = credential.clientSecret
    refresh_token = credential.refreshToken
    grant_type = "refresh_token"

  // 2. Check for rotated refresh token
  if response.refresh_token is present:
    // Google rotated the token — the old one is now invalid
    // Re-encrypt and store the new refresh token atomically
    newCredential = { ...credential, refreshToken: response.refresh_token }
    await storeEncryptedCredential(tenantId, email, newCredential)

  // 3. Cache access token in memory (not persisted)
  cacheAccessToken(tenantId, email, response.access_token, response.expires_in)

  return response.access_token
```

**Race condition mitigation (T-10):**

Because each tenant's SessionAgent DO is single-threaded, concurrent requests
for the same tenant serialize through the DO. This eliminates the race condition
where two requests simultaneously refresh the same token. No explicit mutex is
needed — the DO's single-writer model provides it.

### 4.5 Credential Storage Format

Credentials are stored in the SessionAgent DO's embedded SQLite:

```sql
CREATE TABLE google_accounts (
  email              TEXT PRIMARY KEY,
  refresh_token_enc  BLOB NOT NULL,       -- encryptCredential() output
  client_id          TEXT NOT NULL,
  client_secret_enc  BLOB NOT NULL,       -- encrypted
  scopes             TEXT NOT NULL,        -- JSON array
  is_default         INTEGER DEFAULT 0,
  status             TEXT DEFAULT 'active', -- active | needs_reauth
  linked_at          TEXT NOT NULL,        -- ISO 8601
  last_refresh_at    TEXT                  -- ISO 8601
);
```

The `client_id` is stored in plaintext (it is public). The `client_secret` and
`refresh_token` are encrypted with the Tenant Key.

### 4.6 Master Key Rotation

If the Master Key is compromised or needs scheduled rotation:

1. Deploy a new Master Key as a Worker secret (`MASTER_ENCRYPTION_KEY_V2`).
2. Configure the server to read both old and new keys.
3. On every credential read, attempt decryption with the new key first. If it
   fails, decrypt with the old key, then re-encrypt with the new key and store.
4. After all tenants have been migrated (tracked via a D1 migration table),
   remove the old key.

This is a **rolling migration** that completes as tenants make requests. A
background migration script MAY be used to accelerate the process.

**Requirements:**

- The server MUST support reading credentials encrypted with either the old or
  new Master Key during the rotation window.
- The server MUST re-encrypt with the new key on every read-modify-write cycle.
- The old key MUST NOT be removed until all credentials have been re-encrypted.

---

## 5. Input Validation

### 5.1 Validation Philosophy

The server is designed to be invoked by AI agents, which means inputs can be
adversarial — even when the user is not. An LLM may hallucinate path traversal
sequences, inject control characters, or produce malformed resource names.
All validation assumes untrusted input.

### 5.2 URL Path Segment Encoding

User-supplied values embedded in URL path segments MUST be percent-encoded
using the canonical path-segment encoding algorithm defined in this spec
(compatibility fixture: `path-encoding-v1.json`):

```
function encodePathSegment(value: string): string
  // Encode all characters except unreserved: A-Z a-z 0-9 - _ . ~
  return encodeURIComponent(value)
    .replace(/!/g, '%21')
    .replace(/'/g, '%27')
    .replace(/\(/g, '%28')
    .replace(/\)/g, '%29')
    .replace(/\*/g, '%2A')
```

**Requirements:**

- All user-supplied values in URL paths MUST be encoded.
- The server MUST NOT use string interpolation to embed raw user values in URLs.
- This applies to file IDs, message IDs, resource names, and any other
  user-supplied path components.

### 5.3 Resource Name Validation

User-supplied resource identifiers (project IDs, space names, topic names) that
are embedded in URL paths MUST be validated before use:

```
function validateResourceName(value: string): Result<string, Error>
  // Reject path traversal
  if value contains ".." or value starts with "/":
    return Err("Path traversal detected in resource name")

  // Reject control characters
  if value matches /[\x00-\x1f\x7f]/:
    return Err("Control character in resource name")

  // Reject URL-breaking characters
  if value contains "?" or value contains "#":
    return Err("URL-breaking character in resource name")

  // Reject excessively long values
  if value.length > 1024:
    return Err("Resource name exceeds maximum length")

  return Ok(value)
```

### 5.4 Request Body Schema Validation

When a tool call includes a request body, the server MUST validate it against
the corresponding Discovery Document schema before sending to Google:

```
function validateRequestBody(body: object, schemaRef: string, doc: DiscoveryDoc):
  schema = doc.schemas[schemaRef]
  if schema is undefined:
    return Err("Unknown schema reference: " + schemaRef)

  // Use @cfworker/json-schema validator (Workers-compatible)
  validator = new JsonSchemaValidator(schema)
  result = validator.validate(body)

  if not result.valid:
    return Err("Body validation failed: " + result.errors.join(", "))

  return Ok(body)
```

**Requirements:**

- Body validation MUST use `@cfworker/json-schema` (no `eval`, Workers-compatible).
- Validation errors MUST be returned to the client with specific field-level details.
- The server MUST NOT send unvalidated request bodies to Google APIs.

### 5.5 Model Armor Integration (Optional)

For deployments that require prompt injection scanning, the server MAY
integrate Cloudflare's Model Armor to scan Google API responses before
returning them to the MCP client:

```
if env.SANITIZE_TEMPLATE is set:
  response = scanWithModelArmor(apiResponse, env.SANITIZE_TEMPLATE)
  if response.blocked and env.SANITIZE_MODE == "block":
    return MCP error "response_blocked"
  if response.flagged and env.SANITIZE_MODE == "warn":
    addWarningToResult(result, response.findings)
```

Sanitization behavior is driven by server policy controls (`SANITIZE_TEMPLATE`,
`SANITIZE_MODE`), not by any local tool.

### 5.6 Query Parameter Handling

Query parameters MUST be passed to Google APIs using the HTTP client's
`.query()` builder (e.g., Hono/undici), which handles encoding automatically.
The server MUST NOT manually interpolate query values into URL strings.

```typescript
// CORRECT
const response = await fetch(url, {
  headers: { Authorization: `Bearer ${token}` },
});
const urlWithParams = new URL(url);
urlWithParams.searchParams.set('q', userQuery);
urlWithParams.searchParams.set('pageSize', String(pageSize));

// WRONG — manual string interpolation
const url = `${base}?q=${userQuery}&pageSize=${pageSize}`;
```

---

## 6. Network Isolation (Dynamic Workers)

### 6.1 Default Isolation

Dynamic Workers (Phase 2) MUST NOT have unrestricted network access.

| `globalOutbound` Setting | Behavior                            | Use Case           |
|--------------------------|-------------------------------------|---------------------|
| `null`                   | All `fetch()`/`connect()` throw     | Pure computation    |
| Egress Gateway stub      | Traffic routed through gateway      | Google API access   |
| `undefined` (inherit)    | **MUST NOT** be used for user code  | —                   |

The server MUST set `globalOutbound` to either `null` or an Egress Gateway
stub when creating Dynamic Workers. Inheriting the parent's network access
is prohibited for Dynamic Workers executing user or AI-generated code.

### 6.2 Egress Gateway

The Egress Gateway is a `WorkerEntrypoint` subclass that intercepts all
outbound requests from Dynamic Workers:

```
class HttpGateway extends WorkerEntrypoint<Env, GatewayProps>:
  async fetch(request):
    url = new URL(request.url)

    // 1. Allow only an explicit list of Google API hosts. Wildcards
    //    (e.g. `*.googleapis.com`) MUST NOT be used: some subdomains serve
    //    user-supplied content and must not be reachable from dynamic code.
    //    This list MUST match the normative set maintained in
    //    `06-dynamic-workers §7.2` / `§7.4`.
    ALLOWED_HOSTS = [
      "www.googleapis.com",
      "oauth2.googleapis.com",
      "sheets.googleapis.com",
      "drive.googleapis.com",
      "gmail.googleapis.com",
      "calendar-json.googleapis.com",
      "docs.googleapis.com",
      "slides.googleapis.com",
      "chat.googleapis.com",
      "people.googleapis.com",
      "tasks.googleapis.com",
    ]
    if url.hostname not in ALLOWED_HOSTS:
      log.warn("Blocked outbound to " + url.hostname, {
        tenantId: this.ctx.props.tenantId,
        dynamicWorkerId: this.ctx.props.workerId,
      })
      return new Response("Blocked", { status: 403 })

    // 2. Inject per-user credentials (never visible to dynamic code)
    headers = new Headers(request.headers)
    token = await getGoogleToken(this.ctx.props.tenantId, this.ctx.props.account)
    headers.set("Authorization", "Bearer " + token)

    // 3. Audit log the request
    emitAuditEvent({
      type: "dynamic_worker_outbound",
      tenantId: this.ctx.props.tenantId,
      workerId: this.ctx.props.workerId,
      destination: url.hostname + url.pathname,
      method: request.method,
    })

    // 4. Forward the request
    return fetch(new Request(url, { method: request.method, headers, body: request.body }))
```

**Requirements:**

- The Egress Gateway MUST reject requests to any host not in the allowlist.
- The Egress Gateway MUST inject the correct per-tenant Google OAuth token.
- The Egress Gateway MUST log every outbound request for audit purposes.
- The Dynamic Worker code MUST NOT be able to access, read, or override the
  injected `Authorization` header.

### 6.3 Capability Binding Security

Capability stubs passed to Dynamic Workers via `env` provide typed, scoped
access:

```
// Parent defines capability
class DriveAPI extends WorkerEntrypoint<Env, UserProps>:
  async listFiles(query: string, pageSize: number):
    // Validate inputs
    validateResourceName(query)
    if pageSize < 1 or pageSize > 1000:
      throw new Error("Invalid pageSize")

    // Use parent's credentials — dynamic code never sees them
    token = await getGoogleToken(this.ctx.props.tenantId, this.ctx.props.account)
    return callDriveApi("files.list", { q: query, pageSize }, token)

// Dynamic Worker only receives the stub
worker = env.LOADER.load({
  env: {
    DRIVE: ctx.exports.DriveAPI({ props: { tenantId, account } }),
  },
  globalOutbound: ctx.exports.HttpGateway({ props: { tenantId, account } }),
  mainModule: "agent.js",
  modules: { "agent.js": userCode },
})
```

**Security properties of capability stubs:**

1. The Dynamic Worker can only call methods explicitly exposed by the
   `WorkerEntrypoint` subclass. Internal methods and parent bindings are
   inaccessible.
2. `ctx.props` scopes the capability per-tenant and per-account. The Dynamic
   Worker cannot change or forge props.
3. The capability implementation validates all inputs before forwarding to
   Google APIs.
4. Credentials exist only in the parent Worker's memory, never in the Dynamic
   Worker's isolate.

### 6.4 CPU and Memory Limits

Dynamic Workers are subject to Cloudflare's standard limits:

| Resource       | Limit (Paid Plan) | Enforcement            |
|----------------|-------------------|------------------------|
| CPU time       | 30 seconds        | Worker terminated       |
| Memory         | 128 MB            | Worker terminated       |
| Script size    | 10 MB             | Rejected at load time   |
| Subrequests    | 1,000/invocation  | Beyond limit throws     |

The server SHOULD impose stricter limits for AI-generated code:

- CPU timeout: 10 seconds (configurable per tenant).
- Maximum script size: 1 MB.
- Maximum subrequests: 100.

---

## 7. Rate Limiting

### 7.1 Per-Tenant Rate Limits

Rate limiting MUST be keyed on `tenantId`, not IP address. IP-based limiting
is ineffective because MCP clients may share IPs (NAT, VPN, corporate proxies).

```
async function checkRateLimit(tenantId, env):
  result = await env.MCP_RATE_LIMIT.limit({ key: tenantId })
  if not result.success:
    return {
      code: -32020,
      message: "Rate limit exceeded",
      data: {
        type: "rate_limited",
        retryAfterMs: result.retryAfter * 1000,
      }
    }
  return null
```

### 7.2 Default Limits

| Scope          | Limit               | Period    | Notes                          |
|----------------|----------------------|-----------|--------------------------------|
| Per tenant     | 100 requests         | 60 seconds | All MCP method calls           |
| Per tool (write)| 20 calls            | 60 seconds | Destructive tools only         |
| Per tenant (auth)| 10 OAuth flows     | 60 seconds | Account linking flows          |
| Dynamic Workers | 5 executions        | 60 seconds | Code Mode invocations (Phase 2)|

Limits SHOULD be configurable per tenant plan (free/pro/enterprise).

### 7.3 Defense-in-Depth Rate Limiting

```
Layer 1: Cloudflare WAF         — DDoS protection, bot management
Layer 2: Cloudflare Access      — Optional enterprise SSO gateway
Layer 3: Worker Rate Limiter    — Per-tenant, per-tool limits (§7.1)
Layer 4: Google API quotas      — Enforced by Google (not our control)
```

---

## 8. Audit Logging

### 8.1 Events That MUST Be Logged

| Event Category        | Events                                                         | Sensitivity |
|-----------------------|----------------------------------------------------------------|-------------|
| Authentication        | JWT verified, JWT rejected, JWT expired                        | Medium      |
| Account Lifecycle     | Account linked, account disconnected, default changed          | High        |
| Token Operations      | Token refreshed, token rotated, refresh failed, reauth required| High        |
| Tool Calls            | Tool invoked (name, service, method, status, latency)          | Medium      |
| Dynamic Execution     | Code Mode invoked, script loaded, execution completed/failed   | High        |
| Dynamic Egress        | Outbound request allowed, outbound request blocked             | High        |
| Rate Limiting         | Rate limit triggered (tenant, endpoint)                        | Low         |
| Admin Operations      | Master key rotation started/completed, migration events        | Critical    |

### 8.2 Log Record Format

All audit log records MUST include:

```json
{
  "id": "01HQSXZXPPFPKMDD32RKTFY6PV",
  "timestamp": "2026-04-16T14:30:00.000Z",
  "tenant_id": "user_01HBEQKA6K4QJAS93VPE39W1JT",
  "event_type": "tool_call",
  "session_id": "a1b2c3d4-...",
  "data": {
    "tool_name": "drive_files_list",
    "api_service": "drive",
    "api_method": "files.list",
    "http_status": 200,
    "latency_ms": 145
  }
}
```

**Requirements:**

- Log records MUST NOT contain credentials, access tokens, refresh tokens, or
  encryption keys.
- Log records MAY contain Google Account emails for account lifecycle events.
- Log records MUST include the `tenant_id` for filtering.
- All timestamps MUST be ISO 8601 in UTC.

### 8.3 Log Integrity

Audit logs are written to D1 via Cloudflare Queues. The Queue provides
at-least-once delivery. The D1 consumer MUST be idempotent (use ULID-based
primary keys with `INSERT OR IGNORE`).

For compliance-sensitive deployments, the server SHOULD additionally write
audit logs to an immutable external store (e.g., Cloudflare R2 with Object
Lock, or an external SIEM via Logpush).

### 8.4 Retention

| Log Type           | Retention    | Storage       |
|--------------------|--------------|---------------|
| Tool calls         | 90 days      | D1            |
| Auth events        | 1 year       | D1 + R2 archive |
| Dynamic execution  | 90 days      | D1            |
| Rate limit events  | 30 days      | D1            |

Retention periods SHOULD be configurable per tenant plan.

---

## 9. OAuth Client Reuse Risk

If multiple deployments, environments, or applications share the same Google
OAuth client (client ID / secret), a refresh-token revocation in one consumer
revokes access for **every** consumer tied to the same client + user pair.

**Requirements:**

- Production deployments SHOULD use dedicated Google OAuth clients per
  environment (prod / staging / preview) and per product surface.
- The default hosted `gws-mcp` service operates `auth_mode=shared_client`; its
  single client MUST NOT be reused by unrelated deployments.
- Operators running `auth_mode=byo_client` MUST provision their own Google
  OAuth client.
- When the server calls `google/disconnect-account`, it MUST warn the user
  that revocation at Google's end invalidates every token held by other
  applications using the same OAuth client for the same user.

---

## 10. Conformance Checklist

### 10.1 Core Security (Phase 1)

| ID    | Requirement                                                            | Status |
|-------|------------------------------------------------------------------------|--------|
| SC-1  | All requests authenticated via WorkOS JWT                              | ☐      |
| SC-2  | JWT verified against JWKS with RS256, expiry, issuer checks            | ☐      |
| SC-3  | JWKS cached in KV with 1-hour TTL                                      | ☐      |
| SC-4  | Tenant ID extracted from verified JWT, never from client input         | ☐      |
| SC-5  | SessionAgent DO addressed by `idFromName(tenantId)`                    | ☐      |
| SC-6  | Google credentials encrypted with per-tenant HKDF-derived AES-256-GCM | ☐      |
| SC-7  | Master Key stored as Worker secret, not in KV/D1/source               | ☐      |
| SC-8  | IV is 12 bytes of fresh randomness per encryption operation            | ☐      |
| SC-9  | OAuth state tokens: 256+ bits entropy, 5-minute TTL, single-use       | ☐      |
| SC-10 | All URL path segments percent-encoded                                  | ☐      |
| SC-11 | Resource names validated against traversal, control chars, length      | ☐      |
| SC-12 | Request bodies validated against Discovery schemas                     | ☐      |
| SC-13 | Query parameters assembled via URL builder, not string interpolation   | ☐      |
| SC-14 | Per-tenant rate limiting keyed on `tenantId`                           | ☐      |
| SC-15 | All tool calls and auth events logged to audit store                   | ☐      |
| SC-16 | Audit logs never contain tokens, secrets, or encryption keys           | ☐      |
| SC-17 | TLS enforced for all external communication                            | ☐      |
| SC-18 | No endpoint exposes cross-tenant data without admin authentication     | ☐      |
| SC-19 | Token refresh race conditions prevented by DO single-writer model      | ☐      |
| SC-20 | Master Key rotation supported without downtime                         | ☐      |

### 10.2 Extended Security (Phase 2)

| ID    | Requirement                                                            | Status |
|-------|------------------------------------------------------------------------|--------|
| SE-1  | Dynamic Workers: `globalOutbound` set to `null` or Egress Gateway      | ☐      |
| SE-2  | Egress Gateway: only `*.googleapis.com` allowed                        | ☐      |
| SE-3  | Egress Gateway: injects per-tenant Google token automatically          | ☐      |
| SE-4  | Egress Gateway: logs every outbound request                            | ☐      |
| SE-5  | Capability stubs: validate all inputs before Google API calls          | ☐      |
| SE-6  | Dynamic Worker code: CPU timeout ≤ 10 seconds (configurable)           | ☐      |
| SE-7  | Dynamic Worker code: maximum script size ≤ 1 MB                        | ☐      |
| SE-8  | Dynamic Worker logs captured via Tail Workers                          | ☐      |
| SE-9  | Dynamic Worker execution recorded in audit log                         | ☐      |

### 10.3 Full Security (Phase 3)

| ID    | Requirement                                                            | Status |
|-------|------------------------------------------------------------------------|--------|
| SF-1  | DO Facets: per-automation isolated SQLite storage                      | ☐      |
| SF-2  | Saved automation scripts: validated before storage                     | ☐      |
| SF-3  | Scheduled executions: run with same security controls as on-demand     | ☐      |
| SF-4  | Automation CRUD: authorized to owning tenant only                      | ☐      |

---

## 11. Open Questions

| ID    | Question                                                                     | Status |
|-------|-----------------------------------------------------------------------------|--------|
| SQ-1  | Should we encrypt the `client_id` in addition to `client_secret` and `refresh_token`? `client_id` is technically public but leaking it reveals which OAuth app is in use. | Open |
| SQ-2  | Maximum number of Google Accounts per tenant — what limit prevents abuse while remaining usable? | Open |
| SQ-3  | Should Dynamic Worker scripts be content-scanned (e.g., for obfuscated exfiltration patterns) before execution? | Open |
| SQ-4  | For EU data residency, should the Master Key be derived from a region-specific HSM? Cloudflare doesn't expose HSM-backed secrets today. | Open |
| SQ-5  | Should audit logs include a hash of the request body for forensic reconstruction, or is that a PII risk? | Open |

---

## Revision History

| Version | Date       | Changes         |
|---------|------------|-----------------|
| 0.1.0   | 2026-04-16 | Initial draft   |
