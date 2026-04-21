# Spec 07 — Cloudflare Infrastructure

| Field   | Value |
|---------|-------|
| Status  | Draft |
| Phase   | All Phases |
| Authors | GWS MCP Spec Team |
| Depends | [spec/01-architecture.md], [spec/02-auth.md], [spec/03-multi-account.md], [spec/06-dynamic-workers.md] |

---

## 1. Problem Statement

The GWS MCP server runs on Cloudflare Workers and depends on multiple Cloudflare primitives — KV, D1, Durable Objects, Rate Limiting, Queues, Analytics Engine, and Dynamic Workers. Each primitive has distinct consistency models, pricing, and operational characteristics. Without a single authoritative specification for how these primitives are configured, named, and composed, teams risk naming collisions, inconsistent environment promotion, and operational blind spots.

This document specifies the complete infrastructure configuration: Wrangler bindings, storage schemas, Durable Object design, rate limiting, observability, CI/CD pipeline, and operational procedures.

---

## 2. Goals and Non-Goals

### 2.1 Goals

1. Define the canonical `wrangler.jsonc` configuration for all environments.
2. Specify KV namespace key patterns, TTLs, and data formats.
3. Provide complete D1 DDL for all relational data.
4. Specify Durable Object classes, ID strategies, and migration path.
5. Define rate limiting rules and their enforcement points.
6. Specify the observability stack: structured logs, Tail Workers, Analytics Engine, and alerting.
7. Define the CI/CD pipeline from commit to production deployment.
8. Document secrets management, environment promotion, and DO migration strategy.

### 2.2 Non-Goals

1. Application-level business logic (covered in other spec documents).
2. Google API-specific behavior (see [spec/05-execution.md]).
3. MCP protocol transport details (see [spec/01-architecture.md]).
4. WorkOS AuthKit configuration (see [spec/02-auth.md]).

---

## 3. Terminology

| Term | Definition |
|------|-----------|
| Binding | A named reference to a Cloudflare primitive (KV namespace, D1 database, DO class, rate limiter, etc.) available in the Worker's `env` object. |
| Environment | A named Wrangler deployment target: `production`, `staging`, or `preview`. Each environment has its own bindings, secrets, and domain. |
| Migration Tag | A monotonically-increasing version label (e.g., `v1`, `v2`) that Wrangler uses to track which DO class changes have been applied. |
| PoP | Cloudflare Point of Presence — one of 300+ data centers worldwide. Workers execute at the nearest PoP. |

---

## 4. Wrangler Configuration

### 4.1 Complete `wrangler.jsonc`

```jsonc
{
  "$schema": "node_modules/wrangler/config-schema.json",
  "name": "gws-mcp-server",
  "main": "src/index.ts",
  "compatibility_date": "2026-04-01",
  "compatibility_flags": ["nodejs_compat"],

  // ─── Durable Objects ───────────────────────────────────────────
  "durable_objects": {
    "bindings": [
      {
        "name": "USER_SESSION",
        "class_name": "UserSessionDO"
      },
      {
        "name": "DISCOVERY_CACHE",
        "class_name": "DiscoveryCacheDO"
      },
      {
        "name": "USER_SUPERVISOR",
        "class_name": "UserSupervisorDO"
      }
    ]
  },
  "migrations": [
    {
      "tag": "v1",
      "new_classes": ["UserSessionDO", "DiscoveryCacheDO"]
    },
    {
      "tag": "v2",
      "new_classes": ["UserSupervisorDO"]
    }
  ],

  // ─── KV Namespaces ─────────────────────────────────────────────
  "kv_namespaces": [
    {
      "binding": "OAUTH_KV",
      "id": "<production-oauth-kv-id>"
    },
    {
      "binding": "DISCOVERY_KV",
      "id": "<production-discovery-kv-id>"
    },
    {
      "binding": "USER_CREDENTIALS_KV",
      "id": "<production-user-credentials-kv-id>"
    }
  ],

  // ─── D1 Database ───────────────────────────────────────────────
  "d1_databases": [
    {
      "binding": "DB",
      "database_name": "gws-mcp",
      "database_id": "<production-d1-id>"
    }
  ],

  // ─── Dynamic Workers ──────────────────────────────────────────
  "worker_loaders": [
    {
      "binding": "LOADER"
    }
  ],

  // ─── Rate Limiting ────────────────────────────────────────────
  "rate_limits": [
    {
      "binding": "RL_MCP_GLOBAL",
      "namespace_id": "1001",
      "simple": { "limit": 200, "period": 60 }
    },
    {
      "binding": "RL_CODE_EXEC",
      "namespace_id": "1002",
      "simple": { "limit": 20, "period": 60 }
    },
    {
      "binding": "RL_AUTH_FLOW",
      "namespace_id": "1003",
      "simple": { "limit": 10, "period": 300 }
    }
  ],

  // ─── Analytics Engine ─────────────────────────────────────────
  // ─── R2 Buckets ────────────────────────────────────
  // Temp staging for uploads/downloads that exceed in-memory limits.
  // Lifecycle rule: auto-delete objects with `staging/` prefix after 1 hour.
  // Presigned upload/download URLs MUST carry TTL ≤ 1 hour.
  "r2_buckets": [
    {
      "binding": "TEMP_FILES",
      "bucket_name": "gws-mcp-temp-files"
    }
  ],

  // ─── Queues ────────────────────────────────────────
  // Async audit-log pipeline: producer binding in the main worker;
  // consumer drains batches into D1. DLQ captures poison messages.
  "queues": {
    "producers": [
      {
        "binding": "AUDIT_QUEUE",
        "queue": "gws-mcp-audit"
      }
    ],
    "consumers": [
      {
        "queue": "gws-mcp-audit",
        "max_batch_size": 100,
        "max_batch_timeout": 5,
        "max_retries": 5,
        "dead_letter_queue": "gws-mcp-audit-dlq"
      }
    ]
  },

  "analytics_engine_datasets": [
    {
      "binding": "ANALYTICS",
      "dataset": "gws_mcp_events"
    }
  ],

  // ─── Cron Triggers ────────────────────────────────────────────
  "triggers": {
    "crons": [
      "*/5 * * * *",
      "0 */12 * * *"
    ]
  },

  // ─── Environment Variables ────────────────────────────────────
  "vars": {
    "ENVIRONMENT": "production",
    "MCP_SERVER_NAME": "gws-mcp",
    "MCP_SERVER_VERSION": "1.0.0",
    "WORKOS_CLIENT_ID": "client_..."
  },

  // ─── Environments ─────────────────────────────────────────────
  "env": {
    "staging": {
      "name": "gws-mcp-server-staging",
      "vars": {
        "ENVIRONMENT": "staging"
      },
      "kv_namespaces": [
        { "binding": "OAUTH_KV", "id": "<staging-oauth-kv-id>" },
        { "binding": "DISCOVERY_KV", "id": "<staging-discovery-kv-id>" },
        { "binding": "USER_CREDENTIALS_KV", "id": "<staging-user-credentials-kv-id>" }
      ],
      "d1_databases": [
        { "binding": "DB", "database_name": "gws-mcp-staging", "database_id": "<staging-d1-id>" }
      ],
      "routes": [
        { "pattern": "staging-mcp.gws.example.com/*", "zone_name": "gws.example.com" }
      ]
    },
    "preview": {
      "name": "gws-mcp-server-preview",
      "vars": {
        "ENVIRONMENT": "preview"
      }
    }
  },

  // ─── Routes ───────────────────────────────────────────────────
  "routes": [
    {
      "pattern": "mcp.gws.example.com/*",
      "zone_name": "gws.example.com"
    }
  ]
}
```

