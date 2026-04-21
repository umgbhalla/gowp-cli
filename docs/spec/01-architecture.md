# GWS MCP Server — System Architecture

| Field    | Value                                             |
|----------|---------------------------------------------------|
| Status   | **Draft**                                         |
| Version  | 0.1.0                                             |
| Date     | 2026-04-16                                        |
| Authors  | (Architecture Team)                               |
| Tracking | `spec/01-architecture.md`                         |

> **Prerequisites.** This document assumes familiarity with `00-overview.md`,
> especially §1.6 (Glossary) and §2 (System Overview). Terms defined there are
> used without re-definition.

> **Notation.** RFC 2119 keywords: **MUST**, **MUST NOT**, **SHOULD**, **SHOULD
> NOT**, **MAY**.

---

## 1. Abstraction Layers

The system is organized into seven abstraction layers. Each layer has a defined
responsibility, clear inputs/outputs, and explicit boundaries. Implementors
SHOULD map source modules to layers and avoid cross-layer shortcuts.

```
Layer 7 ┌──────────────────────────────────────┐
        │  Observability                        │  Audit logs, metrics, tracing
Layer 6 ├──────────────────────────────────────┤
        │  Storage                              │  KV, D1, R2, DO SQLite
Layer 5 ├──────────────────────────────────────┤
        │  Execution                            │  URL build, HTTP call, response format
Layer 4 ├──────────────────────────────────────┤
        │  Discovery                            │  Parse docs, generate tool defs, cache
Layer 3 ├──────────────────────────────────────┤
        │  Routing                              │  Tool dispatch, account resolution
Layer 2 ├──────────────────────────────────────┤
        │  Auth                                 │  WorkOS JWT, Google OAuth, credential mgmt
Layer 1 ├──────────────────────────────────────┤
        │  Transport                            │  Streamable HTTP, SSE, session lifecycle
        └──────────────────────────────────────┘
```

### 1.1 Layer Descriptions

| Layer | Name          | Responsibility                                                                                          | Spec Document      |
|-------|---------------|--------------------------------------------------------------------------------------------------------|---------------------|
| 1     | Transport     | Accept MCP JSON-RPC over Streamable HTTP. Manage `mcp-session-id`. Handle POST/GET/DELETE semantics.   | `01` (this doc, §5) |
| 2     | Auth          | Validate WorkOS JWTs via JWKS. Manage Google OAuth consent flows. Encrypt/decrypt credential records.  | `02-auth`, `03-multi-account` |
| 3     | Routing       | Extract tool name from `tools/call`. Resolve Active Account. Dispatch to Discovery or Execution layer. | `01` (this doc, §4) |
| 4     | Discovery     | Fetch/cache Discovery Documents. Generate MCP tool definitions. Serve `tools/list` and meta-tool.      | `04-discovery-tools` |
| 5     | Execution     | Construct Google API URLs. Validate inputs against schemas. Execute HTTP requests. Format responses.    | `05-execution`      |
| 6     | Storage       | Read/write KV, D1, R2, DO SQLite. Provide typed accessors. Handle encryption at rest.                  | `07-infrastructure` |
| 7     | Observability | Emit structured log events. Write audit records via Queues. Expose metrics via Analytics Engine.        | `07-infrastructure`, `08-security` |

### 1.2 Cross-Cutting Concerns

These concerns span multiple layers and MUST be handled consistently:

- **Tenant context propagation.** The Tenant ID extracted at Layer 2 MUST be
  available to all lower layers without re-extraction. It is carried as a
  typed context object, not as a raw string passed through function arguments.
- **Error taxonomy.** Each layer defines its own error types. Errors MUST be
  mapped to MCP JSON-RPC error codes at Layer 1 before returning to the client
  (see §7).
- **Input validation.** Validation happens at the earliest possible layer.
  Transport-level validation (JSON parsing, protocol conformance) at Layer 1.
  Auth validation at Layer 2. Tool parameter validation at Layer 5 (against
  Discovery schemas).

