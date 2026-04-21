# Spec 03 — Multi-Account Credential Management

| Field    | Value                                                          |
|----------|----------------------------------------------------------------|
| Status   | Draft                                                          |
| Authors  | GWS MCP Team                                                   |
| Created  | 2026-04-16                                                     |
| Depends  | spec/00-overview.md, spec/01-architecture.md, spec/02-auth.md  |
| See also | spec/07-infrastructure.md, spec/08-security.md                 |

---

## 1. Purpose

This document specifies how the GWS MCP Server manages multiple Google Workspace
accounts per user. A single authenticated MCP user (identified via WorkOS JWT,
see spec/02-auth.md §8) can link zero or more Google accounts, switch between
them, and have the server transparently handle Google OAuth token refresh and
rotation.

The design supports:
- **N Google accounts per user** with independent scopes and credentials.
- **Per-tenant cryptographic isolation** of stored credentials.
- **Automatic token refresh** with rotation detection.
- **Explicit or implicit account selection** on every API call.
- **MCP tools** for account lifecycle management.

---

## 2. Goals and Non-Goals

### 2.1 Goals

1. Allow each MCP user to link multiple Google Workspace accounts.
2. Encrypt all Google credentials at rest with per-user derived keys.
3. Handle Google token refresh and rotation transparently.
4. Provide MCP tools for connecting, listing, switching, and disconnecting accounts.
5. Resolve which account to use deterministically for every API call.
6. Revoke Google tokens on disconnect.
7. Support incremental Google scope upgrades without relinking.

### 2.2 Non-Goals

- This spec does NOT cover MCP-level authentication (see spec/02-auth.md).
- This spec does NOT define Google API request execution (see spec/05-execution.md).
- This spec does NOT cover organization-wide admin management of user accounts (future extension).
- This spec does NOT support Google service accounts per user (initial version is user OAuth only).

### 2.3 Deployment auth modes (`auth_mode`)

The server supports two deployment-level auth modes. End users never observe
this setting; it controls **who owns the Google OAuth client** that backs
account linking.

| Mode (value)              | Google OAuth client owner                 | GCP setup required by user? | Role                                                        |
|---------------------------|-------------------------------------------|------------------------------|-------------------------------------------------------------|
| `shared_client` (default) | Hosted `gws-mcp` deployment (operator)    | **No**                       | Default production mode. Satisfies G-10 (zero-gcloud).      |
| `byo_client`              | Tenant (self-hosted / enterprise)         | Yes (one-time, by operator)  | Enterprise opt-in for tenants that must own their OAuth app. |

**Requirements:**

- The server MUST boot with `auth_mode=shared_client` unless the operator
  explicitly configures `byo_client` as a global or per-tenant override.
- In `shared_client` mode the `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`
  secrets (see `07-infrastructure.md §Secrets`) are deployment-owned; end
  users MUST NOT be asked to provide them.
- In `byo_client` mode the tenant's client ID/secret are provisioned by the
  operator through the admin console. End users are still never exposed to
  GCP Console steps.
- Service-account / domain-wide-delegation (`service_account_dwd`) is
  out of scope for v1 and is tracked as a future enterprise mode in
  `00-overview.md` NG-2.

This contract pairs with `quota_mode` (see `05-execution.md §7.6`).

---

## 3. Domain Model

### 3.1 Entities

```
┌──────────┐       1       ┌──────────────┐
│   User    │──────────────▶│  Account     │
│           │    has-many   │  Index       │
│ user_id   │               │              │
│ org_id    │               │ default_email│
└──────────┘               │ accounts[]   │
                            └──────┬───────┘
                                   │ 1..*
                                   ▼
                            ┌──────────────┐
                            │  Account     │
                            │              │
                            │ email        │
                            │ scopes       │
                            │ status       │
                            │ linked_at    │
                            └──────┬───────┘
                                   │ 1
                                   ▼
                            ┌──────────────┐
                            │  Credential  │
                            │  (encrypted) │
                            │              │
                            │ client_id    │
                            │ client_secret│
                            │ refresh_token│
                            │ version      │
                            └──────────────┘
```

### 3.2 Entity Definitions

**User** — An authenticated MCP user, identified by the `sub` claim from a
validated WorkOS JWT (spec/02-auth.md §8.3). The user_id is the canonical
key for all credential lookups. A User belongs to zero or one Organization
(via `org_id`).

**Account Index** — A per-user metadata record listing all linked Google
accounts and the default selection. Contains no secrets. Stored unencrypted
for fast reads.

**Account** — A single linked Google Workspace identity (e.g., `alice@acme.com`).
Tracks which Google scopes were granted, when the account was linked, and its
current health status.

**Credential** — The sensitive OAuth material for an Account: the Google OAuth
client credentials and the user's refresh token. Always encrypted at rest using
per-user derived keys (Section 7).

### 3.3 Account Status

An Account has one of the following statuses:

| Status          | Description                                                    | Transitions to          |
|-----------------|----------------------------------------------------------------|-------------------------|
| `active`        | Refresh token is valid. API calls succeed.                     | `needs_reauth`, `revoked` |
| `needs_reauth`  | Refresh token was rejected by Google (`invalid_grant`).        | `active` (re-consent), `revoked` |
| `revoked`       | User explicitly disconnected or admin revoked. Credentials deleted. | (terminal)           |