### 4.2 Cron Trigger Schedule

| Cron Expression | Purpose | Reference |
|----------------|---------|-----------|
| `*/5 * * * *` | Poll for due automations (Phase 3). See [spec/06-dynamic-workers.md] Section 10.2. | Automation scheduler |
| `0 */12 * * *` | Warm Discovery document cache for top services. See Section 5.2. | Discovery cache warming |

### 4.3 Binding Summary

| Binding | Type | Purpose | Phase |
|---------|------|---------|-------|
| `USER_SESSION` | Durable Object | Per-user MCP session state | 1 |
| `DISCOVERY_CACHE` | Durable Object | Shared Discovery doc coordinator | 1 |
| `USER_SUPERVISOR` | Durable Object | Per-user automation lifecycle (facets) | 3 |
| `OAUTH_KV` | KV | MCP OAuth token storage (`workers-oauth-provider`) | 1 |
| `DISCOVERY_KV` | KV | Cached Google Discovery documents | 1 |
| `USER_CREDENTIALS_KV` | KV | Encrypted Google OAuth credentials per user | 1 |
| `DB` | D1 | Relational data: users, accounts, audit, automations | 1 |
| `TEMP_FILES` | R2 | Temp upload/download staging (≤1 h TTL) | 1 |
| `AUDIT_QUEUE` | Queue (producer) | Async audit-log pipeline to D1 | 1 |
| `gws-mcp-audit-dlq` | Queue (DLQ) | Poison-message capture for audit queue | 1 |
| `LOADER` | Worker Loader | Dynamic Worker spawning (Paid plan) | 2 |
| `RL_MCP_GLOBAL` | Rate Limit | Per-user global MCP request limit | 1 |
| `RL_CODE_EXEC` | Rate Limit | Per-user code execution limit | 2 |
| `RL_AUTH_FLOW` | Rate Limit | Per-user OAuth flow initiation limit | 1 |
| `ANALYTICS` | Analytics Engine | Structured event logging | 1 |

---

## 5. KV Namespace Design

### 5.1 OAUTH_KV

Managed by `@cloudflare/workers-oauth-provider`. The key patterns below are defined by the library — we MUST NOT write custom keys to this namespace.

| Key Pattern | Value | TTL | Notes |
|-------------|-------|-----|-------|
| `token:{hash}` | Encrypted token record | Provider-managed | Hash of the access token; no plaintext tokens stored |
| `grant:{hash}` | Encrypted grant record | Provider-managed | Contains backup key for token decryption |
| `registration:{client_id}` | Client registration | None | For DCR-registered clients |
| `oauth_state:{state_token}` | Auth request info | 300s | CSRF state for OAuth redirect flow |

### 5.2 DISCOVERY_KV

Caches Google Discovery Service JSON documents. Shared across all tenants.

| Key Pattern | Value | TTL | Metadata |
|-------------|-------|-----|----------|
| `discovery:{service}:{version}` | Discovery JSON (string) | 25 hours | `{ fetched_at: ISO8601 }` |
| `discovery:index` | JSON array of `{service, version, fetched_at}` | 25 hours | — |

**Key examples:**
```
discovery:drive:v3       → 800KB JSON (Drive Discovery doc)
discovery:gmail:v1       → 450KB JSON (Gmail Discovery doc)
discovery:sheets:v4      → 350KB JSON (Sheets Discovery doc)
discovery:index          → [{"service":"drive","version":"v3","fetched_at":"2026-04-16T12:00:00Z"}, ...]
```

**Freshness rules:**
- A document is **fresh** if `fetched_at` is less than 24 hours ago.
- A document is **stale** if `fetched_at` is between 24 and 25 hours ago. The server SHOULD serve stale and revalidate in the background.
- KV expiration at 25 hours provides a 1-hour grace period past the 24-hour freshness window.

**Cache warming (cron):**

The `0 */12 * * *` cron trigger MUST pre-fetch Discovery documents for the following services: `drive/v3`, `gmail/v1`, `sheets/v4`, `calendar/v3`, `docs/v1`, `slides/v1`, `tasks/v1`, `admin/directory_v1`.

```typescript
export default {
  async scheduled(event: ScheduledEvent, env: Env, ctx: ExecutionContext) {
    if (isDiscoveryCacheWarmingTime(event.cron)) {
      const services = [
        { service: "drive", version: "v3" },
        { service: "gmail", version: "v1" },
        { service: "sheets", version: "v4" },
        { service: "calendar", version: "v3" },
        { service: "docs", version: "v1" },
        { service: "slides", version: "v1" },
        { service: "tasks", version: "v1" },
        { service: "admin", version: "directory_v1" },
      ];
      await Promise.allSettled(
        services.map(s => warmDiscoveryCache(env, s.service, s.version))
      );
    }
  },
};
```

### 5.3 USER_CREDENTIALS_KV

Stores encrypted Google OAuth credentials per user per account. See [spec/03-multi-account.md] for encryption scheme (HKDF + AES-256-GCM).

| Key Pattern | Value | TTL | Notes |
|-------------|-------|-----|-------|
| `user:{userId}:{email}` | Encrypted JSON blob | None | Google credential (client_id, client_secret, refresh_token, scopes) |
| `accounts:{userId}` | Plaintext JSON | None | Account index: `{accounts: [{email, scopes, status, connected_at, is_default}], default: "email"}` |
| `token-refresh-lock:{userId}:{email}` | `"1"` | 30s | Mutex for concurrent refresh protection |

