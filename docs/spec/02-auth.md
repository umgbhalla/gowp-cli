# Spec 02 — Authentication & Authorization

| Field    | Value                                                          |
|----------|----------------------------------------------------------------|
| Status   | Draft                                                          |
| Authors  | GWS MCP Team                                                   |
| Created  | 2026-04-16                                                     |
| Depends  | spec/00-overview.md, spec/01-architecture.md                   |
| See also | spec/03-multi-account.md, spec/08-security.md                  |

---

## 1. Purpose

This document specifies the authentication and authorization architecture for the
GWS MCP Server — a Cloudflare Worker that exposes Google Workspace APIs through the
Model Context Protocol. It defines how MCP Clients authenticate to the server, how the
server validates bearer tokens, and how the two-layer scope model (MCP scopes vs Google
scopes) operates.

The design uses **WorkOS AuthKit** as an external OAuth 2.1 Authorization Server (AS).
The GWS MCP Server acts as a **Resource Server** that validates JWTs issued by AuthKit
and manages Google Workspace credentials internally (see spec/03-multi-account.md).

---

## 2. Goals and Non-Goals

### 2.1 Goals

1. Spec-compliant MCP authorization per the MCP 2025-11-25 specification.
2. Support both CIMD (Client ID Metadata Documents) and DCR (Dynamic Client
   Registration) for client identity.
3. PKCE S256 enforcement on all authorization code flows.
4. Resource-bound tokens via RFC 8707.
5. Stateless token validation using JWKS (no introspection call per request).
6. Transparent token refresh by MCP Clients.
7. Clean separation between MCP-level scopes (user identity) and Google-level
   scopes (Workspace API access).

### 2.2 Non-Goals

- This spec does NOT cover storage of Google Workspace credentials (see spec/03-multi-account.md).
- This spec does NOT cover service-to-service machine auth (future extension).
- This spec does NOT implement a custom AS; WorkOS AuthKit is the AS.
- This spec does NOT define rate limiting (see spec/07-infrastructure.md).

---

## 3. Terminology

| Term                    | Definition                                                                                              |
|-------------------------|---------------------------------------------------------------------------------------------------------|
| MCP Client              | Application that connects to the GWS MCP Server (Claude Desktop, Cursor, VS Code, custom agents).      |
| Resource Server (RS)    | The GWS MCP Server on Cloudflare Workers. Validates tokens and serves Workspace API data.               |
| Authorization Server (AS) | WorkOS AuthKit (`https://<project>.authkit.app`). Issues and manages OAuth 2.1 tokens.                 |
| Protected Resource Metadata (PRM) | RFC 9728 document at `/.well-known/oauth-protected-resource` describing the RS.                |
| AS Metadata             | RFC 8414 document at `/.well-known/oauth-authorization-server` on the AS.                               |
| CIMD                    | Client ID Metadata Document — the client's `client_id` is an HTTPS URL hosting a JSON metadata doc.    |
| DCR                     | Dynamic Client Registration (RFC 7591) — client registers via POST to the AS.                           |
| PKCE                    | Proof Key for Code Exchange (RFC 7636) — prevents authorization code interception.                      |
| MCP Scope               | Scope granted by the AS controlling MCP-level access (`openid`, `profile`, `email`, `offline_access`).  |
| Google Scope            | OAuth 2.0 scope for Google Workspace APIs (e.g., `https://www.googleapis.com/auth/drive`). Internal.    |
| User ID                 | The `sub` claim from a validated WorkOS JWT — the canonical user identifier within the MCP system.       |
| Organization ID         | The `org_id` claim from a validated WorkOS JWT — the tenant boundary for multi-org deployments.          |

Terms use RFC 2119 language: MUST, MUST NOT, SHOULD, SHOULD NOT, MAY.

---

## 4. Architecture Overview

```
┌──────────────┐        ┌──────────────────────┐        ┌──────────────────────┐
│  MCP Client   │───────▶│  WorkOS AuthKit        │───────▶│  GWS MCP Server      │
│  (Claude,     │  OAuth │  (Authorization        │  JWT   │  (Resource Server     │
│   Cursor,     │  2.1   │   Server)              │  valid │   on CF Workers)     │
│   VS Code)    │◀───────│                        │◀───────│                      │
└──────────────┘        └──────────────────────┘        └──────┬───────────────┘
                                                                │
                                                                │ Google OAuth
                                                                │ (internal)
                                                                ▼
                                                        ┌──────────────────┐
                                                        │  Google APIs      │
                                                        │  (Drive, Gmail,   │
                                                        │   Calendar, etc.) │
                                                        └──────────────────┘
```