State transitions are one-way except `needs_reauth → active` (via re-consent):

```
[active] ──invalid_grant──▶ [needs_reauth] ──re-consent──▶ [active]
    │                              │
    │──disconnect──▶ [revoked]     │──disconnect──▶ [revoked]
```

### 3.4 Stable Identifiers

| Entity    | Identifier Format                           | Example                                   |
|-----------|---------------------------------------------|-------------------------------------------|
| User      | WorkOS user ID (opaque string)              | `user_01HBEQKA6K4QJAS93VPE39W1JT`        |
| Org       | WorkOS org ID (opaque string)               | `org_01HRDMC6CM357W30QMHMQ96Q0S`         |
| Account   | Google email (unique per User)              | `alice@acme.com`                          |
| Credential | Composite: `(user_id, email)`              | `(user_01HBE..., alice@acme.com)`         |

The Account email is unique within a User's scope. Two different Users MAY link
the same Google email — their credentials are independently stored and encrypted.

---

## 4. Storage Schema

### 4.1 KV Namespace: `gws-credentials`

All credential and account data lives in a single KV namespace. Keys use
structured prefixes for isolation and efficient lookup.

**Key patterns:**

| Key Pattern                           | Value Type       | Encrypted | TTL      |
|---------------------------------------|------------------|-----------|----------|
| `accounts:{user_id}`                  | Account Index    | No        | None     |
| `cred:{user_id}:{email}`             | Credential       | Yes       | None     |
| `oauth-state:{state}`                | OAuth State      | No        | 300s     |
| `token-refresh-lock:{user_id}:{email}` | Lock Marker    | No        | 30s      |

### 4.2 Account Index Value

```json
{
  "version": 1,
  "default_email": "alice@acme.com",
  "accounts": [
    {
      "email": "alice@acme.com",
      "scopes": [
        "https://www.googleapis.com/auth/drive",
        "https://www.googleapis.com/auth/gmail.modify"
      ],
      "status": "active",
      "linked_at": "2026-04-16T10:30:00Z",
      "display_name": "Alice Smith"
    },
    {
      "email": "admin@othercorp.com",
      "scopes": [
        "https://www.googleapis.com/auth/admin.directory.user"
      ],
      "status": "needs_reauth",
      "linked_at": "2026-04-15T08:00:00Z",
      "display_name": "Admin OtherCorp"
    }
  ]
}
```

**Field definitions:**

| Field           | Type     | Required | Description                                    |
|-----------------|----------|----------|------------------------------------------------|
| `version`       | number   | MUST     | Schema version. Currently `1`.                 |
| `default_email` | string   | MUST     | Email of the default account. Null if none set. |
| `accounts`      | array    | MUST     | List of linked accounts.                       |
| `accounts[].email` | string | MUST   | Google email address. Primary key within user. |
| `accounts[].scopes` | string[] | MUST | Google OAuth scopes granted.                  |
| `accounts[].status` | string | MUST   | One of: `active`, `needs_reauth`.              |
| `accounts[].linked_at` | string | MUST | ISO 8601 timestamp of initial linking.       |
| `accounts[].display_name` | string | SHOULD | Google profile display name.              |

**Note:** The Account Index contains no secrets. It enables fast listing and
account resolution without decrypting credentials.

### 4.3 Credential Value (Encrypted)

The plaintext JSON before encryption:

```json
{
  "version": 1,
  "client_id": "123456789-abc.apps.googleusercontent.com",
  "client_secret": "GOCSPX-xxxxxxxx",
  "refresh_token": "1//0abc-xxxxxxxx",
  "access_token": "ya29.a0AfH6SM...",
  "access_token_expires_at": "2026-04-16T11:30:00Z",
  "scopes": [
    "https://www.googleapis.com/auth/drive",
    "https://www.googleapis.com/auth/gmail.modify"
  ],
  "email": "alice@acme.com",
  "linked_at": "2026-04-16T10:30:00Z"
}
```

The stored KV value is the ciphertext: `iv (12 bytes) || ciphertext || tag (16 bytes)`,
base64-encoded.

**Field definitions:**

| Field                     | Type     | Description                                           |
|---------------------------|----------|-------------------------------------------------------|
| `version`                 | number   | Schema version. For future migrations.                |
| `client_id`               | string   | Google OAuth client ID (shared per deployment).       |
| `client_secret`           | string   | Google OAuth client secret (shared per deployment).   |
| `refresh_token`           | string   | User's Google refresh token. Long-lived.              |
| `access_token`            | string   | Cached Google access token. Short-lived (~1h).        |
| `access_token_expires_at` | string   | ISO 8601 expiry of the cached access token.           |
| `scopes`                  | string[] | Google OAuth scopes.                                  |
| `email`                   | string   | Google email (redundant with key, for integrity).     |
| `linked_at`               | string   | ISO 8601 timestamp.                                   |

### 4.4 OAuth State Value

Stored during the Google OAuth consent flow to prevent CSRF:

```json
{
  "user_id": "user_01HBEQKA6K4QJAS93VPE39W1JT",
  "requested_scopes": ["drive", "gmail.modify"],
  "redirect_uri": "https://gws-mcp.example.com/oauth/google/callback",
  "nonce": "a1b2c3d4e5f6...",
  "created_at": "2026-04-16T10:29:00Z"
}
```