**Account index example:**
```json
{
  "accounts": [
    {
      "email": "user@company.com",
      "scopes": ["drive", "gmail", "calendar", "sheets"],
      "status": "active",
      "connected_at": "2026-04-16T10:30:00Z",
      "is_default": true
    },
    {
      "email": "personal@gmail.com",
      "scopes": ["drive", "calendar"],
      "status": "active",
      "connected_at": "2026-04-16T11:00:00Z",
      "is_default": false
    }
  ],
  "default": "user@company.com"
}
```

**Security notes:**
- The `accounts:{userId}` index contains NO secrets. It exists for fast listing without decrypting individual credential entries.
- The `user:{userId}:{email}` values are encrypted with per-tenant derived keys. A KV data breach exposes only ciphertext.
- The `token-refresh-lock` key prevents race conditions during refresh token rotation (see [spec/03-multi-account.md] Section 5).

---

## 6. D1 Schema

### 6.1 Complete DDL

```sql
-- ─── Users ──────────────────────────────────────────────────────
-- Mirrors WorkOS user identity. Created on first successful auth.
CREATE TABLE users (
  id              TEXT PRIMARY KEY,          -- WorkOS user ID (sub claim)
  email           TEXT NOT NULL,             -- WorkOS profile email
  org_id          TEXT,                      -- WorkOS organization ID (nullable for personal accounts)
  display_name    TEXT,
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at      TEXT NOT NULL DEFAULT (datetime('now')),
  last_seen_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE UNIQUE INDEX idx_users_email ON users(email);
CREATE INDEX idx_users_org ON users(org_id) WHERE org_id IS NOT NULL;


-- ─── Google Accounts ────────────────────────────────────────────
-- Tracks which Google accounts are linked per user.
-- Credential secrets are in KV (encrypted), not D1.
CREATE TABLE google_accounts (
  user_id         TEXT NOT NULL,
  email           TEXT NOT NULL,
  display_name    TEXT,
  scopes          TEXT NOT NULL DEFAULT '[]',   -- JSON array of Google scopes
  status          TEXT NOT NULL DEFAULT 'active',
    -- active | needs_reauth | revoked
  is_default      INTEGER NOT NULL DEFAULT 0,   -- boolean: 1 = default account
  connected_at    TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at      TEXT NOT NULL DEFAULT (datetime('now')),

  PRIMARY KEY (user_id, email),
  CONSTRAINT fk_user FOREIGN KEY (user_id)
    REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX idx_google_accounts_user ON google_accounts(user_id);


-- ─── Audit Log ──────────────────────────────────────────────────
-- Immutable append-only log of security-relevant events.
CREATE TABLE audit_log (
  id              TEXT PRIMARY KEY,             -- ULID
  user_id         TEXT NOT NULL,
  event_type      TEXT NOT NULL,
    -- auth.login | auth.logout | account.connect | account.disconnect
    -- account.refresh | account.refresh_failed | account.reauth_required
    -- tool.call | code.execute | code.execute_error | code.execute_timeout
    -- automation.save | automation.run | automation.delete
    -- egress.blocked | egress.allowed
  resource        TEXT,                         -- affected resource (email, tool name, etc.)
  details         TEXT,                         -- JSON blob with event-specific context
  ip_address      TEXT,                         -- client IP (from CF-Connecting-IP)
  session_id      TEXT,                         -- MCP session ID
  created_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_audit_user ON audit_log(user_id, created_at);
CREATE INDEX idx_audit_type ON audit_log(event_type, created_at);
CREATE INDEX idx_audit_created ON audit_log(created_at);


-- ─── Automations (Phase 3) ──────────────────────────────────────
CREATE TABLE automations (
  id              TEXT PRIMARY KEY,             -- ULID
  user_id         TEXT NOT NULL,
  name            TEXT NOT NULL,
  description     TEXT,
  code            TEXT NOT NULL,                -- JS/TS source code
  language        TEXT NOT NULL DEFAULT 'javascript',
    -- javascript | typescript
  bindings        TEXT NOT NULL DEFAULT '[]',   -- JSON array of binding names
  account_email   TEXT NOT NULL,                -- Google account to scope to
  schedule        TEXT,                         -- Cron expression (null = manual only)
  version         INTEGER NOT NULL DEFAULT 1,
  status          TEXT NOT NULL DEFAULT 'active',
    -- active | paused | error | needs_reauth
  last_run_at     TEXT,
  last_run_status TEXT,
    -- success | error | timeout
  last_run_error  TEXT,                         -- error message if last run failed
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at      TEXT NOT NULL DEFAULT (datetime('now')),

  CONSTRAINT fk_user FOREIGN KEY (user_id)
    REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_account FOREIGN KEY (user_id, account_email)
    REFERENCES google_accounts(user_id, email)
);

CREATE INDEX idx_automations_user ON automations(user_id);
CREATE INDEX idx_automations_schedule ON automations(schedule)
  WHERE schedule IS NOT NULL AND status = 'active';


-- ─── Automation Execution History (Phase 3) ─────────────────────
CREATE TABLE automation_runs (
  id              TEXT PRIMARY KEY,             -- ULID
  automation_id   TEXT NOT NULL,
  user_id         TEXT NOT NULL,
  trigger         TEXT NOT NULL,
    -- manual | scheduled
  status          TEXT NOT NULL,
    -- running | success | error | timeout
  duration_ms     INTEGER,
  cpu_ms          INTEGER,
  api_call_count  INTEGER DEFAULT 0,
  error_message   TEXT,
  started_at      TEXT NOT NULL DEFAULT (datetime('now')),
  completed_at    TEXT,

  CONSTRAINT fk_automation FOREIGN KEY (automation_id)
    REFERENCES automations(id) ON DELETE CASCADE
);

CREATE INDEX idx_runs_automation ON automation_runs(automation_id, started_at);
CREATE INDEX idx_runs_user ON automation_runs(user_id, started_at);
```

### 6.2 Schema Versioning

D1 schema changes MUST be managed through numbered migration files:

```
migrations/
  0001_initial_schema.sql       -- users, google_accounts, audit_log
  0002_add_automations.sql      -- automations, automation_runs (Phase 3)
  0003_add_automation_runs.sql  -- automation execution history
```

Apply migrations via Wrangler:

```bash
npx wrangler d1 migrations apply gws-mcp --env production
```

