-- Initial D1 schema for gws-mcp.
-- See docs/spec/03-multi-account.md §4 and docs/spec/07-infrastructure.md §6.

-- Tenants (organizations). `individual` tenants wrap a single user.
CREATE TABLE IF NOT EXISTS tenants (
  id            TEXT PRIMARY KEY,       -- ulid
  kind          TEXT NOT NULL CHECK (kind IN ('individual', 'org')),
  name          TEXT NOT NULL,
  slug          TEXT UNIQUE,
  auth_mode     TEXT NOT NULL DEFAULT 'shared_client'
                  CHECK (auth_mode IN ('shared_client', 'byo_client')),
  allowed_email_domains TEXT,            -- JSON array; NULL = any
  default_tool_tier     TEXT NOT NULL DEFAULT 'core'
                  CHECK (default_tool_tier IN ('core', 'collaboration', 'mail_heavy', 'admin_limited')),
  created_at    INTEGER NOT NULL,       -- unix ms
  updated_at    INTEGER NOT NULL
);

-- Users (MCP identities — issued by WorkOS AuthKit).
CREATE TABLE IF NOT EXISTS users (
  id               TEXT PRIMARY KEY,    -- ulid; our internal id
  tenant_id        TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  workos_user_id   TEXT UNIQUE,         -- WorkOS "user_xxx"
  email            TEXT NOT NULL,
  display_name     TEXT,
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_users_tenant ON users(tenant_id);
CREATE INDEX IF NOT EXISTS idx_users_email  ON users(email);

-- Linked Google accounts (one user may link many Google accounts).
-- Encrypted refresh token + cached access token live in the per-user
-- SessionAgent DO's SQLite; this row is the index + metadata.
CREATE TABLE IF NOT EXISTS google_accounts (
  id              TEXT PRIMARY KEY,     -- ulid
  user_id         TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  google_sub      TEXT NOT NULL,        -- Google `sub` claim
  email           TEXT NOT NULL,
  scopes          TEXT NOT NULL,        -- JSON array
  is_default      INTEGER NOT NULL DEFAULT 0,
  status          TEXT NOT NULL DEFAULT 'active'
                    CHECK (status IN ('active', 'needs_reauth', 'revoked')),
  last_used_at    INTEGER,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL,
  UNIQUE(user_id, google_sub)
);
CREATE INDEX IF NOT EXISTS idx_accounts_user ON google_accounts(user_id);

-- Host connections (Claude Desktop / Cursor / ChatGPT grants).
CREATE TABLE IF NOT EXISTS host_connections (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  host_type       TEXT NOT NULL,        -- 'claude_desktop' | 'cursor' | 'chatgpt' | 'unknown'
  mcp_client_id   TEXT NOT NULL,
  last_seen_at    INTEGER,
  revoked_at      INTEGER,
  created_at      INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_hosts_user ON host_connections(user_id);

-- Audit log (append-only).
CREATE TABLE IF NOT EXISTS audit_log (
  id           TEXT PRIMARY KEY,        -- ulid
  tenant_id    TEXT,
  user_id      TEXT,
  action       TEXT NOT NULL,           -- 'account.linked' | 'tool.called' | 'scope.upgraded' | ...
  resource     TEXT,                    -- e.g. 'google_account:xyz'
  metadata     TEXT,                    -- JSON
  occurred_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_tenant ON audit_log(tenant_id, occurred_at);
CREATE INDEX IF NOT EXISTS idx_audit_user   ON audit_log(user_id, occurred_at);

-- OAuth state for the Google linking flow (short-lived, CSRF-protected).
CREATE TABLE IF NOT EXISTS google_oauth_state (
  state        TEXT PRIMARY KEY,        -- opaque nonce
  user_id      TEXT NOT NULL,
  scopes       TEXT NOT NULL,           -- JSON array
  code_verifier TEXT NOT NULL,          -- PKCE
  created_at   INTEGER NOT NULL,
  expires_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_oauth_state_expires ON google_oauth_state(expires_at);
