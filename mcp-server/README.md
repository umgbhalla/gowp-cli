# gws-mcp

Google Workspace MCP server on Cloudflare Workers.

> **Status:** alpha scaffold. Implements the plumbing; business logic is
> filled in by parallel worker agents per `../analysis/synthesis.md`.

## Quick start (local dev)

```bash
# 0. From repo root, make sure submodules are initialized.
git submodule update --init --recursive

# 1. Install deps.
cd mcp-server
pnpm install

# 2. Bootstrap local secrets + local D1.
./scripts/bootstrap-local.sh && pnpm dev
```

`.dev.vars.example` contains prompt-free fake local values. `bootstrap-local.sh`
copies it to `.dev.vars` when missing, replaces the placeholder
`CREDENTIAL_ENCRYPTION_KEY`, creates the local D1 database if needed, and
applies migrations.

Wrangler uses deterministic placeholder resource IDs locally. Replace every
`00000000000000000000000000000000` in [`wrangler.jsonc`](./wrangler.jsonc)
with real Cloudflare resource IDs before `wrangler deploy`.

### Smoke checks

```bash
# GET /healthz → 200 {"status":"ok",...}
curl -i http://localhost:8787/healthz

# GET /version → 200 {"version":"0.1.0-alpha.0",...}
curl -i http://localhost:8787/version

# GET /.well-known/oauth-protected-resource → 200 protected resource metadata
curl -i http://localhost:8787/.well-known/oauth-protected-resource

# POST /mcp without bearer → 401 + WWW-Authenticate
curl -i -X POST http://localhost:8787/mcp \
  -H "Content-Type: application/json" \
  -d '{}'

# POST /mcp with dev bearer in ENVIRONMENT=dev → 200 JSON-RPC success envelope
curl -i -X POST http://localhost:8787/mcp \
  -H "Authorization: Bearer dev:USR01:TNT01:alice@example.com" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","method":"initialize","id":1}'
```

## Architecture

```
┌─────────────────┐     HTTPS + Bearer JWT     ┌─────────────────────────────┐
│ MCP host        │ ─────────────────────────▶ │ Cloudflare Worker           │
│ (Claude/Cursor/ │                            │ (this package)              │
│  ChatGPT)       │ ◀───── JSON-RPC / SSE ──── │                             │
└─────────────────┘                            │  ┌───────────────────────┐  │
                                               │  │ Hono router           │  │
                                               │  │  /mcp, /auth, /       │  │
                                               │  └──────────┬────────────┘  │
                                               │             ▼               │
                                               │  ┌───────────────────────┐  │
                                               │  │ SessionAgent DO       │  │
                                               │  │ (per-user, SQLite)    │  │
                                               │  │  - MCP session state  │  │
                                               │  │  - encrypted Google   │  │
                                               │  │    refresh tokens     │  │
                                               │  └──────────┬────────────┘  │
                                               │             ▼               │
                                               │  KV: Discovery cache, JWKS  │
                                               │  D1: tenants/users/accounts │
                                               │  R2: temp files             │
                                               └─────────────────────────────┘
                                                             │
                                                             ▼
                                                       Google APIs
                                                       (Drive, Gmail,
                                                        Calendar, …)
```

## Directory map

```
mcp-server/
├── wrangler.jsonc          Cloudflare Worker config + bindings
├── package.json            pnpm/npm scripts
├── tsconfig.json
├── .env.example            secret names (copy to .dev.vars)
├── migrations/             D1 SQL migrations
│   └── 0001_init.sql
├── public/                 static assets (served via ASSETS binding)
└── src/
    ├── index.ts            Worker entry, Hono router, DO re-export
    ├── env.d.ts            typed bindings
    ├── lib/                errors, logger, ids
    ├── mcp/
    │   ├── transport.ts    /mcp mount
    │   ├── server.ts       DO dispatcher
    │   └── tools/          tier 1/2/3 tool definitions
    ├── auth/
    │   ├── routes.ts       /.well-known/*, /auth/*
    │   ├── mcp_oauth.ts    OAuth-at-MCP-transport (bearer verification)
    │   └── google.ts       Google OAuth 2.0 client
    ├── discovery/
    │   ├── services.ts     service registry
    │   └── fetcher.ts      Discovery doc fetch + KV cache
    ├── storage/
    │   ├── session_do.ts   SessionAgent Durable Object
    │   └── crypto.ts       AES-GCM envelope for refresh tokens
    └── onboarding/
        └── routes.ts       landing + admin console
```

## Worker ownership map

| Vertical                 | Files                                                       |
|--------------------------|-------------------------------------------------------------|
| infra                    | `wrangler.jsonc`, `migrations/`, `.env.example`, this README |
| mcp-core                 | `src/index.ts`, `src/mcp/`, `src/storage/session_do.ts`     |
| auth                     | `src/auth/`, `src/storage/crypto.ts`                        |
| discovery+tools          | `src/discovery/`, `src/mcp/tools/`                          |
| onboarding UI            | `src/onboarding/`, `public/`                                |

## Spec cross-references

- `../docs/spec/00-overview.md` — product overview
- `../docs/spec/01-architecture.md` — component diagram, request router
- `../docs/spec/02-auth.md` — MCP-transport OAuth
- `../docs/spec/03-multi-account.md` — accounts + DO model
- `../docs/spec/04-discovery-tools.md` — Discovery → tools
- `../docs/spec/05-execution.md` — request execution
- `../docs/spec/07-infrastructure.md` — Cloudflare bindings
- `../docs/spec/08-security.md` — threat model + crypto
- `../analysis/synthesis.md` — authoritative edit plan for this build