**Roles:**

1. **MCP Client** — Discovers auth endpoints via PRM, registers via CIMD or DCR,
   drives the OAuth flow, sends bearer tokens.
2. **WorkOS AuthKit (AS)** — Hosts login UI, issues JWTs, manages refresh tokens,
   serves AS metadata, validates CIMD documents, supports DCR.
3. **GWS MCP Server (RS)** — Serves PRM, validates JWTs via JWKS, extracts User ID,
   delegates to per-user credential stores (spec/03-multi-account.md).

---

## 5. Discovery and Metadata Endpoints

### 5.1 Protected Resource Metadata (RFC 9728)

The RS MUST serve the following document at:

```
GET /.well-known/oauth-protected-resource
```

Response (200 OK, `application/json`):

```json
{
  "resource": "https://gws-mcp.example.com/mcp",
  "authorization_servers": [
    "https://<project>.authkit.app"
  ],
  "scopes_supported": [
    "openid",
    "profile",
    "email",
    "offline_access"
  ],
  "bearer_methods_supported": ["header"],
  "resource_name": "Google Workspace MCP Server",
  "resource_documentation": "https://github.com/example/gws-mcp"
}
```

**Field semantics:**

| Field                    | Required | Description                                                           |
|--------------------------|----------|-----------------------------------------------------------------------|
| `resource`               | MUST     | The canonical RS identifier. MUST match the `resource` parameter in token requests. |
| `authorization_servers`  | MUST     | Array with exactly one entry pointing to the WorkOS AuthKit base URL. |
| `scopes_supported`       | MUST     | MCP-level scopes. MUST include `openid`. SHOULD include `profile`, `email`, `offline_access`. |
| `bearer_methods_supported` | MUST   | MUST be `["header"]`. Query-string and form-body bearer methods are NOT supported. |
| `resource_name`          | SHOULD   | Human-readable name displayed during consent.                         |
| `resource_documentation` | MAY      | URL to developer documentation.                                       |

**Path-aware discovery:** Per RFC 9728 §3, the PRM URL is constructed by
inserting `/.well-known/oauth-protected-resource` between the host and the
resource path. For resource `https://gws-mcp.example.com/mcp`, the PRM URL is:

```
https://gws-mcp.example.com/.well-known/oauth-protected-resource/mcp
```

The RS MUST serve the PRM at this path. It MAY also serve it at the root path
`/.well-known/oauth-protected-resource` for convenience, but compliant clients
use the path-aware form.

### 5.2 WWW-Authenticate Response

When the RS receives a request without a valid bearer token, it MUST respond:

```
HTTP/1.1 401 Unauthorized
WWW-Authenticate: Bearer error="invalid_token",
  error_description="No access token provided",
  resource_metadata="https://gws-mcp.example.com/.well-known/oauth-protected-resource/mcp"
Content-Type: application/json

{
  "error": "invalid_token",
  "error_description": "No access token provided"
}
```

When the RS receives a token with insufficient scopes:

```
HTTP/1.1 403 Forbidden
WWW-Authenticate: Bearer error="insufficient_scope",
  error_description="Required scope: admin",
  scope="admin",
  resource_metadata="https://gws-mcp.example.com/.well-known/oauth-protected-resource/mcp"
Content-Type: application/json

{
  "error": "insufficient_scope",
  "error_description": "Required scope: admin"
}
```

**Rules:**
- The `resource_metadata` parameter MUST always be present in `WWW-Authenticate`.
- The `scope` parameter MUST be present when error is `insufficient_scope`.
- The body MUST be a JSON object with `error` and `error_description` fields.

### 5.3 Authorization Server Metadata (Provided by WorkOS)

The MCP Client fetches AS Metadata from WorkOS AuthKit at:

```
GET https://<project>.authkit.app/.well-known/oauth-authorization-server
```

Expected response (served by WorkOS, not by RS):

```json
{
  "issuer": "https://<project>.authkit.app",
  "authorization_endpoint": "https://<project>.authkit.app/authorize",
  "token_endpoint": "https://<project>.authkit.app/oauth/token",
  "registration_endpoint": "https://<project>.authkit.app/oauth/register",
  "introspection_endpoint": "https://<project>.authkit.app/oauth/introspect",
  "jwks_uri": "https://<project>.authkit.app/oauth2/jwks",
  "scopes_supported": ["openid", "profile", "email", "offline_access"],
  "response_types_supported": ["code"],
  "grant_types_supported": ["authorization_code", "refresh_token"],
  "code_challenge_methods_supported": ["S256"],
  "token_endpoint_auth_methods_supported": [
    "none",
    "client_secret_post",
    "private_key_jwt"
  ],
  "client_id_metadata_document_supported": true
}
```

