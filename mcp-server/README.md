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

# 2. Local secrets.
cp .env.example .dev.vars
# Fill in GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, CREDENTIAL_ENCRYPTION_KEY,
# WORKOS_API_KEY, WORKOS_COOKIE_PASSWORD.
# Generate the encryption key: openssl rand -hex 32

# 3. Initialize local D1.
pnpm wrangler d1 create gws_mcp --local
pnpm db:migrate:local

# 4. Run.
pnpm dev          # http://localhost:8787
```

### Smoke checks

```bash
# Plumbing.
curl http://localhost:8787/healthz
curl http://localhost:8787/version
curl http://localhost:8787/.well-known/oauth-protected-resource

# MCP auth rejection (no bearer).
curl -i -X POST http://localhost:8787/mcp -d '{}'

# MCP dev bearer (only when ENVIRONMENT=dev).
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