**Migration rules:**
1. Migrations MUST be additive (new tables, new columns with defaults, new indexes).
2. Destructive changes (DROP TABLE, DROP COLUMN) require a two-phase approach: Phase 1 stops writing to the old schema; Phase 2 (after all old data is migrated) drops it.
3. Each migration file MUST be idempotent — use `CREATE TABLE IF NOT EXISTS` and `CREATE INDEX IF NOT EXISTS`.
4. Migration filenames use sequential numbering, not timestamps, for deterministic ordering.

### 6.3 D1 Retention Policy

| Table | Retention | Strategy |
|-------|-----------|----------|
| `users` | Indefinite | Row deleted when user explicitly deletes account |
| `google_accounts` | Indefinite | Row deleted on disconnect or user deletion |
| `audit_log` | 90 days (active), archived to R2 | Cron job purges rows older than 90 days, writes to R2 as JSONL |
| `automations` | Indefinite | Deleted by user via `automation.delete` |
| `automation_runs` | 30 days | Cron job purges rows older than 30 days |

---

## 7. Durable Objects

### 7.1 UserSessionDO

**Purpose:** Manages per-user MCP session state. Provides the strongly-consistent context needed for multi-step tool sequences and EventStore resumability.

**ID Strategy:** `env.USER_SESSION.idFromName(userId)` — deterministic, routes same user to same DO.

**Storage:** SQLite (via `this.ctx.storage.sql`).

```typescript
export class UserSessionDO extends DurableObject<Env> {
  // ─── State ─────────────────────────────
  // Per-session transport instances
  private sessions: Map<string, {
    transport: WebStandardStreamableHTTPServerTransport;
    server: McpServer;
    createdAt: number;
    lastActiveAt: number;
  }> = new Map();

  // ─── Lifecycle ─────────────────────────
  async fetch(request: Request): Promise<Response> {
    const sessionId = request.headers.get("mcp-session-id");
    // Route to existing session or create new
    // ...
  }

  // ─── WebSocket Hibernation ─────────────
  // McpAgent pattern: DO sleeps when no active connections.
  // Wakes automatically on next request.
  // No compute charges during hibernation.

  // ─── SQL Schema ────────────────────────
  // Stored in DO's embedded SQLite:
  //   session_events: EventStore for SSE resumability
  //   user_preferences: cached preferences (default account, etc.)
}
```

**Lifecycle:**
1. On first request for a `userId`, the DO is created at the nearest PoP.
2. Subsequent requests for the same `userId` route to the same DO instance.
3. When no active SSE connections exist, the DO hibernates (zero compute cost).
4. The DO wakes on the next request.

**Hibernation:** The DO SHOULD support WebSocket Hibernation for long-lived SSE connections. This requires the `websocket_hibernation` compatibility flag:

```jsonc
"compatibility_flags": ["nodejs_compat"]
```

### 7.2 DiscoveryCacheDO

**Purpose:** Coordinates Discovery document fetching to prevent thundering herd when KV cache expires. A single DO serializes fetch requests per service.

**ID Strategy:** `env.DISCOVERY_CACHE.idFromName(serviceKey)` where `serviceKey` = `"{service}:{version}"`.