The RS does not serve this endpoint — it is operated entirely by WorkOS. It is
documented here for completeness and to establish expectations about the fields
the MCP Client will receive.

---

## 6. Client Registration

### 6.1 CIMD (Client ID Metadata Documents) — Preferred

CIMD is the MCP specification's preferred client identity mechanism. The
`client_id` IS an HTTPS URL pointing to a JSON document that describes the client.

**Example CIMD document** (hosted by the MCP Client at its `client_id` URL):

```json
// GET https://claude.ai/oauth/client.json
{
  "client_id": "https://claude.ai/oauth/client.json",
  "client_name": "Claude Desktop",
  "redirect_uris": ["https://claude.ai/oauth/callback"],
  "response_types": ["code"],
  "grant_types": ["authorization_code", "refresh_token"],
  "token_endpoint_auth_method": "none",
  "scope": "openid profile email offline_access"
}
```

**CIMD Validation Rules** (enforced by the AS):

1. `client_id` MUST be an HTTPS URL.
2. `client_id` MUST have a non-root path (no `https://example.com/`).
3. `client_id` MUST NOT contain fragments, userinfo, or `..`/`.` path segments.
4. The fetched document's `client_id` field MUST exactly match the request's `client_id`.
5. `client_secret` MUST NOT be present in the document.
6. `token_endpoint_auth_method` MUST NOT be a shared-secret method (e.g., `client_secret_basic`).
7. `redirect_uris` MUST be HTTPS (except `http://localhost` for development).

**Flow:**

```
MCP Client                        WorkOS AuthKit (AS)
    │                                    │
    │ 1. GET /authorize?                 │
    │    client_id=https://claude.ai/... │
    │ ──────────────────────────────────▶│
    │                                    │
    │    2. AS fetches client_id URL     │
    │    GET https://claude.ai/oauth/... │
    │    ◀ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─│
    │    { CIMD JSON }                   │
    │    ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ▶│
    │                                    │
    │    3. AS validates CIMD            │
    │    4. AS redirects to consent      │
    │ ◀─────────────────────────────────│
```

### 6.2 DCR (Dynamic Client Registration) — Fallback

For MCP Clients that do not host a CIMD document, the AS supports DCR:

```
POST https://<project>.authkit.app/oauth/register
Content-Type: application/json

{
  "client_name": "My Custom MCP Client",
  "redirect_uris": ["http://localhost:8080/callback"],
  "grant_types": ["authorization_code", "refresh_token"],
  "response_types": ["code"],
  "token_endpoint_auth_method": "none",
  "scope": "openid profile email offline_access"
}
```

Response:

```json
{
  "client_id": "client_01HBEQKA6K4QJAS93VPE39W1JT",
  "client_name": "My Custom MCP Client",
  "redirect_uris": ["http://localhost:8080/callback"],
  "grant_types": ["authorization_code", "refresh_token"],
  "token_endpoint_auth_method": "none"
}
```

**The RS MUST support both CIMD and DCR clients.** Token validation is identical
regardless of how the client registered — the JWT claims are the same.

### 6.3 WorkOS Dashboard Configuration

The following settings MUST be enabled in the WorkOS Dashboard under
**Connect → Configuration**:

| Setting                           | Value     | Notes                                |
|-----------------------------------|-----------|--------------------------------------|
| Client ID Metadata Document       | Enabled   | Preferred for modern MCP clients     |
| Dynamic Client Registration       | Enabled   | Fallback for older / local clients   |
| PKCE Required                     | Enforced  | OAuth 2.1 mandates S256             |
| Allowed Redirect URIs             | Configured | Wildcards for localhost development  |
| Token Lifetime (access)           | 3600s     | 1 hour, matching Google token TTL    |
| Refresh Token Enabled             | Yes       | Required for `offline_access` scope  |

---

## 7. Authorization Flow

### 7.1 Full Sequence