---

## 2. Component Diagram

### 2.1 Primary Components

```
┌─────────────────────────────────────────────────────────────────────────┐
│                          Cloudflare Edge                                │
│                                                                         │
│  ┌───────────────────────────────────────────────────────────────────┐  │
│  │                     Worker (src/index.ts)                         │  │
│  │                                                                   │  │
│  │  ┌─────────────┐  ┌──────────────┐  ┌────────────────────────┐  │  │
│  │  │ Hono Router │──│ Auth         │──│ MCP Transport          │  │  │
│  │  │             │  │ Middleware   │  │ (StreamableHTTP)       │  │  │
│  │  │ /mcp        │  │ JWT verify  │  │ Session lifecycle      │  │  │
│  │  │ /auth/*     │  │ JWKS cache  │  │ SSE streaming          │  │  │
│  │  │ /.well-known│  │             │  │                        │  │  │
│  │  └──────┬──────┘  └──────┬──────┘  └────────────┬───────────┘  │  │
│  │         │                │                       │              │  │
│  └─────────┼────────────────┼───────────────────────┼──────────────┘  │
│            │                │                       │                  │
│  ┌─────────▼────────────────▼───────────────────────▼──────────────┐  │
│  │                    Durable Objects                               │  │
│  │                                                                   │  │
│  │  ┌──────────────────────────┐  ┌──────────────────────────────┐  │  │
│  │  │   SessionAgent DO        │  │   DiscoveryCache DO          │  │  │
│  │  │   (per Tenant)           │  │   (per Service)              │  │  │
│  │  │                          │  │                              │  │  │
│  │  │  ┌────────────────────┐  │  │  ┌────────────────────────┐  │  │  │
│  │  │  │ Credential Store   │  │  │  │ Discovery Document     │  │  │  │
│  │  │  │ (encrypted)        │  │  │  │ (cached JSON)          │  │  │  │
│  │  │  ├────────────────────┤  │  │  ├────────────────────────┤  │  │  │
│  │  │  │ Token Manager      │  │  │  │ Tool Definition Cache  │  │  │  │
│  │  │  │ (refresh, rotate)  │  │  │  │ (MCP tool objects)     │  │  │  │
│  │  │  ├────────────────────┤  │  │  ├────────────────────────┤  │  │  │
│  │  │  │ Account Index      │  │  │  │ Schema Index           │  │  │  │
│  │  │  │ (list, default)    │  │  │  │ (request body schemas) │  │  │  │
│  │  │  └────────────────────┘  │  │  └────────────────────────┘  │  │  │
│  │  └──────────────────────────┘  └──────────────────────────────┘  │  │
│  │                                                                   │  │
│  └───────────────────────────────────────────────────────────────────┘  │
│                                                                         │
│  ┌─────────────────┐  ┌─────────────────┐  ┌────────────────────────┐  │
│  │ KV Namespaces   │  │ D1 Database     │  │ R2 Bucket              │  │
│  │                 │  │                 │  │                        │  │
│  │ • JWKS_CACHE    │  │ • tenants       │  │ • Temp file staging    │  │
│  │ • OAUTH_STATE   │  │ • tool_calls    │  │ • Upload/download buf  │  │
│  │ • DISCOVERY_KV  │  │ • auth_events   │  │ • Auto-delete (1hr)   │  │
│  └─────────────────┘  └─────────────────┘  └────────────────────────┘  │
│                                                                         │
│  ┌─────────────────┐  ┌─────────────────┐                              │
│  │ Queue           │  │ Rate Limiter    │                              │
│  │ (audit writes)  │  │ (per-tenant)    │                              │
│  └─────────────────┘  └─────────────────┘                              │
└─────────────────────────────────────────────────────────────────────────┘
```

### 2.2 Phase 2 Components (Dynamic Workers)

These components are added in Phase 2 and are specified in `06-dynamic-workers.md`.