Stored with a 300-second (5 minute) TTL. Consumed exactly once during callback
handling.

---

## 5. Account Linking Flow

### 5.1 Sequence Diagram

```
MCP Client                  GWS MCP Server (RS)           Google OAuth
    │                             │                            │
    │ 1. google/connect-account   │                            │
    │    { scopes: ["drive",      │                            │
    │      "gmail.modify"] }      │                            │
    │ ───────────────────────────▶│                            │
    │                             │                            │
    │                             │ 2. Validate auth context   │
    │                             │    (spec/02-auth.md §8.4)  │
    │                             │                            │
    │                             │ 3. Generate state token    │
    │                             │    state = base64url(      │
    │                             │      random_bytes(32))     │
    │                             │                            │
    │                             │ 4. Store in KV:            │
    │                             │    oauth-state:{state} →   │
    │                             │    { user_id, scopes,      │
    │                             │      nonce }  (TTL: 300s)  │
    │                             │                            │
    │                             │ 5. Build Google OAuth URL: │
    │                             │    accounts.google.com/    │
    │                             │      o/oauth2/v2/auth?     │
    │                             │      client_id=...&        │
    │                             │      redirect_uri=...&     │
    │                             │      scope=...&            │
    │                             │      state={state}&        │
    │                             │      access_type=offline&  │
    │                             │      prompt=consent&       │
    │                             │      response_type=code    │
    │                             │                            │
    │ 6. Return auth_url          │                            │
    │ ◀───────────────────────────│                            │
    │                             │                            │
    │ 7. User opens URL           │                            │
    │    in browser               │                            │
    │ ──────────────────────────────────────────────────────▶ │
    │                             │                            │
    │                             │     8. User signs in       │
    │                             │     9. User consents       │
    │                             │                            │
    │                             │ 10. 302 redirect:          │
    │                             │     /oauth/google/callback │
    │                             │     ?code=AUTH_CODE        │
    │                             │     &state={state}         │
    │                             │ ◀────────────────────────  │
    │                             │                            │
    │                             │ 11. Validate state:        │
    │                             │     KV.get(oauth-state:    │
    │                             │       {state})             │
    │                             │     Match user_id          │
    │                             │     KV.delete(state key)   │
    │                             │                            │
    │                             │ 12. Exchange code:         │
    │                             │     POST oauth2.googleapis │
    │                             │       .com/token           │
    │                             │     { code, redirect_uri,  │
    │                             │       client_id,           │
    │                             │       client_secret,       │
    │                             │       grant_type=          │
    │                             │       authorization_code } │
    │                             │ ────────────────────────▶ │
    │                             │                            │
    │                             │ 13. Token response:        │
    │                             │     { access_token,        │
    │                             │       refresh_token,       │
    │                             │       expires_in }         │
    │                             │ ◀────────────────────────  │
    │                             │                            │
    │                             │ 14. Fetch user info:       │
    │                             │     GET oauth2.googleapis  │
    │                             │       .com/v2/userinfo     │
    │                             │     → { email, name }      │
    │                             │ ────────────────────────▶ │
    │                             │ ◀────────────────────────  │
    │                             │                            │
    │                             │ 15. Encrypt & store cred   │
    │                             │     KV.put(cred:{user_id}: │
    │                             │       {email}, encrypted)  │
    │                             │                            │
    │                             │ 16. Update account index   │
    │                             │     KV.put(accounts:       │
    │                             │       {user_id}, updated)  │
    │                             │                            │
    │ 17. Connection confirmed    │                            │
    │     { email, scopes,        │                            │
    │       display_name }        │                            │
    │ ◀───────────────────────────│                            │
```

### 5.2 Google OAuth URL Construction

```
function build_google_auth_url(scopes, state, redirect_uri):
  base = "https://accounts.google.com/o/oauth2/v2/auth"
  params = {
    client_id:     GOOGLE_CLIENT_ID,        // Worker secret
    redirect_uri:  redirect_uri,            // e.g. https://gws-mcp.example.com/oauth/google/callback
    response_type: "code",
    scope:         "openid email profile " + scopes.join(" "),
    access_type:   "offline",               // MUST: ensures refresh_token
    prompt:        "consent",               // MUST: always shows consent screen
    state:         state,                   // CSRF token
    include_granted_scopes: "true"          // Incremental auth
  }
  return base + "?" + url_encode(params)
```

**Rules:**
- `access_type` MUST be `"offline"` to obtain a refresh token.
- `prompt` MUST be `"consent"` to ensure Google always returns a refresh token
  (Google only issues refresh tokens on explicit consent).
- `include_granted_scopes` MUST be `"true"` to support incremental authorization
  (spec/02-auth.md §10.4).
- `openid`, `email`, and `profile` scopes MUST always be included for user
  identification.

### 5.3 Re-Linking an Existing Account

If a user links an account with an email that already exists:
1. The new credentials MUST overwrite the old ones.
2. The previous refresh token becomes invalid (Google revokes it on new consent).
3. The account index MUST update scopes and status to reflect the new consent.
4. The account's `linked_at` timestamp MUST be updated.
5. Status MUST reset to `active`.

---

## 6. MCP Tools Specification

### 6.1 `google/connect-account`

Initiates the Google OAuth consent flow to link a new Google account.

**Input Schema:**