```
MCP Client                   GWS MCP Server (RS)          WorkOS AuthKit (AS)
    │                              │                            │
    │  1. POST /mcp (no token)     │                            │
    │ ────────────────────────────▶│                            │
    │                              │                            │
    │  2. 401 + WWW-Authenticate   │                            │
    │ ◀────────────────────────────│                            │
    │                              │                            │
    │  3. GET /.well-known/oauth-protected-resource/mcp         │
    │ ────────────────────────────▶│                            │
    │                              │                            │
    │  4. PRM response             │                            │
    │    { resource, auth_servers } │                            │
    │ ◀────────────────────────────│                            │
    │                              │                            │
    │  5. GET /.well-known/oauth-authorization-server           │
    │ ─────────────────────────────────────────────────────────▶│
    │                              │                            │
    │  6. AS Metadata response     │                            │
    │    { endpoints, scopes, ... } │                           │
    │ ◀─────────────────────────────────────────────────────────│
    │                              │                            │
    │  7. [CIMD: client hosts metadata at client_id URL]        │
    │     [DCR: POST /oauth/register → receives client_id]      │
    │                              │                            │
    │  8. Generate PKCE pair:      │                            │
    │     code_verifier = random(43..128 chars)                 │
    │     code_challenge = base64url(SHA-256(code_verifier))    │
    │                              │                            │
    │  9. GET /authorize?          │                            │
    │     response_type=code&      │                            │
    │     client_id=<url_or_id>&   │                            │
    │     redirect_uri=<callback>& │                            │
    │     code_challenge=<hash>&   │                            │
    │     code_challenge_method=S256& │                         │
    │     state=<csrf>&            │                            │
    │     scope=openid+profile+email+offline_access&            │
    │     resource=https://gws-mcp.example.com/mcp              │
    │ ─────────────────────────────────────────────────────────▶│
    │                              │                            │
    │  10. User authenticates via AuthKit hosted UI             │
    │  11. User consents to requested scopes                    │
    │                              │                            │
    │  12. 302 redirect to:        │                            │
    │     <redirect_uri>?code=<auth_code>&state=<csrf>          │
    │ ◀─────────────────────────────────────────────────────────│
    │                              │                            │
    │  13. Client validates state matches step 9                │
    │                              │                            │
    │  14. POST /oauth/token       │                            │
    │     grant_type=authorization_code&                        │
    │     code=<auth_code>&        │                            │
    │     redirect_uri=<callback>& │                            │
    │     code_verifier=<original>& │                           │
    │     resource=https://gws-mcp.example.com/mcp              │
    │ ─────────────────────────────────────────────────────────▶│
    │                              │                            │
    │  15. Token response          │                            │
    │     { access_token, refresh_token, expires_in, scope }    │
    │ ◀─────────────────────────────────────────────────────────│
    │                              │                            │
    │  16. POST /mcp               │                            │
    │     Authorization: Bearer <access_token>                  │
    │ ────────────────────────────▶│                            │
    │                              │                            │
    │  17. RS validates JWT (§8)   │                            │
    │  18. RS extracts user_id     │                            │
    │  19. RS serves MCP response  │                            │
    │ ◀────────────────────────────│                            │
```

### 7.2 PKCE S256 — Mandatory

OAuth 2.1 mandates PKCE with S256 for all authorization code flows. The RS
MUST reject token exchange requests that do not include a valid `code_verifier`.

**PKCE pair generation (pseudocode):**

```
function generate_pkce_pair():
  code_verifier = base64url_encode(random_bytes(32))  // 43 chars
  code_challenge = base64url_encode(sha256(code_verifier))
  return (code_verifier, code_challenge)
```

**Constraints:**
- `code_verifier` length: 43–128 characters (RFC 7636 §4.1).
- `code_challenge_method` MUST be `S256`. The AS MUST NOT accept `plain`.
- The `code_verifier` MUST be stored client-side and never transmitted before
  the token exchange step.

### 7.3 Resource Binding (RFC 8707)

The `resource` parameter MUST be included in both the authorization request
(step 9) and the token exchange request (step 14). This binds the resulting
token to the specific RS.

```
resource=https://gws-mcp.example.com/mcp
```

The value MUST exactly match the `resource` field in the PRM (Section 5.1).
Tokens issued without resource binding MAY be rejected by the RS.

### 7.4 Token Exchange — Request

```
POST https://<project>.authkit.app/oauth/token
Content-Type: application/x-www-form-urlencoded

grant_type=authorization_code
&code=<authorization_code>
&redirect_uri=https://claude.ai/oauth/callback
&code_verifier=<original_code_verifier>
&resource=https://gws-mcp.example.com/mcp
```

For CIMD clients, no `client_secret` is required (`token_endpoint_auth_method: none`).

### 7.5 Token Exchange — Response

```json
{
  "access_token": "eyJhbGciOiJSUzI1NiIs...",
  "token_type": "Bearer",
  "expires_in": 3600,
  "refresh_token": "rt_01HQSXZGF8FHF7A9ZZFCW...",
  "scope": "openid profile email offline_access"
}
```