```
┌─────────────────────────────────────────────────────────────┐
│  Worker (parent)                                             │
│                                                              │
│  ┌─────────────────────────────────────────────────────┐    │
│  │ Capability Entrypoints (WorkerEntrypoint subclasses) │    │
│  │                                                       │    │
│  │  DriveAPI     GmailAPI    SheetsAPI    CalendarAPI    │    │
│  │  .listFiles() .send()    .getValues() .insertEvent() │    │
│  │  .getFile()   .search()  .update()    .listEvents()  │    │
│  └──────────────────────┬──────────────────────────────┘    │
│                          │ ctx.exports.<Class>()             │
│  ┌───────────────────────▼────────────────────────────┐     │
│  │ Worker Loader (env.LOADER)                          │     │
│  │                                                      │     │
│  │  .load(code) → one-shot isolate                      │     │
│  │  .get(id, cb) → cached isolate                       │     │
│  └──────────────────────┬─────────────────────────────┘     │
│                          │                                    │
│  ┌───────────────────────▼────────────────────────────┐     │
│  │ Dynamic Worker (child V8 isolate)                   │     │
│  │                                                      │     │
│  │  env.DRIVE  → DriveAPI capability stub               │     │
│  │  env.GMAIL  → GmailAPI capability stub               │     │
│  │  globalOutbound → HttpGateway (or null)              │     │
│  └─────────────────────────────────────────────────────┘     │
│                                                              │
│  ┌─────────────────────────────────────────────────────┐    │
│  │ HttpGateway (WorkerEntrypoint)                       │    │
│  │                                                       │    │
│  │  Intercepts all fetch()/connect() from dynamic code   │    │
│  │  • Allow only *.googleapis.com                        │    │
│  │  • Inject Bearer token per ctx.props.userId           │    │
│  │  • Audit log every request                            │    │
│  │  • Block all other destinations                       │    │
│  └─────────────────────────────────────────────────────┘    │
│                                                              │
│  ┌─────────────────────────────────────────────────────┐    │
│  │ TailWorker (WorkerEntrypoint)                        │    │
│  │                                                       │    │
│  │  Captures console.log/error from dynamic code         │    │
│  │  Forwards to observability pipeline                   │    │
│  └─────────────────────────────────────────────────────┘    │
└─────────────────────────────────────────────────────────────┘
```

---

## 3. Cloudflare Primitives Mapping

### 3.1 Durable Objects

| DO Class           | Addressing              | State                        | Lifecycle                   | Spec Reference          |
|--------------------|-------------------------|------------------------------|-----------------------------|--------------------------|
| `SessionAgent`     | `idFromName(tenantId)`  | Google credentials, account index, MCP session, preferences | Created on first auth; persists indefinitely | `03-multi-account §3` |
| `DiscoveryCache`   | `idFromName(serviceKey)` where `serviceKey = "{service}-{version}"` | Raw Discovery JSON, parsed tool definitions, schema index | Created on first access; refreshed every 24h | `04-discovery-tools §5` |

**SessionAgent addressing.** The DO is addressed by `tenantId` (WorkOS `sub`
claim), ensuring that all requests for a given user route to the same instance.
This provides:
- Single-writer consistency for token refresh (no concurrent refresh races).
- Colocated session + credential state.
- Deterministic routing (same user → same DO → same data center).

**DiscoveryCache addressing.** The DO is addressed by `{service}-{version}`
(e.g., `drive-v3`). Since Discovery Documents are public and user-independent,
a single DiscoveryCache DO serves all tenants for a given API service.

### 3.2 KV Namespaces

| Namespace       | Key Pattern                          | Value                          | TTL          | Purpose                           |
|-----------------|--------------------------------------|--------------------------------|--------------|-----------------------------------|
| `JWKS_CACHE`    | `jwks:{issuer_hash}`                 | JSON (JWKS key set)            | 1 hour       | Cache WorkOS JWKS for JWT verification |
| `OAUTH_STATE`   | `oauth-state:{state_token}`          | JSON `{tenantId, scopes, nonce}` | 5 minutes  | CSRF protection for Google OAuth consent |
| `DISCOVERY_KV`  | `discovery:{service}:{version}`      | JSON (raw Discovery Document)  | 25 hours     | Fast-path cache before DO fallback |