```json
{
  "type": "object",
  "properties": {
    "scopes": {
      "type": "array",
      "items": { "type": "string" },
      "description": "Google API scope shortnames (e.g. 'drive', 'gmail.modify'). Defaults to standard set if omitted.",
      "default": ["drive", "spreadsheets", "gmail.modify", "calendar", "documents", "presentations", "tasks"]
    },
    "label": {
      "type": "string",
      "description": "Optional human-friendly label for this account."
    }
  },
  "additionalProperties": false
}
```

**Output:**

```json
{
  "auth_url": "https://accounts.google.com/o/oauth2/v2/auth?client_id=...&...",
  "expires_in": 300,
  "instructions": "Open this URL in your browser to sign in with your Google account. The link expires in 5 minutes."
}
```

**Behavior:**
1. Extract `user_id` from `AuthContext` (spec/02-auth.md §8.5).
2. Expand scope shortnames to full URLs (e.g., `"drive"` →
   `"https://www.googleapis.com/auth/drive"`).
3. Generate CSRF state token, store in KV with 300s TTL.
4. Return the Google OAuth URL.

**Errors:**
- `auth_required`: No valid MCP token in the request.
- `invalid_scopes`: Unrecognized scope shortname.

### 6.2 `google/list-accounts`

Lists all Google accounts linked to the current user.

**Input Schema:**

```json
{
  "type": "object",
  "properties": {},
  "additionalProperties": false
}
```

**Output:**

```json
{
  "accounts": [
    {
      "email": "alice@acme.com",
      "display_name": "Alice Smith",
      "scopes": ["drive", "gmail.modify", "calendar"],
      "status": "active",
      "is_default": true,
      "linked_at": "2026-04-16T10:30:00Z"
    },
    {
      "email": "admin@othercorp.com",
      "display_name": "Admin OtherCorp",
      "scopes": ["admin.directory.user"],
      "status": "needs_reauth",
      "is_default": false,
      "linked_at": "2026-04-15T08:00:00Z"
    }
  ],
  "default_email": "alice@acme.com"
}
```

**Behavior:**
1. Read `accounts:{user_id}` from KV.
2. If key does not exist, return `{ "accounts": [], "default_email": null }`.
3. Scopes in the output use shortnames (stripped of the
   `https://www.googleapis.com/auth/` prefix).

### 6.3 `google/set-default-account`

Sets the default Google account for subsequent API calls.

**Input Schema:**

```json
{
  "type": "object",
  "properties": {
    "email": {
      "type": "string",
      "format": "email",
      "description": "Email of the linked Google account to set as default."
    }
  },
  "required": ["email"],
  "additionalProperties": false
}
```

**Output:**

```json
{
  "success": true,
  "default_email": "admin@othercorp.com"
}
```

**Behavior:**
1. Read `accounts:{user_id}`.
2. Verify `email` exists in the account list.
3. Update `default_email` to the given email.
4. Write updated index back to KV.

**Errors:**
- `account_not_found`: The specified email is not linked.

### 6.4 `google/disconnect-account`

Unlinks a Google account and revokes its tokens at Google.

**Input Schema:**

```json
{
  "type": "object",
  "properties": {
    "email": {
      "type": "string",
      "format": "email",
      "description": "Email of the Google account to disconnect."
    }
  },
  "required": ["email"],
  "additionalProperties": false
}
```

**Output:**

```json
{
  "success": true,
  "email": "admin@othercorp.com",
  "revoked": true
}
```

**Behavior:**

```
function disconnect_account(auth_context, email):
  user_id = auth_context.user_id
  
  // 1. Load and decrypt credential
  cred = decrypt_credential(user_id, email)
  if cred is None:
    return Error("account_not_found")
  
  // 2. Revoke at Google (best-effort)
  revoked = false
  try:
    POST https://oauth2.googleapis.com/revoke
      ?token={cred.refresh_token}
    revoked = true
  catch error:
    log.warn("Google revocation failed", { email, error })
    // Continue anyway — credential will still be deleted locally
  
  // 3. Delete encrypted credential from KV
  KV.delete("cred:{user_id}:{email}")
  
  // 4. Update account index
  index = KV.get("accounts:{user_id}")
  index.accounts = index.accounts.filter(a => a.email != email)
  if index.default_email == email:
    if index.accounts.length > 0:
      index.default_email = index.accounts[0].email
    else:
      index.default_email = null
  KV.put("accounts:{user_id}", index)
  
  // 5. Log audit event
  audit_log("account_disconnected", { user_id, email, revoked })
  
  return { success: true, email, revoked }
```

**Errors:**
- `account_not_found`: The specified email is not linked.

### 6.5 `google/account-status`

Returns detailed status for a specific account, including token health.

**Input Schema:**

```json
{
  "type": "object",
  "properties": {
    "email": {
      "type": "string",
      "format": "email",
      "description": "Email to check. Defaults to the default account."
    }
  },
  "additionalProperties": false
}
```

**Output:**

```json
{
  "email": "alice@acme.com",
  "display_name": "Alice Smith",
  "status": "active",
  "scopes": ["drive", "gmail.modify", "calendar"],
  "is_default": true,
  "linked_at": "2026-04-16T10:30:00Z",
  "token_valid": true,
  "token_expires_in": 2340
}
```