| Field           | Type   | Description                                          |
|-----------------|--------|------------------------------------------------------|
| `access_token`  | string | JWT signed by AS. Validated by RS via JWKS.          |
| `token_type`    | string | Always `"Bearer"`.                                   |
| `expires_in`    | number | Token lifetime in seconds. Typically 3600.           |
| `refresh_token` | string | Opaque string for obtaining new access tokens.       |
| `scope`         | string | Space-delimited scopes granted.                      |

---

## 8. JWT Validation on the Resource Server

### 8.1 JWKS Endpoint

The RS validates access tokens using JSON Web Key Sets published by the AS at:

```
GET https://<project>.authkit.app/oauth2/jwks
```

Response:

```json
{
  "keys": [
    {
      "kty": "RSA",
      "use": "sig",
      "kid": "key_01HBEQKA...",
      "alg": "RS256",
      "n": "<modulus>",
      "e": "AQAB"
    }
  ]
}
```

### 8.2 JWKS Caching

The RS MUST cache JWKS keys to avoid per-request network calls. Caching
strategy:

```
function get_jwks():
  cached = KV.get("jwks:cache")
  if cached AND cached.fetched_at > now() - 3600:
    return cached.keys
  
  // Fetch fresh keys
  response = fetch("https://<project>.authkit.app/oauth2/jwks")
  keys = response.json().keys
  
  KV.put("jwks:cache", { keys, fetched_at: now() }, { expirationTtl: 7200 })
  return keys
```

**Caching rules:**
- Primary cache: Cloudflare KV with a TTL of 2 hours.
- Secondary cache: Worker in-memory `Map` with a TTL of 1 hour.
- On cache miss: fetch from AS, populate both layers.
- On signature verification failure with a cached key: force-refresh JWKS
  (the AS MAY have rotated keys) and retry once.

### 8.3 JWT Claims

**Expected JWT payload structure (WorkOS access token):**

```json
{
  "iss": "https://<project>.authkit.app",
  "sub": "user_01HBEQKA6K4QJAS93VPE39W1JT",
  "aud": "https://gws-mcp.example.com/mcp",
  "org_id": "org_01HRDMC6CM357W30QMHMQ96Q0S",
  "role": "member",
  "permissions": ["read:data", "write:data"],
  "sid": "session_01HQSXZGF8FHF7A9ZZFCW4387R",
  "jti": "01HQSXZXPPFPKMDD32RKTFY6PV",
  "iat": 1710000000,
  "exp": 1710003600,
  "scope": "openid profile email offline_access"
}
```

**Claims used by the RS:**

| Claim      | Use                                                                           |
|------------|-------------------------------------------------------------------------------|
| `sub`      | User ID. Maps to Google credentials in spec/03-multi-account.md.              |
| `org_id`   | Organization ID. Tenant boundary for credential isolation.                    |
| `iss`      | MUST match configured issuer. Prevents cross-project token reuse.             |
| `aud`      | If present, MUST match the RS `resource` identifier. MAY be absent.           |
| `exp`      | Expiration. Token MUST be rejected if `exp < now()`.                          |
| `iat`      | Issued-at. MAY be used for clock-skew checks.                                |
| `sid`      | Session ID. Used for session tracking and audit logging.                      |
| `scope`    | Granted scopes. Used for scope-based access control on MCP tools.             |
| `permissions` | WorkOS permissions. MAY be used for fine-grained tool access.              |

### 8.4 Validation Algorithm

```
function validate_token(authorization_header) -> AuthContext:
  // 1. Extract token
  if not authorization_header.starts_with("Bearer "):
    return Error(401, "invalid_token", "Missing Bearer prefix")
  
  token = authorization_header[7..]
  
  // 2. Decode header (without verification) to get kid
  header = decode_jwt_header(token)
  if header.alg != "RS256":
    return Error(401, "invalid_token", "Unsupported algorithm")
  
  // 3. Find signing key
  jwks = get_jwks()  // from cache or fetch
  key = jwks.find(k => k.kid == header.kid)
  if key is None:
    // Key not found — try refreshing JWKS once
    jwks = force_refresh_jwks()
    key = jwks.find(k => k.kid == header.kid)
    if key is None:
      return Error(401, "invalid_token", "Unknown signing key")
  
  // 4. Verify signature and standard claims
  claims = verify_jwt(token, key, {
    issuer: CONFIGURED_ISSUER,          // "https://<project>.authkit.app"
    clock_tolerance_seconds: 30,        // allow 30s clock skew
  })
  
  // 5. Verify expiration
  if claims.exp < now():
    return Error(401, "invalid_token", "Token expired")
  
  // 6. Verify audience (if present)
  if claims.aud is not None AND claims.aud != RESOURCE_IDENTIFIER:
    return Error(401, "invalid_token", "Invalid audience")
  
  // 7. Build auth context
  return AuthContext {
    user_id:   claims.sub,
    org_id:    claims.org_id,       // may be null
    session_id: claims.sid,         // may be null
    scopes:    parse_scopes(claims.scope),
    permissions: claims.permissions  // may be empty
  }
```