KV is used only for data that is either ephemeral (OAuth state) or has a clear
primary source (JWKS, Discovery docs). Credential Records are stored in
SessionAgent DO SQLite, not KV — see §3.1.

### 3.3 D1 Database

D1 stores relational data that spans tenants. It is written asynchronously via
Queues and read for analytics/admin queries.

```sql
CREATE TABLE tenants (
  id            TEXT PRIMARY KEY,    -- WorkOS user_id
  created_at    TEXT NOT NULL,
  plan          TEXT DEFAULT 'free',
  settings      TEXT                 -- JSON blob
);

CREATE TABLE tool_calls (
  id            TEXT PRIMARY KEY,    -- ULID
  tenant_id     TEXT NOT NULL,
  session_id    TEXT,
  tool_name     TEXT NOT NULL,
  api_service   TEXT NOT NULL,
  api_method    TEXT NOT NULL,
  http_status   INTEGER NOT NULL,
  latency_ms    INTEGER,
  created_at    TEXT NOT NULL,
  FOREIGN KEY (tenant_id) REFERENCES tenants(id)
);

CREATE TABLE auth_events (
  id            TEXT PRIMARY KEY,    -- ULID
  tenant_id     TEXT NOT NULL,
  event_type    TEXT NOT NULL,       -- login, refresh, revoke, scope_change, reauth_required
  google_email  TEXT,
  scopes        TEXT,                -- JSON array
  error         TEXT,
  created_at    TEXT NOT NULL,
  FOREIGN KEY (tenant_id) REFERENCES tenants(id)
);

CREATE INDEX idx_tool_calls_tenant ON tool_calls(tenant_id, created_at);
CREATE INDEX idx_auth_events_tenant ON auth_events(tenant_id, created_at);
```

### 3.4 R2 Bucket

| Bucket         | Key Pattern                        | TTL      | Purpose                           |
|----------------|-------------------------------------|----------|-----------------------------------|
| `TEMP_FILES`   | `{tenantId}/{ulid}/{filename}`     | 1 hour   | Stage uploads/downloads exceeding Worker memory (128MB) |

Objects are created with a lifecycle rule that auto-deletes after 1 hour.
See `05-execution.md §6` for the upload/download flow.

### 3.5 Queues

| Queue          | Producer              | Consumer             | Purpose                |
|----------------|-----------------------|----------------------|------------------------|
| `AUDIT_QUEUE`  | SessionAgent DO       | Queue consumer Worker | Decouple audit writes from the hot path |

The consumer Worker batches inserts into D1 for efficiency.

### 3.6 Rate Limiter

```jsonc
// wrangler.jsonc (excerpt)
{
  "rate_limits": [
    {
      "binding": "MCP_RATE_LIMIT",
      "namespace_id": "1001",
      "simple": { "limit": 100, "period": 60 }
    }
  ]
}
```

Rate limiting is keyed on `tenantId`, not IP address. See `08-security §6`.

---

## 4. Request Router

The Worker entry point is a Hono application that routes requests to the
appropriate handler.

### 4.1 Route Table

| Method  | Path                                      | Handler                         | Auth Required |
|---------|-------------------------------------------|---------------------------------|---------------|
| POST    | `/mcp`                                    | MCP JSON-RPC handler            | Yes           |
| GET     | `/mcp`                                    | SSE stream (server-initiated)   | Yes           |
| DELETE  | `/mcp`                                    | Session termination             | Yes           |
| GET     | `/.well-known/oauth-protected-resource`   | PRM metadata (RFC 9728)         | No            |
| GET     | `/auth/google/callback`                   | Google OAuth redirect callback  | Partial¹      |
| GET     | `/health`                                 | Health check                    | No            |

¹ The callback validates the `state` token from KV (which encodes the Tenant ID)
rather than requiring a full JWT.