**Behavior:**
1. Resolve account using the resolution algorithm (Section 8).
2. Load encrypted credential.
3. Check `access_token_expires_at` to determine `token_valid` and `token_expires_in`.
4. Do NOT attempt a token refresh — this is a read-only status check.

### 6.6 `google/upgrade-scopes`

Requests additional Google OAuth scopes for an existing account.

**Input Schema:**

```json
{
  "type": "object",
  "properties": {
    "email": {
      "type": "string",
      "format": "email",
      "description": "Email of the account to upgrade. Defaults to default account."
    },
    "scopes": {
      "type": "array",
      "items": { "type": "string" },
      "description": "Additional scope shortnames to request (e.g. 'admin.directory.user')."
    }
  },
  "required": ["scopes"],
  "additionalProperties": false
}
```

**Output:**

```json
{
  "auth_url": "https://accounts.google.com/o/oauth2/v2/auth?...",
  "expires_in": 300,
  "new_scopes": ["admin.directory.user"],
  "existing_scopes": ["drive", "gmail.modify"],
  "instructions": "Open this URL to grant additional permissions. Existing access will be preserved."
}
```

**Behavior:**
1. Resolve account (Section 8).
2. Load existing scopes from the account index.
3. Compute the union of existing + new scopes.
4. Build Google OAuth URL with `include_granted_scopes=true`.
5. On callback, update stored credentials and account index with the expanded scopes.

See also: spec/02-auth.md §10.4 for the scope upgrade flow from the MCP
Client's perspective.

---

## 7. Credential Encryption

### 7.1 Encryption Architecture

All Google credentials are encrypted at rest using AES-256-GCM with per-user
derived keys. The master key is stored as a Cloudflare Worker secret.

```
┌─────────────────────────────────────────────────┐
│  Master Key (Worker Secret, 256-bit)             │
│  Set via: wrangler secret put MASTER_KEY         │
└───────────────────────┬─────────────────────────┘
                        │
                  HKDF-SHA256
                        │
        ┌───────────────┼───────────────┐
        ▼               ▼               ▼
  ┌───────────┐   ┌───────────┐   ┌───────────┐
  │ User Key 1│   │ User Key 2│   │ User Key N│
  │ (derived) │   │ (derived) │   │ (derived) │
  └─────┬─────┘   └─────┬─────┘   └─────┬─────┘
        │               │               │
   AES-256-GCM     AES-256-GCM     AES-256-GCM
        │               │               │
        ▼               ▼               ▼
  ┌───────────┐   ┌───────────┐   ┌───────────┐
  │ Encrypted │   │ Encrypted │   │ Encrypted │
  │ Cred 1    │   │ Cred 2    │   │ Cred N    │
  └───────────┘   └───────────┘   └───────────┘
```

### 7.2 Key Derivation (HKDF)

Per-user encryption keys are derived using HKDF-SHA256 (RFC 5869):

```
function derive_user_key(master_key, user_id):
  salt  = utf8_encode("gws-mcp-credentials")
  info  = utf8_encode("user:" + user_id)
  ikm   = master_key                         // 32 bytes
  
  // HKDF-SHA256: extract + expand
  prk   = HMAC-SHA256(salt, ikm)             // extract
  okm   = HKDF-Expand(prk, info, 32)         // expand to 32 bytes
  
  return okm                                  // 256-bit AES key
```

**Implementation using Web Crypto API:**

```typescript
async function deriveUserKey(masterKey: ArrayBuffer, userId: string): Promise<CryptoKey> {
  const baseKey = await crypto.subtle.importKey(
    'raw', masterKey, 'HKDF', false, ['deriveKey']
  );
  
  return crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: new TextEncoder().encode('gws-mcp-credentials'),
      info: new TextEncoder().encode(`user:${userId}`),
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}
```

### 7.3 Encrypt / Decrypt

```
function encrypt(user_id, plaintext_json):
  key = derive_user_key(MASTER_KEY, user_id)
  iv  = crypto.getRandomValues(new Uint8Array(12))   // 96-bit nonce
  plaintext = utf8_encode(JSON.stringify(plaintext_json))
  
  ciphertext = AES-256-GCM.encrypt(key, iv, plaintext)
  // ciphertext includes 16-byte auth tag appended by WebCrypto
  
  // Stored value: iv || ciphertext_with_tag
  stored = base64_encode(iv || ciphertext)
  return stored

function decrypt(user_id, stored_base64):
  key  = derive_user_key(MASTER_KEY, user_id)
  raw  = base64_decode(stored_base64)
  iv   = raw[0..12]
  ciphertext = raw[12..]
  
  plaintext = AES-256-GCM.decrypt(key, iv, ciphertext)
  return JSON.parse(utf8_decode(plaintext))
```

### 7.4 Security Properties

| Property                  | Guarantee                                                    |
|---------------------------|--------------------------------------------------------------|
| Confidentiality           | AES-256-GCM encryption. Requires key to read.                |
| Integrity                 | GCM authentication tag detects tampering.                    |
| Per-user isolation        | HKDF derivation ensures each user has a unique key.          |
| Master key compromise     | Compromises all users. Rotate key + re-encrypt. See §7.5.   |
| Cross-user attack         | Reading another user's KV entry is useless without their derived key. |
| Nonce uniqueness          | 96-bit random IV. Collision probability negligible at scale.  |