### 8.5 AuthContext

The `AuthContext` is the canonical authenticated identity object passed to all
downstream handlers. It is constructed once per request during token validation
and MUST NOT be modified afterwards.

```typescript
interface AuthContext {
  /** WorkOS user ID (from JWT `sub` claim). Always present. */
  user_id: string;
  
  /** WorkOS organization ID (from JWT `org_id` claim). Null for personal accounts. */
  org_id: string | null;
  
  /** WorkOS session ID (from JWT `sid` claim). Used for audit logging. */
  session_id: string | null;
  
  /** Granted MCP scopes. Parsed from space-delimited `scope` claim. */
  scopes: string[];
  
  /** WorkOS permissions. Used for fine-grained tool access. */
  permissions: string[];
}
```

---

## 9. Token Refresh Lifecycle

### 9.1 Access Token Refresh

When a WorkOS access token expires, the MCP Client uses its refresh token to
obtain a new access token. This is handled transparently by compliant MCP client
SDKs.

```
POST https://<project>.authkit.app/oauth/token
Content-Type: application/x-www-form-urlencoded

grant_type=refresh_token
&refresh_token=<refresh_token>
&scope=openid+profile+email+offline_access
```

Response:

```json
{
  "access_token": "eyJhbGciOiJSUzI1NiIs...",
  "token_type": "Bearer",
  "expires_in": 3600,
  "refresh_token": "rt_01NEW...",
  "scope": "openid profile email offline_access"
}
```

**Rules:**
- The MCP Client SHOULD refresh proactively (e.g., when `exp - now() < 300s`).
- If the AS returns a new `refresh_token`, the client MUST persist it and
  discard the old one.
- If refresh fails with `invalid_grant`, the client MUST re-initiate the full
  authorization flow.
- The `scope` parameter in the refresh request SHOULD include the originally
  granted scopes. Some providers (e.g., Azure AD v2) require this per
  RFC 6749 §6.

### 9.2 RS Behavior on Expired Tokens

The RS MUST NOT attempt to refresh WorkOS tokens. Token refresh is the MCP
Client's responsibility. When the RS receives an expired token:

1. Return 401 with `WWW-Authenticate: Bearer error="invalid_token"`.
2. The client refreshes and retries.

This is distinct from Google token refresh (spec/03-multi-account.md §5), which
the RS handles internally and transparently.

---

## 10. Scope Model

### 10.1 Two-Layer Scope Architecture

The GWS MCP Server operates with two independent scope layers:

```
┌─────────────────────────────────────────────┐
│  Layer 1: MCP Scopes (WorkOS)               │
│  Who:  MCP Client ↔ RS                      │
│  Controls: What the client can do on the    │
│            MCP server.                       │
│  Examples: openid, profile, email,          │
│            offline_access                    │
│  Issued by: WorkOS AuthKit                  │
│  Visible to: MCP Client                     │
├─────────────────────────────────────────────┤
│  Layer 2: Google Scopes (Internal)          │
│  Who:  RS ↔ Google APIs                     │
│  Controls: What Workspace APIs the RS can   │
│            call on behalf of the user.       │
│  Examples:                                   │
│    https://www.googleapis.com/auth/drive    │
│    https://www.googleapis.com/auth/gmail... │
│  Issued by: Google OAuth                    │
│  Visible to: RS only (never MCP Client)     │
└─────────────────────────────────────────────┘
```

**Key invariant:** The MCP Client NEVER sees or requests Google scopes. It does
not know which Google APIs the RS can access. The RS manages Google scopes
internally through the account-linking flow (spec/03-multi-account.md §2).

### 10.2 MCP Scope Definitions

| Scope            | Required | Grants                                                  |
|------------------|----------|---------------------------------------------------------|
| `openid`         | MUST     | User identification via JWT `sub` claim.                |
| `profile`        | SHOULD   | User display name and avatar URL.                       |
| `email`          | SHOULD   | User email address.                                     |
| `offline_access` | SHOULD   | Refresh token issuance for long-lived sessions.         |

Future MCP scopes MAY be added as the system evolves (e.g., `admin` for
administrative tools, `automation` for Dynamic Worker execution). New scopes
MUST be documented in this specification before enforcement.