### 4.2 Request Processing Pipeline

```
  Incoming Request
       │
       ▼
  ┌─────────────────┐
  │ 1. CORS         │  Add MCP-required headers:
  │    Middleware    │  mcp-session-id, mcp-protocol-version
  └────────┬────────┘
           │
  ┌────────▼────────┐
  │ 2. Rate Limit   │  Check env.MCP_RATE_LIMIT.limit({ key: tenantId })
  │    Check        │  → 429 if exceeded
  └────────┬────────┘
           │
  ┌────────▼────────┐
  │ 3. Auth         │  Validate Bearer JWT via WorkOS JWKS
  │    Middleware    │  Extract tenantId, orgId from claims
  └────────┬────────┘  Attach to Hono context: c.set('tenant', {...})
           │
  ┌────────▼────────┐
  │ 4. Body Parse   │  Parse JSON body (Hono middleware)
  │                 │  Store in c.set('parsedBody', ...)
  └────────┬────────┘
           │
  ┌────────▼────────┐
  │ 5. Route to DO  │  Construct DO ID: env.SESSION_AGENT.idFromName(tenantId)
  │                 │  Forward request to SessionAgent DO
  └────────┬────────┘
           │
  ┌────────▼────────┐
  │ 6. SessionAgent │  Handles MCP protocol:
  │    DO           │  • tools/list → DiscoveryCache DO
  │                 │  • tools/call → Resolve account → Execute
  │                 │  • initialize → Session setup
  └─────────────────┘
```

### 4.3 Tool Dispatch Within SessionAgent

When the SessionAgent receives a `tools/call` request:

```
function dispatchTool(name: string, args: object, tenant: TenantContext):
  // 1. Resolve which Google Account to use
  account = resolveAccount(args.account, tenant)
  if account is null:
    return MCP error "no_account_linked"

  // 2. Determine tool tier
  if name in CURATED_TOOLS:
    toolDef = CURATED_TOOLS[name]
  else if name starts with "google_workspace_discover":
    return handleMetaTool(args)
  else if name starts with "google_workspace_execute_code":
    return handleCodeMode(args, tenant)    // Phase 2, see 06-dynamic-workers
  else:
    // Dynamic tool — look up in DiscoveryCache
    toolDef = await fetchDynamicToolDef(name)
    if toolDef is null:
      return MCP error "tool_not_found"

  // 3. Get Google access token for the resolved account
  token = await getGoogleToken(tenant.id, account.email)
  if token.needsReauth:
    return MCP error "reauth_required" with reconnect URL

  // 4. Execute via Execution layer (see 05-execution)
  result = await executeGoogleApiCall(toolDef, args, token)

  // 5. Emit audit event (async, non-blocking)
  emitAuditEvent(tenant.id, name, result.status, result.latencyMs)

  return result
```

---

## 5. Transport Layer

### 5.1 Transport Choice

The server uses `WebStandardStreamableHTTPServerTransport` from
`@modelcontextprotocol/server`. This transport:

- Uses only Web Standard APIs (`Request`, `Response`, `ReadableStream`).
- Runs natively on Cloudflare Workers (selected via `workerd` export condition).
- Handles POST (JSON-RPC), GET (SSE), and DELETE (session close).
- Supports stateful sessions via `mcp-session-id` header.

### 5.2 Session Management

Sessions are **stateful**. The server MUST provide a `sessionIdGenerator` that
produces UUIDs:

```typescript
const transport = new WebStandardStreamableHTTPServerTransport({
  sessionIdGenerator: () => crypto.randomUUID(),
  onsessioninitialized: async (sessionId) => {
    // Store session metadata in SessionAgent DO
  },
  onsessionclosed: async (sessionId) => {
    // Clean up session state, emit audit event
  },
});
```

Session state lives within the SessionAgent Durable Object. Because DOs are
single-threaded, there are no race conditions on session state mutations.

### 5.3 Protocol Version