### 7.5 Master Key Rotation

When the master key must be rotated:

```
function rotate_master_key(old_master, new_master):
  // Enumerate all credential keys (admin operation)
  for each user_id in list_all_users():
    index = KV.get("accounts:{user_id}")
    for each account in index.accounts:
      // Decrypt with old key
      old_key = derive_user_key(old_master, user_id)
      plaintext = decrypt_with_key(old_key, KV.get("cred:{user_id}:{account.email}"))
      
      // Re-encrypt with new key
      new_key = derive_user_key(new_master, user_id)
      KV.put("cred:{user_id}:{account.email}", encrypt_with_key(new_key, plaintext))
  
  // Update worker secret
  wrangler secret put MASTER_KEY <new_master>
```

This operation SHOULD be implemented as a Cloudflare Queue consumer or Cron
Trigger to avoid Worker CPU limits. During rotation, the RS SHOULD accept
tokens decryptable with either key (dual-read window).

---

## 8. Account Resolution

### 8.1 Resolution Algorithm

When an API tool call needs a Google account, the RS resolves which account to
use through a deterministic priority chain:

```
function resolve_account(auth_context, explicit_email) -> Account:
  user_id = auth_context.user_id
  index = KV.get("accounts:{user_id}")
  
  if index is None OR index.accounts.length == 0:
    return Error("no_accounts", {
      message: "No Google accounts linked. Use google/connect-account to link one.",
      tool_hint: "google/connect-account"
    })
  
  // Priority 1: Explicit account parameter
  if explicit_email is not None:
    account = index.accounts.find(a => a.email == explicit_email)
    if account is None:
      return Error("account_not_found", {
        message: "Account '{explicit_email}' is not linked.",
        available: index.accounts.map(a => a.email)
      })
    if account.status == "needs_reauth":
      return Error("needs_reauth", {
        message: "Account '{explicit_email}' needs re-authentication.",
        tool_hint: "google/connect-account"
      })
    return account
  
  // Priority 2: User-configured default
  if index.default_email is not None:
    account = index.accounts.find(a => a.email == index.default_email)
    if account is not None AND account.status == "active":
      return account
    // Default is stale or needs_reauth — fall through
  
  // Priority 3: Single account (no ambiguity)
  active_accounts = index.accounts.filter(a => a.status == "active")
  if active_accounts.length == 1:
    return active_accounts[0]
  
  // Priority 4: Multiple active accounts, no default
  if active_accounts.length > 1:
    return Error("ambiguous_account", {
      message: "Multiple Google accounts linked. Specify which to use.",
      accounts: active_accounts.map(a => a.email),
      tool_hint: "google/set-default-account"
    })
  
  // Priority 5: No active accounts
  return Error("no_active_accounts", {
    message: "All linked accounts need re-authentication.",
    accounts: index.accounts.map(a => ({ email: a.email, status: a.status })),
    tool_hint: "google/connect-account"
  })
```

### 8.2 Resolution Summary Table

| # | Condition                        | Result                            |
|---|----------------------------------|-----------------------------------|
| 1 | Explicit `account` parameter     | Use specified account             |
| 2 | User has a configured default    | Use default (if active)           |
| 3 | Exactly one active account       | Use it                            |
| 4 | Multiple active, no default      | Error: `ambiguous_account`        |
| 5 | No active accounts               | Error: `no_active_accounts`       |
| 0 | No accounts at all               | Error: `no_accounts`              |

### 8.3 Error Response Format

All account resolution errors include structured hints to guide the MCP Client
(and by extension, the LLM) toward recovery:

```json
{
  "error": "ambiguous_account",
  "error_description": "Multiple Google accounts linked. Specify which to use.",
  "accounts": ["alice@acme.com", "admin@othercorp.com"],
  "tool_hint": "google/set-default-account"
}
```

The `tool_hint` field tells the LLM which tool to call next. The `accounts`
field provides the valid options.

---

## 9. Token Refresh and Rotation

### 9.1 Google Token Refresh

Google access tokens expire after approximately 1 hour. The RS MUST refresh
them transparently before making API calls.

Concurrency model: the `SessionAgent` Durable Object is the single writer for
a given `(user_id, email)` credential. Token refresh runs inside a DO method,
which is serialized by the Workers runtime — no sleep-spin, no KV advisory
lock, no distributed mutex is required.