```typescript
export class DiscoveryCacheDO extends DurableObject<Env> {
  private fetchInProgress: Promise<string> | null = null;

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const service = url.searchParams.get("service")!;
    const version = url.searchParams.get("version")!;

    // Check KV first (hot path)
    const kvKey = `discovery:${service}:${version}`;
    const cached = await this.env.DISCOVERY_KV.getWithMetadata<{fetched_at: string}>(kvKey);

    if (cached.value && isFresh(cached.metadata?.fetched_at)) {
      return new Response(cached.value, {
        headers: { "Content-Type": "application/json" }
      });
    }

    // Coalesce concurrent fetches
    if (!this.fetchInProgress) {
      this.fetchInProgress = this.fetchAndCache(service, version, kvKey);
    }

    try {
      const doc = await this.fetchInProgress;
      return new Response(doc, {
        headers: { "Content-Type": "application/json" }
      });
    } finally {
      this.fetchInProgress = null;
    }
  }

  private async fetchAndCache(
    service: string, version: string, kvKey: string
  ): Promise<string> {
    // Primary URL
    const primaryUrl = `https://discovery.googleapis.com/discovery/v1/apis/${service}/${version}/rest`;
    // Fallback URL
    const fallbackUrl = `https://${service}.googleapis.com/$discovery/rest?version=${version}`;

    let doc: string;
    try {
      const res = await fetch(primaryUrl);
      if (!res.ok) throw new Error(`Primary fetch failed: ${res.status}`);
      doc = await res.text();
    } catch {
      const res = await fetch(fallbackUrl);
      if (!res.ok) throw new Error(`Fallback fetch failed: ${res.status}`);
      doc = await res.text();
    }

    // Write to KV with 25-hour TTL
    await this.env.DISCOVERY_KV.put(kvKey, doc, {
      expirationTtl: 90000,  // 25 hours
      metadata: { fetched_at: new Date().toISOString() },
    });

    return doc;
  }
}
```

**Why a DO?** KV writes are eventually consistent. If the cache expires and 100 concurrent requests arrive, all 100 would fetch from Google simultaneously. The DO serializes these — one fetch, 99 waiters.

### 7.3 UserSupervisorDO (Phase 3)

**Purpose:** Manages per-user automation lifecycle, DO Facets, and cron-triggered execution. See [spec/06-dynamic-workers.md] Section 9 for facet architecture.

**ID Strategy:** `env.USER_SUPERVISOR.idFromName(userId)`.

```typescript
export class UserSupervisorDO extends DurableObject<Env> {
  // Facet management for automations
  // See spec/06-dynamic-workers.md Section 9.2

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    switch (url.pathname) {
      case "/run-automation":
        return this.runAutomation(request);
      case "/pause-automation":
        return this.pauseAutomation(request);
      case "/delete-automation":
        return this.deleteAutomation(request);
      default:
        return new Response("Not Found", { status: 404 });
    }
  }

  private async runAutomation(request: Request): Promise<Response> {
    const body = await request.json<AutomationConfig>();
    // See spec/06-dynamic-workers.md Section 9.2
    // ...
  }
}
```

### 7.4 DO Migration Strategy

Durable Object class changes require explicit migrations in `wrangler.jsonc`:

```jsonc
"migrations": [
  { "tag": "v1", "new_classes": ["UserSessionDO", "DiscoveryCacheDO"] },
  { "tag": "v2", "new_classes": ["UserSupervisorDO"] },
  // Future: rename, delete
  // { "tag": "v3", "renamed_classes": [{ "from": "OldName", "to": "NewName" }] },
  // { "tag": "v4", "deleted_classes": ["DeprecatedDO"] }
]
```

**Migration rules:**

1. **New classes**: Add via `new_classes` in a new migration tag. Safe to deploy — no existing data affected.
2. **Renames**: Use `renamed_classes`. Existing DO instances are preserved with their data. The new class name takes over.
3. **Deletions**: Use `deleted_classes`. All instances and their storage are permanently destroyed. MUST be preceded by a data migration step.
4. **Schema changes within a DO**: The DO's internal SQLite schema is managed by the DO class itself. On first `fetch()` after a deploy, the DO SHOULD run an internal migration:

```typescript
async migrate(): Promise<void> {
  const version = this.ctx.storage.sql
    .exec("PRAGMA user_version").one().user_version as number;

  if (version < 1) {
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS session_events (
        id TEXT PRIMARY KEY,
        stream_id TEXT NOT NULL,
        message TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_events_stream
        ON session_events(stream_id, id);
      PRAGMA user_version = 1;
    `);
  }

  // Future migrations:
  // if (version < 2) { ... PRAGMA user_version = 2; }
}
```

**DO placement considerations:**
- DOs are created at the PoP nearest to the first request. For `UserSessionDO`, this naturally co-locates the session with the user.
- The `DiscoveryCacheDO` is accessed from multiple PoPs. Since Discovery docs are large (~800KB) but read-heavy, the KV cache layer in front absorbs most reads. The DO only handles cache misses.

---

## 8. Rate Limiting

### 8.1 Rate Limit Bindings

| Binding | Limit | Period | Key Strategy | Purpose |
|---------|-------|--------|-------------|---------|
| `RL_MCP_GLOBAL` | 200 | 60s | `userId` | Overall MCP request volume per user |
| `RL_CODE_EXEC` | 20 | 60s | `userId` | Code execution tool calls per user |
| `RL_AUTH_FLOW` | 10 | 300s | `userId` | OAuth flow initiations per user |

### 8.2 Enforcement Points

Rate limiting MUST be enforced at the **earliest possible point** in the request pipeline — before any business logic or storage access:

```typescript
async function rateLimitMiddleware(
  request: Request,
  env: Env,
  userId: string
): Promise<Response | null> {
  // 1. Global rate limit
  const global = await env.RL_MCP_GLOBAL.limit({ key: userId });
  if (!global.success) {
    return new Response(JSON.stringify({
      jsonrpc: "2.0",
      error: {
        code: -32000,
        message: "Rate limit exceeded. Try again later.",
        data: { retry_after_seconds: 60 }
      }
    }), {
      status: 429,
      headers: {
        "Content-Type": "application/json",
        "Retry-After": "60",
      }
    });
  }

  return null;  // Proceed
}
```

**Tool-level rate limiting** for `google_workspace_execute_code`:

```typescript
// Applied inside the tool handler, after global check
const codeLimit = await env.RL_CODE_EXEC.limit({ key: userId });
if (!codeLimit.success) {
  return {
    content: [{
      type: "text",
      text: "Code execution rate limit exceeded (max 20/min). Try again shortly."
    }],
    isError: true,
  };
}
```

### 8.3 Rate Limit Characteristics

- Workers Rate Limiting uses a **sliding window** algorithm, local to the Cloudflare PoP.
- Limits are **approximate** — not globally coordinated. A user hitting two PoPs simultaneously could briefly exceed the limit.
- For precise global limits (e.g., paid tier enforcement), use a Durable Object counter instead.

### 8.4 Per-Service Google API Rate Limiting

Google APIs have their own rate limits (e.g., Drive: 12,000 queries/min per project). The capability classes in [spec/06-dynamic-workers.md] Section 6.2 SHOULD track per-service call volume and proactively throttle before hitting Google's limits:

```typescript
// In capability class
async listFiles(params: ListFilesParams): Promise<FileListResponse> {
  const { success } = await this.env.RL_MCP_GLOBAL.limit({
    key: `google:drive:${this.ctx.props.userId}`
  });
  if (!success) {
    throw new Error("Google Drive API rate limit reached. Try again shortly.");
  }
  // ... proceed with API call
}
```

---

## 9. Observability

### 9.1 Structured Log Schema

All log entries MUST use the following JSON structure, written to `console.log()` in the parent Worker (captured by Workers Logs):

```typescript
interface StructuredLog {
  // ─── Identity ─────────────
  timestamp: string;        // ISO 8601
  level: "debug" | "info" | "warn" | "error";
  source: string;           // "mcp-server" | "dynamic-worker" | "tail-worker" | "capability" | "gateway"

  // ─── Correlation ──────────
  request_id: string;       // Unique per HTTP request
  session_id?: string;      // MCP session ID
  user_id?: string;         // WorkOS user ID
  execution_id?: string;    // Dynamic Worker execution ID

  // ─── Event ────────────────
  event: string;            // Dot-notation event name
  message: string;          // Human-readable message

  // ─── Context ──────────────
  [key: string]: unknown;   // Event-specific fields
}
```

**Event name conventions:**

| Event | Level | Context Fields |
|-------|-------|---------------|
| `mcp.request.received` | info | `method`, `tool_name` |
| `mcp.request.completed` | info | `method`, `tool_name`, `duration_ms`, `status` |
| `mcp.request.error` | error | `method`, `tool_name`, `error_code`, `error_message` |
| `auth.jwt.validated` | debug | `user_id`, `org_id` |
| `auth.jwt.invalid` | warn | `reason` |
| `auth.google.refresh` | info | `user_id`, `account_email`, `rotated` |
| `auth.google.refresh_failed` | error | `user_id`, `account_email`, `error` |
| `code.execute.start` | info | `execution_id`, `bindings`, `language`, `code_size_bytes` |
| `code.execute.complete` | info | `execution_id`, `duration_ms`, `cpu_ms`, `api_call_count` |
| `code.execute.error` | error | `execution_id`, `error_name`, `error_message` |
| `code.execute.timeout` | warn | `execution_id`, `timeout_ms` |
| `gateway.egress.allowed` | info | `execution_id`, `hostname`, `method`, `path`, `status`, `latency_ms` |
| `gateway.egress.blocked` | warn | `execution_id`, `hostname`, `method` |
| `automation.scheduled` | info | `automation_id`, `trigger` |
| `automation.completed` | info | `automation_id`, `duration_ms`, `status` |
| `discovery.cache.hit` | debug | `service`, `version` |
| `discovery.cache.miss` | info | `service`, `version` |
| `discovery.fetch.error` | error | `service`, `version`, `url`, `status` |

### 9.2 Workers Logs Configuration

Workers Logs captures all `console.*` output from the Worker. Configuration is done in the Cloudflare Dashboard or via API:

```
Settings → Workers → Logs:
  - Enable: ✅
  - Log level filter: info (production), debug (staging)
  - Retention: 7 days
  - Logpush destination: (optional) → S3, R2, Datadog, Splunk
```

For production, the server SHOULD configure a Logpush destination for long-term retention:

```jsonc
// Logpush job configuration (via Cloudflare API)
{
  "destination_conf": "r2://gws-mcp-logs/production/{DATE}",
  "dataset": "workers_trace_events",
  "filter": {
    "where": {
      "key": "ScriptName",
      "operator": "eq",
      "value": "gws-mcp-server"
    }
  }
}
```

### 9.3 Analytics Engine

Analytics Engine provides low-latency metric storage for dashboards and alerting. Each event is a **data point** with blobs (strings), doubles (numbers), and an index.

**Dataset:** `gws_mcp_events`

**Data point schema:**

```typescript
// Tool call metric
env.ANALYTICS.writeDataPoint({
  blobs: [
    userId,       // blob1: user identity
    toolName,     // blob2: tool name
    status,       // blob3: "success" | "error" | "timeout"
    sessionId,    // blob4: MCP session ID
  ],
  doubles: [
    durationMs,   // double1: execution time
    1,            // double2: call count (always 1, for SUM aggregation)
  ],
  indexes: [toolName],  // index: for fast tool-level queries
});

// Code execution metric
env.ANALYTICS.writeDataPoint({
  blobs: [
    userId,
    executionId,
    status,
    language,
  ],
  doubles: [
    durationMs,
    cpuMs,
    apiCallCount,
    codeSizeBytes,
  ],
  indexes: ["code_execution"],
});
```

**Querying (via Workers Analytics Engine SQL API):**

```sql
-- Top tools by call volume (last 24h)
SELECT blob2 AS tool_name,
       SUM(double2) AS call_count,
       AVG(double1) AS avg_duration_ms
FROM gws_mcp_events
WHERE timestamp > NOW() - INTERVAL '24' HOUR
  AND index1 != 'code_execution'
GROUP BY blob2
ORDER BY call_count DESC
LIMIT 20;

-- Code execution error rate (last hour)
SELECT blob3 AS status,
       COUNT(*) AS count
FROM gws_mcp_events
WHERE timestamp > NOW() - INTERVAL '1' HOUR
  AND index1 = 'code_execution'
GROUP BY blob3;
```

### 9.4 Tail Workers for Dynamic Worker Logs

Dynamic Worker `console.*` output is NOT captured by the parent's Workers Logs. A Tail Worker MUST be attached to every Dynamic Worker execution (see [spec/06-dynamic-workers.md] Section 12.1).

The Tail Worker bridges dynamic worker logs into the parent's structured logging pipeline:

```
Dynamic Worker → console.log("hello")
  │
  ▼ (asynchronous)
Tail Worker (ExecutionTailWorker)
  │
  ├─ Writes to Analytics Engine (for metrics)
  └─ Writes to console.log() (captured by parent's Workers Logs)
```

### 9.5 Health Check Endpoint

The Worker MUST expose a health check endpoint for monitoring:

```typescript
app.get("/health", async (c) => {
  const checks: Record<string, "ok" | "error"> = {};

  // D1 connectivity
  try {
    await c.env.DB.prepare("SELECT 1").first();
    checks.d1 = "ok";
  } catch {
    checks.d1 = "error";
  }

  // KV connectivity
  try {
    await c.env.DISCOVERY_KV.get("health-check-probe");
    checks.kv = "ok";
  } catch {
    checks.kv = "error";
  }

  const allOk = Object.values(checks).every(v => v === "ok");
  return c.json({ status: allOk ? "healthy" : "degraded", checks }, allOk ? 200 : 503);
});
```

### 9.6 Alerting Rules

The following conditions SHOULD trigger alerts (configured via Cloudflare Notifications or a connected monitoring system):

| Condition | Severity | Threshold |
|-----------|----------|-----------|
| Error rate > 5% (5-minute window) | Critical | `error_count / total_count > 0.05` |
| p99 latency > 10s (5-minute window) | Warning | `PERCENTILE(duration_ms, 99) > 10000` |
| Code execution timeout rate > 10% | Warning | `timeout_count / exec_count > 0.10` |
| Google auth refresh failures > 5/min | Critical | Rate of `auth.google.refresh_failed` events |
| Gateway egress blocked > 50/min | Warning | Possible abuse — investigate user |
| D1 health check failure | Critical | `/health` returns `503` |

---

## 10. CI/CD Pipeline

### 10.1 GitHub Actions Workflow

```yaml
name: Deploy GWS MCP Server

on:
  push:
    branches: [main]
    paths:
      - "packages/mcp-server/**"
      - ".github/workflows/deploy-mcp.yml"
  pull_request:
    branches: [main]
    paths:
      - "packages/mcp-server/**"
  workflow_dispatch:
    inputs:
      environment:
        description: "Target environment"
        required: true
        type: choice
        options: [staging, production]

permissions:
  contents: read
  deployments: write
  pull-requests: write

defaults:
  run:
    working-directory: packages/mcp-server

jobs:
  # ─── Lint & Typecheck ─────────────────────────────────────────
  check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: pnpm/action-setup@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
          cache: pnpm
      - run: pnpm install --frozen-lockfile
      - run: pnpm typecheck
      - run: pnpm lint

  # ─── Unit & Integration Tests ──────────────────────────────────
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: pnpm/action-setup@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
          cache: pnpm
      - run: pnpm install --frozen-lockfile
      - run: pnpm test
      - run: pnpm test:integration
        env:
          CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}
          CLOUDFLARE_ACCOUNT_ID: ${{ secrets.CLOUDFLARE_ACCOUNT_ID }}

  # ─── D1 Migrations (Staging) ───────────────────────────────────
  migrate-staging:
    needs: [check, test]
    if: github.ref == 'refs/heads/main' || github.event.inputs.environment == 'staging'
    runs-on: ubuntu-latest
    environment: staging
    steps:
      - uses: actions/checkout@v4
      - uses: pnpm/action-setup@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
          cache: pnpm
      - run: pnpm install --frozen-lockfile
      - run: npx wrangler d1 migrations apply gws-mcp-staging --env staging
        env:
          CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}
          CLOUDFLARE_ACCOUNT_ID: ${{ secrets.CLOUDFLARE_ACCOUNT_ID }}

  # ─── Deploy to Staging ─────────────────────────────────────────
  deploy-staging:
    needs: migrate-staging
    runs-on: ubuntu-latest
    environment: staging
    steps:
      - uses: actions/checkout@v4
      - uses: pnpm/action-setup@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
          cache: pnpm
      - run: pnpm install --frozen-lockfile
      - uses: cloudflare/wrangler-action@v3
        with:
          apiToken: ${{ secrets.CLOUDFLARE_API_TOKEN }}
          accountId: ${{ secrets.CLOUDFLARE_ACCOUNT_ID }}
          command: deploy --env staging
          workingDirectory: packages/mcp-server
          secrets: |
            GOOGLE_CLIENT_ID
            GOOGLE_CLIENT_SECRET
            WORKOS_API_KEY
            WORKOS_CLIENT_SECRET
            CREDENTIAL_ENCRYPTION_KEY
        env:
          GOOGLE_CLIENT_ID: ${{ secrets.GOOGLE_CLIENT_ID }}
          GOOGLE_CLIENT_SECRET: ${{ secrets.GOOGLE_CLIENT_SECRET }}
          WORKOS_API_KEY: ${{ secrets.WORKOS_API_KEY }}
          WORKOS_CLIENT_SECRET: ${{ secrets.WORKOS_CLIENT_SECRET }}
          CREDENTIAL_ENCRYPTION_KEY: ${{ secrets.CREDENTIAL_ENCRYPTION_KEY }}

  # ─── Smoke Test Staging ────────────────────────────────────────
  smoke-test-staging:
    needs: deploy-staging
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - run: |
          # Health check
          curl -sf https://staging-mcp.gws.example.com/health | jq .
          # MCP initialize (unauthenticated → expect 401)
          STATUS=$(curl -s -o /dev/null -w "%{http_code}" \
            -X POST https://staging-mcp.gws.example.com/mcp \
            -H "Content-Type: application/json" \
            -d '{"jsonrpc":"2.0","method":"initialize","id":1,"params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"smoke-test","version":"1.0.0"}}}')
          [ "$STATUS" = "401" ] || exit 1
          echo "Smoke test passed"

  # ─── D1 Migrations (Production) ────────────────────────────────
  migrate-production:
    needs: smoke-test-staging
    if: github.ref == 'refs/heads/main' || github.event.inputs.environment == 'production'
    runs-on: ubuntu-latest
    environment: production
    steps:
      - uses: actions/checkout@v4
      - uses: pnpm/action-setup@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
          cache: pnpm
      - run: pnpm install --frozen-lockfile
      - run: npx wrangler d1 migrations apply gws-mcp --env production
        env:
          CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}
          CLOUDFLARE_ACCOUNT_ID: ${{ secrets.CLOUDFLARE_ACCOUNT_ID }}

  # ─── Deploy to Production ──────────────────────────────────────
  deploy-production:
    needs: migrate-production
    runs-on: ubuntu-latest
    environment: production  # Requires manual approval in GitHub settings
    steps:
      - uses: actions/checkout@v4
      - uses: pnpm/action-setup@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
          cache: pnpm
      - run: pnpm install --frozen-lockfile
      - uses: cloudflare/wrangler-action@v3
        with:
          apiToken: ${{ secrets.CLOUDFLARE_API_TOKEN }}
          accountId: ${{ secrets.CLOUDFLARE_ACCOUNT_ID }}
          command: deploy --env production
          workingDirectory: packages/mcp-server
          secrets: |
            GOOGLE_CLIENT_ID
            GOOGLE_CLIENT_SECRET
            WORKOS_API_KEY
            WORKOS_CLIENT_SECRET
            CREDENTIAL_ENCRYPTION_KEY
        env:
          GOOGLE_CLIENT_ID: ${{ secrets.GOOGLE_CLIENT_ID_PROD }}
          GOOGLE_CLIENT_SECRET: ${{ secrets.GOOGLE_CLIENT_SECRET_PROD }}
          WORKOS_API_KEY: ${{ secrets.WORKOS_API_KEY_PROD }}
          WORKOS_CLIENT_SECRET: ${{ secrets.WORKOS_CLIENT_SECRET_PROD }}
          CREDENTIAL_ENCRYPTION_KEY: ${{ secrets.CREDENTIAL_ENCRYPTION_KEY_PROD }}
```

### 10.2 Pipeline Diagram

```
PR opened
  │
  ├─ check (lint + typecheck)
  ├─ test (unit + integration)     ← parallel
  │
  │  All pass?
  ▼
Merge to main
  │
  ├─ migrate-staging (D1 DDL)
  │
  ├─ deploy-staging
  │
  ├─ smoke-test-staging
  │     │
  │     │  Pass?
  │     ▼
  ├─ migrate-production (D1 DDL)
  │
  ├─ deploy-production             ← requires manual approval
  │
  ▼
Done
```

---

## 11. Environment Promotion Strategy

### 11.1 Environments

| Environment | Domain | Purpose | Approval |
|-------------|--------|---------|----------|
| `preview` | `*.gws-mcp-server-preview.workers.dev` | PR preview deployments | Automatic |
| `staging` | `staging-mcp.gws.example.com` | Pre-production validation | Automatic on merge |
| `production` | `mcp.gws.example.com` | Live traffic | Manual approval required |

### 11.2 Data Isolation

Each environment has **completely separate** bindings:

| Resource | Production | Staging | Preview |
|----------|-----------|---------|---------|
| KV: OAUTH_KV | `gws-oauth-prod` | `gws-oauth-staging` | Wrangler preview namespace |
| KV: DISCOVERY_KV | `gws-discovery-prod` | `gws-discovery-staging` | Wrangler preview namespace |
| KV: USER_CREDENTIALS_KV | `gws-creds-prod` | `gws-creds-staging` | Wrangler preview namespace |
| D1 | `gws-mcp` | `gws-mcp-staging` | Local D1 |
| Secrets | Prod values | Staging values | Dev values |

### 11.3 Promotion Rules

1. **Code**: Identical compiled Worker artifact across all environments. Environment-specific behavior is driven by `ENVIRONMENT` var and binding targets.
2. **Secrets**: Each environment has independent secrets. Production secrets are NEVER used in staging.
3. **D1 migrations**: Applied per-environment before Worker deployment. Migrations MUST succeed before the Worker is updated.
4. **DO migrations**: Applied globally (Wrangler handles this via migration tags). New DO classes become available on next deploy.
5. **Rollback**: Use `wrangler rollback --env production` to revert to the previous Worker version. D1 schema rollbacks require a reverse migration file.

---

## 12. Secrets Management

> **Ownership model.** Production uses `auth_mode=shared_client` by default
> (see `03-multi-account.md §2.3`). The `GOOGLE_CLIENT_ID` /
> `GOOGLE_CLIENT_SECRET` secrets below are operator-managed; **end users never
> provide GCP credentials**. BYO-client deployments populate a separate
> `BYO_GOOGLE_CLIENT_ID` / `BYO_GOOGLE_CLIENT_SECRET` per-tenant secret pair
> through the admin console.

### 12.1 Required Secrets

| Secret | Purpose | Rotation Frequency |
|--------|---------|-------------------|
| `GOOGLE_CLIENT_ID` | Google OAuth app client ID (shared-client mode) | Rarely (on app re-creation) |
| `GOOGLE_CLIENT_SECRET` | Google OAuth app client secret (shared-client mode) | On suspected compromise |
| `WORKOS_API_KEY` | WorkOS API key for user management | Annually or on compromise |
| `WORKOS_CLIENT_SECRET` | WorkOS OAuth client secret | Annually or on compromise |
| `CREDENTIAL_ENCRYPTION_KEY` | Master key for HKDF-derived encryption of Google credentials | On compromise (requires full re-encryption) |

### 12.2 Setting Secrets

```bash
# Per-environment secret management
npx wrangler secret put GOOGLE_CLIENT_ID --env production
npx wrangler secret put GOOGLE_CLIENT_SECRET --env production
npx wrangler secret put WORKOS_API_KEY --env production
npx wrangler secret put WORKOS_CLIENT_SECRET --env production
npx wrangler secret put CREDENTIAL_ENCRYPTION_KEY --env production

# Staging
npx wrangler secret put GOOGLE_CLIENT_ID --env staging
# ... etc
```

### 12.3 Secret Rotation Procedure

**For CREDENTIAL_ENCRYPTION_KEY (master encryption key):**

This is the most sensitive rotation because all stored Google credentials are encrypted with keys derived from it.

```
1. Generate new master key:
   NEW_KEY = crypto.getRandomValues(new Uint8Array(32))

2. Run migration Worker (one-time script):
   For each user in D1 users table:
     For each credential in KV user:{userId}:{email}:
       a. Decrypt with OLD_KEY-derived tenant key
       b. Re-encrypt with NEW_KEY-derived tenant key
       c. Write back to KV

3. Verify migration:
   Spot-check N credentials with NEW_KEY

4. Update secret:
   npx wrangler secret put CREDENTIAL_ENCRYPTION_KEY --env production
   (paste NEW_KEY)

5. Deploy Worker (picks up new secret)
6. Delete OLD_KEY from all records
```

**For Google OAuth secrets:**
Rotation requires creating a new OAuth client in GCP Console, updating the
secrets, and re-authenticating affected users. Existing refresh tokens
continue to work until Google invalidates them. This is an **internal
operator procedure**; end users are never required to perform any Google
Cloud Console action (see `00-overview.md` NG-6).

---

## 13. Conformance Checklist

### 13.1 Core Infrastructure (Phase 1)

- [ ] `wrangler.jsonc` with all Phase 1 bindings (USER_SESSION, DISCOVERY_CACHE, OAUTH_KV, DISCOVERY_KV, USER_CREDENTIALS_KV, DB, RL_MCP_GLOBAL, RL_AUTH_FLOW, ANALYTICS)
- [ ] KV namespaces created per-environment (production, staging)
- [ ] D1 database created per-environment with `0001_initial_schema.sql` applied
- [ ] DO migration tag `v1` deploying `UserSessionDO` and `DiscoveryCacheDO`
- [ ] Rate limiting enforced before business logic on every request
- [ ] Structured logs emitted for all events in Section 9.1
- [ ] Health check endpoint at `/health` returning D1 and KV status
- [ ] GitHub Actions CI pipeline: check → test → deploy-staging → smoke-test → deploy-production
- [ ] All secrets set per-environment via `wrangler secret put`
- [ ] Discovery cache warming cron running every 12 hours

### 13.2 Dynamic Workers Infrastructure (Phase 2)

- [ ] `worker_loaders` binding (`LOADER`) configured
- [ ] `RL_CODE_EXEC` rate limiter configured and enforced
- [ ] Analytics Engine dataset `gws_mcp_events` created
- [ ] Tail Worker integration for Dynamic Worker log capture
- [ ] Code execution metrics flowing to Analytics Engine

### 13.3 Automations Infrastructure (Phase 3)

- [ ] DO migration tag `v2` deploying `UserSupervisorDO`
- [ ] D1 migration `0002_add_automations.sql` applied
- [ ] Cron trigger `*/5 * * * *` configured for automation scheduling
- [ ] Automation execution history tracked in `automation_runs` table
- [ ] Audit log retention cron: purge audit_log > 90 days, archive to R2

### 13.4 Observability

- [ ] Workers Logs enabled for all environments
- [ ] Logpush configured for production (destination: R2 or external)
- [ ] Analytics Engine queries documented for common dashboards
- [ ] Alerting rules configured per Section 9.6
- [ ] Health check monitored by external uptime service

### 13.5 Operational

- [ ] Environment promotion strategy documented and tested
- [ ] Secret rotation procedure documented and tested
- [ ] D1 migration rollback procedure documented
- [ ] DO migration rollback path documented (rename-back or re-deploy previous version)
- [ ] Disaster recovery: KV backup strategy, D1 export procedure

---

## 14. Open Questions

1. **R2 for audit archives**: Should we use R2 for long-term audit log storage, or is an external log aggregator (Datadog, Splunk) preferred?
2. **DO placement hints**: Should we use `locationHints` for the DiscoveryCacheDO to pin it to a specific region for consistency, or let Cloudflare place it near the first caller?
3. **D1 read replicas**: D1 supports read replicas for global read latency. Should we enable this for the `users` and `google_accounts` tables?
4. **Queue-based automation execution**: Instead of the Supervisor DO directly spawning Dynamic Workers, should we use Cloudflare Queues for automation execution? This would give us retry semantics and dead-letter handling for free.
5. **Workers for Platforms**: If we expose this as a multi-tenant SaaS where customers bring their own Google OAuth apps, Workers for Platforms provides per-tenant script isolation. Is this needed?
6. **Hyperdrive**: If we ever move credential storage to an external PostgreSQL database, Cloudflare Hyperdrive provides connection pooling and caching. Worth considering for Phase 4.