The server MUST support MCP protocol version `2025-11-25`. It SHOULD accept
newer protocol versions when the SDK supports them. The `mcp-protocol-version`
header is validated on all non-`initialize` requests.

### 5.4 SSE Streaming

For `tools/call` requests that may take >5 seconds (e.g., large file operations),
the transport returns an SSE stream (`text/event-stream`) with progress events.
The default behavior is SSE for all POST requests containing JSON-RPC requests
(`enableJsonResponse: false`).

### 5.5 CORS Configuration

The Worker MUST set the following CORS headers:

```
Access-Control-Allow-Origin: *
Access-Control-Allow-Methods: GET, POST, DELETE, OPTIONS
Access-Control-Allow-Headers: Content-Type, mcp-session-id, Last-Event-ID,
                              mcp-protocol-version, Authorization
Access-Control-Expose-Headers: mcp-session-id, mcp-protocol-version
```

---

## 6. Compatibility Sources

This architecture is defined by protocol and behavior contracts, not by any
local tool. Algorithmic parity across implementations is enforced by a shared
compatibility fixture set.

### 6.1 Normative algorithms (versioned fixtures)

| Pattern                      | Normative reference                          | Fixture name                            |
|------------------------------|----------------------------------------------|-----------------------------------------|
| Discovery Document parsing   | `04-discovery-tools §2`                      | `discovery-parse-v1.json`               |
| Service registry             | `04-discovery-tools §3`                      | `service-registry-v1.json`              |
| URL path template rendering  | `05-execution §2`                            | `url-render-v1.json`                    |
| Path segment encoding        | `05-execution §2.3`, `08-security §5`        | `path-encoding-v1.json`                 |
| Resource name validation     | `08-security §5`                             | `resource-name-v1.json`                 |
| Schema-based body validation | `05-execution §3`                            | `body-validate-v1.json`                 |
| AES-256-GCM credential envelope | `03-multi-account §7`                    | `credential-encryption-v1.json`         |
| OAuth token refresh state machine | `03-multi-account §5`                  | `oauth-flow-v1.json`                    |

Any implementation — TypeScript, Rust, or otherwise — MUST produce identical
results for the published golden I/O vectors.

### 6.2 Deployment shape

| Aspect                 | This spec (hosted MCP server)                  |
|------------------------|------------------------------------------------|
| Auth method            | OAuth 2.1 at MCP transport (browser redirect to hosted server; no `localhost`) |
| Credential storage     | DO SQLite source of truth + HKDF-derived per-tenant keys (see `03-multi-account §7`) |
| Discovery cache        | DiscoveryCache DO + KV fast path (24h TTL)     |
| Multi-account          | First-class multi-account per tenant           |
| Output format          | MCP `CallToolResult` content blocks            |
| Pagination             | `maxResults` param + cursor tool               |

Local developer tools that link against the same fixture suite are supported
but strictly out of scope for this specification (see `00-overview.md` NG-1 /
NG-6).

---

## 7. Error Taxonomy

Errors MUST be mapped to MCP JSON-RPC error codes at the transport layer.

### 7.1 Error Code Mapping

| Error Category            | MCP Error Code | JSON-RPC Code | Description                                     |
|---------------------------|----------------|---------------|-------------------------------------------------|
| Parse error               | `ParseError`   | -32700        | Malformed JSON-RPC                              |
| Invalid request           | `InvalidRequest` | -32600      | Missing required JSON-RPC fields                |
| Method not found          | `MethodNotFound` | -32601      | Unknown MCP method                              |
| Invalid params            | `InvalidParams`  | -32602      | Tool parameter validation failure               |
| Internal error            | `InternalError`  | -32603      | Unhandled server error                          |
| Tool not found            | `InvalidParams`  | -32602      | Tool name not in curated or dynamic catalog     |
| Auth required             | Custom           | -32001       | No valid WorkOS JWT presented                   |
| Reauth required           | Custom           | -32002       | Google token invalid, re-consent needed         |
| No account linked         | Custom           | -32003       | Tenant has no Google Accounts linked            |
| Account not found         | Custom           | -32004       | Specified Google Account not linked to tenant   |
| Google API error          | Custom           | -32010       | Upstream Google API returned an error           |
| Rate limited              | Custom           | -32020       | Per-tenant rate limit exceeded                  |
| Scope insufficient        | Custom           | -32005       | Google Account lacks required OAuth scopes      |