```
// Runs inside SessionAgent DO; calls to this method are serialized per user
// by the Workers runtime (single-threaded actor).
function get_google_access_token(user_id, email) -> string:
  // 1. Load and decrypt credential (from DO SQLite)
  cred = decrypt_credential(user_id, email)
  if cred is None:
    return Error("credential_not_found")

  // 2. Check if cached access token is still valid
  if cred.access_token is not None
     AND cred.access_token_expires_at > now() + 300:  // 5-min buffer
    return cred.access_token

  // 3. No lock needed: the DO method is already serialized for this user.
  //    Concurrent callers queue on the DO input gate; the first caller
  //    refreshes, subsequent callers re-read the now-fresh credential in
  //    step 1 above.
  
  try:
    // 4. Exchange refresh token for new access token
    response = POST https://oauth2.googleapis.com/token
      client_id     = cred.client_id
      client_secret = cred.client_secret
      refresh_token = cred.refresh_token
      grant_type    = "refresh_token"
    
    if response.status != 200:
      if response.body.error == "invalid_grant":
        // 5a. Refresh token revoked or expired
        mark_needs_reauth(user_id, email)
        return Error("needs_reauth", {
          message: "Google account '{email}' needs re-authentication.",
          tool_hint: "google/connect-account"
        })
      return Error("token_refresh_failed", { detail: response.body })
    
    // 5b. Update stored credential
    cred.access_token = response.body.access_token
    cred.access_token_expires_at = now() + response.body.expires_in
    
    // 5c. Handle refresh token rotation
    if response.body.refresh_token is not None:
      cred.refresh_token = response.body.refresh_token
      audit_log("refresh_token_rotated", { user_id, email })
    
    // 5d. Re-encrypt and store (DO SQLite is source of truth; KV is a cache
    // only — invalidate or rewrite the KV cache entry atomically)
    encrypted = encrypt(user_id, cred)
    DO_SQL.exec("UPDATE credentials SET blob = ? WHERE user_id = ? AND email = ?",
                encrypted, user_id, email)
    KV.delete("cred-cache:{user_id}:{email}")  // invalidate cache
    
    return cred.access_token
  
  finally:
    // 6. Release lock
    KV.delete(lock_key)
```

### 9.2 Refresh Token Rotation

Google MAY return a new refresh token during a token refresh exchange. When this
happens:

1. The old refresh token becomes immediately invalid.
2. The RS MUST persist the new refresh token before using the new access token.
3. The write-then-use ordering is critical — if the RS uses the new access token
   but crashes before saving the new refresh token, the old token is already
   invalid and the account is effectively locked out.

**Write ordering guarantee:**

```
// CORRECT: persist before returning
KV.put("cred:...", encrypt(new_cred))    // ← persisted first
return new_cred.access_token              // ← then return

// WRONG: return before persisting
return new_access_token                   // ← if crash here...
KV.put("cred:...", encrypt(new_cred))     // ← ...new refresh_token is lost
```

### 9.3 Concurrent Refresh Protection

Multiple concurrent MCP tool calls for the same user and account MAY trigger
simultaneous refresh attempts. Without coordination:
1. Both read the same refresh token.
2. Both POST to Google's token endpoint.
3. If Google rotates the token, only one response gets the new refresh token.
4. The other's refresh token is now invalid.

**Mitigation:** The KV-based lock in §9.1 step 3 prevents concurrent refreshes
for the same `(user_id, email)` pair. The lock has a 30-second TTL to prevent
deadlocks if the holder crashes.

**Alternative (Durable Objects):** If the RS uses Durable Objects for credential
storage (spec/07-infrastructure.md), concurrent refresh is naturally serialized
because DO handlers are single-threaded. This is the recommended production
approach.

### 9.4 `mark_needs_reauth` Procedure

```
function mark_needs_reauth(user_id, email):
  index = KV.get("accounts:{user_id}")
  account = index.accounts.find(a => a.email == email)
  if account is not None:
    account.status = "needs_reauth"
    KV.put("accounts:{user_id}", index)
  
  // Clear cached access token in credential
  cred = decrypt_credential(user_id, email)
  if cred is not None:
    cred.access_token = null
    cred.access_token_expires_at = null
    KV.put("cred:{user_id}:{email}", encrypt(user_id, cred))
  
  audit_log("account_needs_reauth", { user_id, email })
```

---

## 10. Error States and Recovery

### 10.1 Error Catalog

| Error Code               | HTTP | Condition                                  | Recovery                                          |
|--------------------------|------|--------------------------------------------|-------------------------------------------------|
| `no_accounts`            | 400  | User has no linked Google accounts         | Call `google/connect-account`                    |
| `account_not_found`      | 404  | Specified email is not linked              | Call `google/list-accounts` to see options        |
| `ambiguous_account`      | 400  | Multiple accounts, none specified          | Call `google/set-default-account` or pass `account` param |
| `no_active_accounts`     | 400  | All accounts in `needs_reauth`             | Call `google/connect-account` to re-link          |
| `needs_reauth`           | 401  | Google refresh token is invalid            | Call `google/connect-account` to re-consent       |
| `token_refresh_failed`   | 502  | Google token endpoint returned error       | Retry; if persistent, re-link account             |
| `credential_not_found`   | 500  | KV entry missing (data inconsistency)      | Call `google/connect-account` to re-link          |
| `decryption_failed`      | 500  | Credential decryption failed               | Master key rotation issue. Admin intervention.    |
| `scope_required`         | 403  | Account lacks required Google scope        | Call `google/upgrade-scopes`                      |
| `invalid_scopes`         | 400  | Unrecognized scope shortname               | Check available scopes and retry                  |

### 10.2 Recovery Patterns

All error responses include a `tool_hint` field suggesting the next action:

```json
{
  "error": "needs_reauth",
  "error_description": "Google account 'alice@acme.com' needs re-authentication. The refresh token was revoked.",
  "email": "alice@acme.com",
  "tool_hint": "google/connect-account",
  "tool_params": { "scopes": ["drive", "gmail.modify"] }
}
```

This pattern enables LLM agents to automatically recover by calling the
suggested tool without human intervention.

---

## 11. Audit Logging

### 11.1 Events

All credential lifecycle events MUST be logged. Log entries MUST NOT contain
credentials, tokens, or encryption keys.