### 10.3 Google Scope Management

Google scopes are managed through the account-linking flow. When a user links a
Google account (spec/03-multi-account.md §2), they consent to a set of Google
scopes. These scopes are stored alongside the Google credentials.

**Default Google scopes** (requested during initial account linking):

```
openid
https://www.googleapis.com/auth/userinfo.email
https://www.googleapis.com/auth/userinfo.profile
https://www.googleapis.com/auth/drive
https://www.googleapis.com/auth/spreadsheets
https://www.googleapis.com/auth/gmail.modify
https://www.googleapis.com/auth/calendar
https://www.googleapis.com/auth/documents
https://www.googleapis.com/auth/presentations
https://www.googleapis.com/auth/tasks
```

### 10.4 Scope Upgrade Flow

If an MCP tool requires a Google scope that the user's linked account does not
have, the RS initiates a scope upgrade:

```
MCP Client                   GWS MCP Server (RS)          Google OAuth
    │                              │                            │
    │  1. Call tool (e.g.,         │                            │
    │     admin.directory.list)    │                            │
    │ ────────────────────────────▶│                            │
    │                              │                            │
    │  2. RS checks stored scopes  │                            │
    │     Missing: admin.directory │                            │
    │                              │                            │
    │  3. Error response           │                            │
    │     { error: "scope_required", │                          │
    │       scope: "admin.directory", │                         │
    │       action: "call google/   │                           │
    │         upgrade-scopes" }     │                           │
    │ ◀────────────────────────────│                            │
    │                              │                            │
    │  4. Call google/upgrade-scopes │                          │
    │     { scopes: ["admin..."],   │                           │
    │       account: "a@b.com" }    │                           │
    │ ────────────────────────────▶│                            │
    │                              │                            │
    │  5. RS initiates incremental  │                           │
    │     Google OAuth with         │                           │
    │     include_granted_scopes=true │                         │
    │                              │ ──────────────────────────▶│
    │                              │                            │
    │  6. Auth URL returned         │                           │
    │ ◀────────────────────────────│                            │
    │                              │                            │
    │  7. User consents to new      │                           │
    │     scope in browser          │                           │
    │                              │ ◀──────────────────────────│
    │                              │                            │
    │  8. RS stores updated creds   │                           │
    │                              │                            │
    │  9. Confirmation              │                           │
    │ ◀────────────────────────────│                            │
    │                              │                            │
    │ 10. Retry original tool call  │                           │
    │ ────────────────────────────▶│                            │
```

**Rules for scope upgrade:**
- The RS MUST use `include_granted_scopes=true` in the Google OAuth request to
  preserve existing scopes.
- The RS MUST update stored credentials after successful scope upgrade.
- The RS MUST NOT silently request scopes the user did not approve.
- The scope upgrade tool (`google/upgrade-scopes`) is specified in
  spec/03-multi-account.md §6.

---

## 11. Implementation Notes

### 11.1 TypeScript SDK Integration

The RS uses `@modelcontextprotocol/server` with `@modelcontextprotocol/hono`
middleware on Cloudflare Workers. The Hono middleware handles Streamable HTTP
transport. Auth validation is implemented as Hono middleware that runs before
MCP message processing:

```typescript
// Pseudocode — Hono middleware
app.use('/mcp/*', async (c, next) => {
  const authHeader = c.req.header('Authorization');
  if (!authHeader) {
    c.header('WWW-Authenticate', buildWwwAuthenticate('invalid_token', '...'));
    return c.json({ error: 'invalid_token' }, 401);
  }
  
  const authContext = await validateToken(authHeader, c.env);
  c.set('auth', authContext);
  await next();
});
```

### 11.2 Cloudflare Workers Crypto

JWT verification uses the Web Crypto API available in Workers:

```typescript
// Import RSA public key from JWKS
const key = await crypto.subtle.importKey(
  'jwk',
  jwkKey,
  { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
  false,
  ['verify']
);

// Verify JWT signature
const isValid = await crypto.subtle.verify(
  'RSASSA-PKCS1-v1_5',
  key,
  signature,
  signingInput
);
```

No external JWT libraries are strictly required — `jose` is recommended for
ergonomics but the Web Crypto API provides all necessary primitives.

### 11.3 CORS Headers

The RS MUST include CORS headers for cross-origin OAuth flows when the MCP
Client is browser-based:

```
Access-Control-Allow-Origin: *
Access-Control-Allow-Methods: GET, POST, OPTIONS
Access-Control-Allow-Headers: Authorization, Content-Type
Access-Control-Expose-Headers: WWW-Authenticate
```