### 7.2 Error Response Format

All custom errors MUST include structured `data` to aid client recovery:

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "error": {
    "code": -32002,
    "message": "Google account requires re-authentication",
    "data": {
      "type": "reauth_required",
      "account": "user@example.com",
      "reconnect_url": "https://gws-mcp.example.com/auth/google/connect?tenant=...",
      "hint": "The refresh token for this account has been revoked. Visit the URL to re-authorize."
    }
  }
}
```

---

## 8. Deployment Topology

### 8.1 Single-Region Model (v1)

```
┌─────────────────────────────────────────────┐
│              Cloudflare Network              │
│                                             │
│  ┌───────────────────────────────────────┐  │
│  │  Worker (global — runs at any PoP)    │  │
│  │  • Stateless request routing          │  │
│  │  • KV reads (JWKS, Discovery fast-path)│  │
│  │  • Rate limit checks                 │  │
│  └────────────────┬──────────────────────┘  │
│                   │ DO routing                │
│  ┌────────────────▼──────────────────────┐  │
│  │  Durable Objects (placed near first   │  │
│  │  request — typically user's region)    │  │
│  │                                       │  │
│  │  SessionAgent DOs — per user          │  │
│  │  DiscoveryCache DOs — per API service │  │
│  └───────────────────────────────────────┘  │
│                                             │
│  ┌───────────────────────────────────────┐  │
│  │  D1 (primary region — configured)     │  │
│  │  R2 (auto-region)                     │  │
│  │  KV (global, eventually consistent)   │  │
│  └───────────────────────────────────────┘  │
└─────────────────────────────────────────────┘
```

### 8.2 EU Jurisdiction Option

For tenants requiring EU data residency:

```typescript
export default SessionAgent.serve("/mcp", {
  binding: "SESSION_AGENT",
  jurisdiction: "eu",
});
```

This constrains all Durable Object state (credentials, session data) to EU
data centers. The Worker entry point still runs globally, but stateful
operations are restricted to the EU jurisdiction.

### 8.3 Environment Promotion

```
Feature branch   →   Preview deployment     (wrangler deploy --env preview)
       │
       ▼
main branch      →   Staging               (wrangler deploy --env staging)
       │
       ▼ (manual approval)
Release tag      →   Production            (wrangler deploy --env production)
```

Each environment has independent KV namespaces, D1 databases, and Worker
secrets. Durable Object migrations are versioned via `wrangler.jsonc` tags.

---

## 9. Wrangler Configuration (Reference)

```jsonc
{
  "$schema": "node_modules/wrangler/config-schema.json",
  "name": "gws-mcp-server",
  "main": "src/index.ts",
  "compatibility_date": "2026-04-01",
  "compatibility_flags": ["nodejs_compat"],

  "durable_objects": {
    "bindings": [
      { "name": "SESSION_AGENT", "class_name": "SessionAgent" },
      { "name": "DISCOVERY_CACHE", "class_name": "DiscoveryCache" }
    ]
  },
  "migrations": [
    { "tag": "v1", "new_sqlite_classes": ["SessionAgent", "DiscoveryCache"] }
  ],

  "kv_namespaces": [
    { "binding": "JWKS_CACHE", "id": "..." },
    { "binding": "OAUTH_STATE", "id": "..." },
    { "binding": "DISCOVERY_KV", "id": "..." }
  ],

  "d1_databases": [
    { "binding": "AUDIT_DB", "database_name": "gws-mcp-audit", "database_id": "..." }
  ],

  "r2_buckets": [
    { "binding": "TEMP_FILES", "bucket_name": "gws-mcp-temp" }
  ],

  "queues": {
    "producers": [
      { "binding": "AUDIT_QUEUE", "queue": "gws-mcp-audit" }
    ],
    "consumers": [
      { "queue": "gws-mcp-audit", "max_batch_size": 100, "max_batch_timeout": 5 }
    ]
  },

  "rate_limits": [
    {
      "binding": "MCP_RATE_LIMIT",
      "namespace_id": "1001",
      "simple": { "limit": 100, "period": 60 }
    }
  ],

  // Phase 2
  "worker_loaders": [
    { "binding": "LOADER" }
  ],

  "vars": {
    "ENVIRONMENT": "production"
  }
}
```

Secrets (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `WORKOS_CLIENT_ID`,
`WORKOS_API_KEY`, `MASTER_ENCRYPTION_KEY`) are set via `wrangler secret put`
and are never committed to source control.

---

## 10. TypeScript SDK Integration

### 10.1 SDK Package

The server uses `@modelcontextprotocol/server` (v2.x) with the Hono middleware
package `@modelcontextprotocol/hono`.

### 10.2 Workers-Specific Behavior

The SDK automatically adapts to the `workerd` runtime:

| Concern                | Node.js                     | Workers (`workerd`)                |
|------------------------|-----------------------------|------------------------------------|
| JSON Schema validation | AJV (uses `eval`)           | `@cfworker/json-schema` (no eval) |
| stdio transport        | Available                   | Blocked (throws "not supported")   |
| Default transport      | Both stdio and HTTP         | HTTP only                          |
| Crypto                 | Node `crypto`               | Web Crypto API                     |

These shims are selected at bundle time via `package.json` export conditions
(`"workerd"` condition). No manual configuration is needed.

### 10.3 Integration Pattern

```typescript
import { McpServer } from '@modelcontextprotocol/server';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/server';
import { Hono } from 'hono';
import { cors } from 'hono/cors';

// Create MCP server with declared capabilities
const mcpServer = new McpServer({
  name: 'google-workspace',
  version: '1.0.0',
}, {
  capabilities: {
    tools: { listChanged: true },
    resources: { listChanged: true, subscribe: true },
  },
  instructions: 'Google Workspace MCP server. Supports Drive, Gmail, Calendar, Sheets, and more.',
});

// Register curated tools (see 04-discovery-tools)
registerCuratedTools(mcpServer);

// Hono app with MCP-required CORS
const app = new Hono();
app.use('*', cors({ /* see §5.5 */ }));
app.use('/mcp', authMiddleware);

app.all('/mcp', async (c) => {
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: () => crypto.randomUUID(),
  });
  await mcpServer.connect(transport);
  return transport.handleRequest(c.req.raw, {
    parsedBody: await c.req.json(),
    authInfo: c.get('tenant'),
  });
});
```

> **Note:** In production, the `McpServer` and transport are managed within
> the SessionAgent Durable Object, not at the Worker level. The above shows
> the integration pattern; see `07-infrastructure.md` for the DO-based
> implementation.

---

## 11. Open Questions

| ID    | Question                                                                      | Status |
|-------|-------------------------------------------------------------------------------|--------|
| AQ-1  | Should DiscoveryCache be a DO or KV-only? DOs add consistency but also latency for a read-heavy, write-rare workload. | Open |
| AQ-2  | McpAgent (Cloudflare Agents SDK) vs raw Hono + WebStandardStreamableHTTPServerTransport? McpAgent provides session DO management out of the box but adds a dependency. | Open |
| AQ-3  | Should the Queue consumer batch D1 inserts or use individual writes? Batching improves throughput but delays audit visibility. | Open |
| AQ-4  | How to handle Durable Object relocation (Cloudflare may move DOs between data centers)? Credential encryption keys must work regardless of location. | Resolved: HKDF derivation is location-independent. |

---

## Revision History

| Version | Date       | Changes         |
|---------|------------|-----------------|
| 0.1.0   | 2026-04-16 | Initial draft   |