| Event                      | Fields                                        |
|----------------------------|-----------------------------------------------|
| `account_connected`        | `user_id`, `email`, `scopes`, `timestamp`     |
| `account_disconnected`     | `user_id`, `email`, `revoked`, `timestamp`    |
| `account_needs_reauth`     | `user_id`, `email`, `timestamp`               |
| `token_refreshed`          | `user_id`, `email`, `rotated`, `timestamp`    |
| `token_refresh_failed`     | `user_id`, `email`, `error`, `timestamp`      |
| `refresh_token_rotated`    | `user_id`, `email`, `timestamp`               |
| `default_account_changed`  | `user_id`, `email`, `timestamp`               |
| `scope_upgraded`           | `user_id`, `email`, `new_scopes`, `timestamp` |

### 11.2 Log Destination

Audit events SHOULD be emitted via Cloudflare Workers structured logging
(`console.log` with JSON payloads) and MAY additionally be written to:
- Cloudflare Analytics Engine (for dashboards)
- D1 (for queryable audit trail)
- External log aggregator (via Logpush)

See spec/07-infrastructure.md for observability architecture.

---

## 12. Conformance Checklist

### 12.1 Core Conformance (MUST)

- [ ] Store Google credentials encrypted with AES-256-GCM
- [ ] Derive per-user encryption keys via HKDF-SHA256 from a master key
- [ ] Implement `google/connect-account` tool with Google OAuth consent flow
- [ ] Implement `google/list-accounts` tool
- [ ] Implement `google/set-default-account` tool
- [ ] Implement `google/disconnect-account` tool with Google token revocation
- [ ] Implement account resolution algorithm (§8.1) for all API tool calls
- [ ] Handle Google token refresh transparently before API calls
- [ ] Handle refresh token rotation (persist new token before using new access token)
- [ ] Detect `invalid_grant` and transition account to `needs_reauth`
- [ ] Include `tool_hint` in all account-related error responses
- [ ] Protect OAuth callback with CSRF state token (KV, 300s TTL)
- [ ] Use `prompt=consent` and `access_type=offline` in Google OAuth URLs
- [ ] Log all credential lifecycle events (§11.1) without including secrets

### 12.2 Recommended (SHOULD)

- [ ] Implement concurrent refresh protection (KV lock or DO serialization)
- [ ] Implement `google/account-status` tool
- [ ] Implement `google/upgrade-scopes` tool with incremental authorization
- [ ] Support master key rotation procedure (§7.5)
- [ ] Cache access tokens within encrypted credential to reduce refresh calls
- [ ] Return scope shortnames in tool outputs (strip URL prefix)
- [ ] Include `display_name` from Google userinfo in account records

### 12.3 Optional (MAY)

- [ ] Implement Durable Object per user for strongly serialized credential access
- [ ] Support account labels / aliases
- [ ] Emit audit events to Analytics Engine or D1
- [ ] Automatic scope detection from Discovery documents (suggest missing scopes)
- [ ] Support organization-level default scope sets

---

## 13. Open Questions

1. **Durable Objects vs KV:** Should credential storage use Durable Objects
   (single-threaded, zero-concurrency-bugs) instead of KV + locks? DOs add
   complexity but eliminate the concurrent refresh problem entirely. See
   spec/07-infrastructure.md for trade-off analysis.

2. **Account limits:** Should there be a maximum number of linked Google accounts
   per user? Suggested: 10 accounts maximum. Need to balance flexibility with
   storage/complexity.

3. **Credential schema migrations:** When `version` in stored credentials must
   change, what is the migration strategy? Lazy migration on read? Batch
   migration via Queue?

4. **Google OAuth client per deployment vs shared:** Should each deployment
   (prod/staging) use separate Google OAuth clients? Recommended: yes, to
   isolate redirect URIs and token scopes.

5. **Service account support:** Should users be able to link Google service
   accounts in addition to user accounts? This would enable server-to-server
   scenarios (e.g., domain-wide delegation).

---

## 14. References

| Reference                                     | URL / Path                                                                       |
|-----------------------------------------------|----------------------------------------------------------------------------------|
| spec/02-auth.md — Authentication              | Cross-reference: MCP-level auth, JWT validation, scope model                     |
| spec/07-infrastructure.md — Infrastructure    | Cross-reference: KV namespace design, DO architecture                            |
| spec/08-security.md — Security Model          | Cross-reference: threat model, encryption requirements                           |
| RFC 5869: HKDF                                | https://datatracker.ietf.org/doc/html/rfc5869                                    |
| Google OAuth 2.0 for Web Server Apps          | https://developers.google.com/identity/protocols/oauth2/web-server               |
| Google Token Revocation                       | https://developers.google.com/identity/protocols/oauth2/web-server#tokenrevoke   |
| Google Incremental Authorization              | https://developers.google.com/identity/protocols/oauth2/web-server#incrementalAuth |
| Web Crypto API: HKDF                          | https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto/deriveKey          |
| Web Crypto API: AES-GCM                       | https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto/encrypt            |
| Compatibility fixture: `oauth-flow-v1.json`   | OAuth flow state machine + golden token-refresh vectors                          |
| Compatibility fixture: `credential-encryption-v1.json` | AES-256-GCM credential envelope + HKDF derivation vectors               |