The `/.well-known/oauth-protected-resource` endpoint MUST be accessible
cross-origin without credentials.

---

## 12. Error Responses

### 12.1 Authentication Errors

| HTTP Status | `error` Code          | Condition                                      |
|-------------|-----------------------|------------------------------------------------|
| 401         | `invalid_token`       | Missing, malformed, expired, or invalid JWT    |
| 403         | `insufficient_scope`  | Token valid but missing required MCP scope     |
| 403         | `access_denied`       | Token valid but user is not authorized          |

### 12.2 Error Response Format

All auth errors MUST include both a `WWW-Authenticate` header and a JSON body:

```json
{
  "error": "<error_code>",
  "error_description": "<human-readable message>"
}
```

---

## 13. Conformance Checklist

### 13.1 Core Conformance (MUST)

- [ ] Serve PRM at `/.well-known/oauth-protected-resource/mcp` with correct `resource` and `authorization_servers`
- [ ] Return `401 + WWW-Authenticate` with `resource_metadata` URL for unauthenticated requests
- [ ] Return `403 + WWW-Authenticate` with `scope` for insufficient scope errors
- [ ] Validate JWTs using JWKS from the configured AS
- [ ] Cache JWKS keys (KV + in-memory) with automatic refresh on unknown `kid`
- [ ] Verify `iss` claim matches configured issuer
- [ ] Verify `exp` claim with ≤30s clock tolerance
- [ ] Verify `aud` claim when present
- [ ] Extract `sub` as User ID for all downstream operations
- [ ] Construct `AuthContext` with `user_id`, `org_id`, `scopes`
- [ ] Accept both CIMD and DCR clients (token validation is the same)
- [ ] CORS headers on PRM and MCP endpoints

### 13.2 Recommended (SHOULD)

- [ ] Cache JWKS in both KV (2h TTL) and in-memory (1h TTL)
- [ ] Log authentication failures with JWT `jti` and client IP for audit
- [ ] Include `resource_name` and `resource_documentation` in PRM
- [ ] Validate `scope` claim against required scopes per MCP tool
- [ ] Proactive JWKS refresh when cached key age > 1h

### 13.3 Optional (MAY)

- [ ] Verify `aud` claim strictly (reject tokens without `aud`)
- [ ] Use WorkOS `permissions` claim for fine-grained tool-level access control
- [ ] Implement scope-upgrade hints in tool error responses
- [ ] Rate-limit failed authentication attempts per source IP

---

## 14. Open Questions

1. **Machine-to-machine (M2M) auth:** Should the RS support OAuth 2.0 Client
   Credentials flow for automated agents? WorkOS supports this. If added, it
   would bypass the account-linking flow and require pre-configured Google
   service accounts per M2M client.

2. **Organization-level default scopes:** Should organization admins be able to
   configure mandatory Google scopes that are always requested during account
   linking?

3. **Token audience enforcement:** Should `aud` validation be strict (reject
   tokens without it) or lenient (accept if absent)? Strict is safer but may
   break some clients during early deployment.

4. **Session revocation:** Should the RS support checking WorkOS session
   revocation status? This would require periodic introspection calls, adding
   latency but improving security.

---

## 15. References

| Reference                                     | URL                                                                              |
|-----------------------------------------------|----------------------------------------------------------------------------------|
| MCP Authorization Spec (2025-11-25)           | https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization/    |
| RFC 9728: Protected Resource Metadata         | https://datatracker.ietf.org/doc/html/rfc9728                                    |
| RFC 8414: AS Metadata                         | https://datatracker.ietf.org/doc/html/rfc8414                                    |
| RFC 8707: Resource Indicators                 | https://datatracker.ietf.org/doc/html/rfc8707                                    |
| RFC 7636: PKCE                                | https://datatracker.ietf.org/doc/html/rfc7636                                    |
| RFC 7591: Dynamic Client Registration         | https://datatracker.ietf.org/doc/html/rfc7591                                    |
| CIMD IETF Draft                               | https://datatracker.ietf.org/doc/html/draft-ietf-oauth-client-id-metadata-document |
| WorkOS AuthKit MCP Authorization              | https://workos.com/docs/authkit/mcp/authorization                                |
| WorkOS Connect AS Metadata API                | https://workos.com/docs/reference/workos-connect/metadata/oauth-authorization-server |
| Rust MCP SDK OAuth Support                    | .vendor/rust-sdk/docs/OAUTH_SUPPORT.md                                           |
| TS MCP SDK Auth Types                         | .vendor/typescript-sdk/packages/core/src/shared/auth.ts                          |
