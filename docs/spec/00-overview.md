# GWS MCP Server — System Overview

| Field    | Value                                             |
|----------|---------------------------------------------------|
| Status   | **Draft**                                         |
| Version  | 0.1.0                                             |
| Date     | 2026-04-16                                        |
| Authors  | (Architecture Team)                               |
| Tracking | `spec/00-overview.md`                             |

> **Notation.** This specification uses RFC 2119 keywords: **MUST**, **MUST NOT**,
> **SHOULD**, **SHOULD NOT**, and **MAY**. Definitions appear in **§1.6 Glossary**.

---

## 1. Introduction

### 1.1 Problem Statement

Google Workspace exposes over 200 API methods across 18+ services. Each service
publishes a machine-readable **Discovery Document** describing every resource,
method, parameter, and schema. Existing internal implementations already use
this pattern to generate API surfaces at runtime — no code generation, no
per-API crates.

AI agents (Claude, Cursor, GPT, Codex) increasingly need programmatic access to
Google Workspace data. The Model Context Protocol (MCP) is the emerging standard
for tool-use between AI hosts and external services. Today, there is no
MCP-native server that:

1. Dynamically derives its tool surface from Discovery Documents (avoiding
   hand-maintained tool definitions that drift from the API).
2. Supports multi-tenant, multi-account credential isolation so that many users
   can safely connect their Google Workspace accounts to a single hosted server.
3. Runs at the edge with sub-millisecond cold starts, strong per-user isolation,
   and no long-running infrastructure to manage.
4. Provides a secure execution environment where AI-generated code can operate
   on Google Workspace data without direct access to user credentials.

This specification defines such a system: a Cloudflare Worker-hosted MCP server
for Google Workspace.

### 1.2 Goals

| ID   | Goal                                                                          |
|------|-------------------------------------------------------------------------------|
| G-1  | Expose Google Workspace APIs as MCP tools derived from Discovery Documents.   |
| G-2  | Support multi-tenant operation: many users, each with one or more Google accounts, sharing a single deployment. |
| G-3  | Authenticate MCP clients via OAuth 2.1 (WorkOS AuthKit) with PKCE + CIMD.    |
| G-4  | Encrypt all stored Google credentials with per-tenant derived keys.           |
| G-5  | Run entirely on Cloudflare's edge platform (Workers, Durable Objects, KV, D1, R2). |
| G-6  | Provide a Dynamic Worker execution environment for AI-generated code that interacts with Google APIs through capability-scoped stubs (Phase 2). |
| G-7  | Support user-defined saved automations with per-user isolated storage (Phase 3). |
| G-8  | Maintain conformance with the MCP specification (protocol version `2025-11-25` or later). |
| G-9  | Define validation, URL construction, and schema patterns normatively in this spec tree; existing compatibility fixtures serve as reference implementations. |
| G-10 | Operate in **zero-gcloud** mode by default: end users never create GCP projects, enable APIs, or configure OAuth clients. A single hosted OAuth client (`auth_mode=shared_client`) backs the default flow; BYO-client mode is an explicit enterprise opt-in. |
| G-11 | Provide a first-class **hosted web onboarding + admin console** (sign-in, Google account linking, host setup, audit, recovery). Self-serve host wiring MUST complete in ≤4 minutes for an individual user. |

### 1.3 Non-Goals

| ID    | Non-Goal                                                                      |
|-------|-------------------------------------------------------------------------------|
| NG-1  | Replacing local tooling. Any local tools are optional and out of scope for this hosted server specification. |
| NG-2  | Implementing Google Admin SDK features that require domain-wide delegation. Workspace admin tooling is out of scope for v1; an optional `service_account_dwd` enterprise mode MAY be added later. |
| NG-3  | Providing a general-purpose code sandbox. Dynamic Workers execute only Google Workspace operations, not arbitrary internet-facing code. |
| NG-4  | Supporting MCP transports other than Streamable HTTP (stdio, WebSocket-only). Per G-11 / §7.2 the only end-user transport is remote Streamable HTTP with OAuth-at-transport. |
| NG-5  | Running the Rust MCP SDK (RMCP) on Cloudflare Workers. The TypeScript SDK has first-class Workers support; see §4.3 for rationale. |
| NG-6  | Requiring end users to install a local CLI, run `gcloud`, open the Google Cloud Console, or paste bearer tokens into their MCP host. All such flows are operator- or developer-only and are explicitly severed from production user onboarding. |

### 1.4 Audience

This specification targets three audiences:

- **Implementors** building the server, its tools, and its infrastructure.
- **Operators** deploying and configuring the server in production.
- **Integrators** connecting MCP clients (Claude Desktop, Cursor, VS Code) to the server.

### 1.5 Design Principles

| Principle                          | Description                                                                                                                                                                          |
|------------------------------------|--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| **Discovery-driven**               | The tool surface is generated from Google Discovery Documents at runtime. Adding a new API means registering one entry in the service registry — zero new tool code.                 |
| **Capability-based security**      | Dynamic Workers receive only the capabilities they need (typed RPC stubs), never raw credentials or unrestricted network access. Secure by construction, not by restriction.         |
| **Structural tenant isolation**    | Tenant identity is extracted server-side from verified JWTs. KV key prefixes, per-tenant encryption keys, and Durable Object addressing make cross-tenant access structurally impossible. |
| **Progressive tool exposure**      | Curated high-value tools are always visible. The full Discovery-driven catalog is available on demand via a meta-tool. This respects LLM context window limits while preserving coverage. |
| **Stateless edge, stateful core**  | The Worker entry point is a pure router. All mutable state lives in Durable Objects with single-writer consistency guarantees.                                                        |
| **Defense in depth**               | Every trust boundary — transport, auth, credential storage, dynamic execution, egress — has independent controls. Compromise of one layer does not cascade.                          |

### 1.6 Glossary

Terms are defined here and used consistently across all specification documents.

| Term                        | Definition                                                                                                                                                     |
|-----------------------------|----------------------------------------------------------------------------------------------------------------------------------------------------------------|
| **MCP**                     | Model Context Protocol — the JSON-RPC-based protocol for tool-use between AI hosts and external services.                                                      |
| **MCP Client**              | An AI host application (Claude Desktop, Cursor, VS Code, custom agent) that connects to an MCP server via Streamable HTTP.                                    |
| **MCP Server**              | This system. A remote MCP-compliant server exposing Google Workspace tools.                                                                                    |
| **MCP Session**             | A logical connection between one MCP Client and the MCP Server, identified by `mcp-session-id`. Sessions are stateful within a Durable Object.                |
| **Tool**                    | An MCP tool — a named, schema-typed callable operation that the server exposes and the client (or its LLM) can invoke.                                         |
| **Discovery Document**      | A Google-published JSON document (per API service + version) describing every resource, method, parameter, and schema for that API. Fetched from `googleapis.com/discovery/v1/apis/`. |
| **Service**                 | A Google Workspace API identified by name and version (e.g., `drive/v3`, `gmail/v1`). Corresponds to one Discovery Document.                                   |
| **Resource**                | A RESTful resource within a Service (e.g., `files`, `messages`, `events`). Resources contain methods.                                                          |
| **Method**                  | A single API operation on a resource (e.g., `files.list`, `messages.send`). Methods map to MCP tools.                                                          |
| **Tenant**                  | A WorkOS-authenticated user identity (`sub` claim in the JWT). The unit of isolation for credentials, state, and billing.                                       |
| **Tenant ID**               | The `sub` claim from a verified WorkOS JWT. Format: `user_<ULID>`. Used to derive encryption keys and address Durable Objects.                                 |
| **Google Account**          | A Google identity (email address) linked to a Tenant. A single Tenant MAY link multiple Google Accounts.                                                       |
| **Active Account**          | The Google Account used for a given tool call. Resolved from explicit parameter → default account → sole account.                                              |
| **Credential Record**       | An encrypted blob in KV containing `{client_id, client_secret, refresh_token, scopes, email}` for one Google Account belonging to one Tenant.                  |
| **Master Key**              | A 256-bit secret stored as a Cloudflare Worker secret. Used as the root key for HKDF-based per-tenant key derivation. Never stored in KV or D1.               |
| **Tenant Key**              | A 256-bit AES key derived via HKDF from the Master Key and the Tenant ID. Used to encrypt/decrypt that Tenant's Credential Records.                           |
| **Worker**                  | A Cloudflare Worker — a V8 isolate running JavaScript/TypeScript at the edge. The MCP Server's stateless entry point.                                          |
| **Durable Object (DO)**     | A Cloudflare Durable Object — a named, addressable, single-threaded actor with embedded SQLite storage. Used for per-user session state and credential management. |
| **Dynamic Worker**          | A child V8 isolate spawned at runtime by a parent Worker via `env.LOADER.load()` or `env.LOADER.get()`. Used for AI-generated code execution (Phase 2).       |
| **Capability Stub**         | A typed RPC binding passed to a Dynamic Worker via `ctx.exports.<Class>()`. Provides scoped access to a specific API without exposing credentials.             |
| **Facet**                   | A Durable Object sub-instance with its own isolated SQLite database, created via `this.ctx.facets.get()`. Used for per-user automation state (Phase 3).        |
| **Egress Gateway**          | A `WorkerEntrypoint` subclass set as `globalOutbound` on a Dynamic Worker. Intercepts all outbound `fetch()` and `connect()` calls for audit and restriction.  |
| **AuthKit**                 | WorkOS AuthKit — the managed OAuth 2.1 authorization server used for MCP client authentication.                                                                |
| **PRM**                     | Protected Resource Metadata (RFC 9728) — a JSON document at `/.well-known/oauth-protected-resource` that tells MCP clients where to authenticate.              |
| **CIMD**                    | Client ID Metadata Document — an HTTPS URL-as-client-ID pattern (draft-ietf-oauth-client-id-metadata-document) for MCP client registration without DCR.        |
| **DCR**                     | Dynamic Client Registration (RFC 7591) — fallback client registration for older MCP clients that don't support CIMD.                                           |
| **PKCE**                    | Proof Key for Code Exchange (RFC 7636) — mandatory S256 challenge/verifier for all authorization code flows.                                                   |
| **Streamable HTTP**         | The MCP transport protocol over HTTP POST (JSON-RPC requests), GET (SSE streams), and DELETE (session termination).                                            |
| **SSE**                     | Server-Sent Events — the streaming mechanism used by Streamable HTTP for server-initiated messages.                                                            |
| **Curated Tool**            | A Tier 1 tool with hand-written description and optimized schema, always visible in `tools/list`.                                                              |
| **Dynamic Tool**            | A Tier 2 tool generated from a Discovery Document method, returned by the `google_workspace_discover` meta-tool.                                               |
| **Composite Tool**          | A Tier 3 tool implementing multi-step orchestration (e.g., Markdown → Docs JSON) that spans multiple API calls.                                              |
| **Meta-Tool**               | The `google_workspace_discover` tool — searches the Discovery catalog and returns tool definitions for methods not in the curated set.                          |
| **Code Mode**               | Phase 2 execution mode: an LLM writes a JavaScript script that runs in a Dynamic Worker with capability stubs, replacing many sequential tool calls.           |
| **Automation**              | Phase 3 feature: a user-saved script + schedule stored in a DO Facet, executed periodically via Dynamic Workers.                                               |

---

## 2. System Overview

### 2.1 Architecture Diagram

```
┌───────────────────────────────────────────────────────────────────────┐
│                     MCP Clients (Claude, Cursor, etc.)                │
│                                                                       │
│               Streamable HTTP (POST/GET/DELETE /mcp)                  │
└──────────────────────────────┬────────────────────────────────────────┘
                               │
                ┌──────────────▼──────────────┐
                │                             │
                │    Cloudflare Worker         │    ← Stateless Edge
                │    (Hono + MCP Transport)    │
                │                             │
                │  ┌───────────────────────┐  │
                │  │ Auth Middleware        │  │    ← JWT validation (WorkOS JWKS)
                │  │ Rate Limiting          │  │    ← Per-tenant limits
                │  │ Request Router         │  │    ← /mcp, /auth/callback, /.well-known
                │  └───────────┬───────────┘  │
                └──────────────┼──────────────┘
                               │
          ┌────────────────────┼────────────────────┐
          │                    │                    │
 ┌────────▼─────────┐  ┌──────▼──────┐  ┌──────────▼──────────┐
 │ SessionAgent DO   │  │ Discovery   │  │   D1 Database        │
 │ (one per Tenant)  │  │ Cache DO    │  │   (audit/analytics)  │
 │                   │  │ (one per    │  │                      │
 │ • Google creds    │  │  API svc)   │  │  • tool_calls        │
 │   (encrypted)     │  │             │  │  • auth_events       │
 │ • MCP session     │  │ • Parsed    │  │  • tenants           │
 │ • Account prefs   │  │   Discovery │  └──────────────────────┘
 │ • Token refresh   │  │ • Tool defs │
 └────────┬──────────┘  │ • Schema    │      ┌──────────────┐
          │             │   index     │      │ R2 Bucket    │
          │             └──────┬──────┘      │ (temp files) │
          │                    │             │              │
          ▼                    ▼             │ • Uploads    │
 ┌─────────────────────────────────────┐    │ • Downloads  │
 │        Google Workspace APIs        │    │ • 1hr TTL    │
 │  (Drive, Gmail, Calendar, Sheets…)  │    └──────────────┘
 └─────────────────────────────────────┘

                  Phase 2 Addition:
          ┌───────────────────────────┐
          │     Dynamic Worker        │
          │   (sandboxed V8 isolate)  │
          │                           │
          │  env.DRIVE.listFiles()    │ ← Capability stubs
          │  env.GMAIL.send()         │ ← No raw credentials
          │  globalOutbound: Gateway  │ ← Network restriction
          └───────────────────────────┘
```

### 2.2 End-to-End Request Flow (Simplified)

A typical tool call traverses these layers:

```
1. MCP Client  ──POST /mcp──▶  Worker
2. Worker      ──verify JWT──▶  WorkOS JWKS (cached in KV)
3. Worker      ──extract tenant_id──▶  Route to SessionAgent DO
4. SessionAgent  ──resolve account──▶  Decrypt Google credentials
5. SessionAgent  ──fetch tool def──▶   DiscoveryCache DO (if dynamic tool)
6. SessionAgent  ──build URL + params──▶  Google API (with Bearer token)
7. Google API  ──response──▶  SessionAgent  ──format──▶  Worker  ──MCP result──▶  Client
```

Audit log entries are written asynchronously via Cloudflare Queues to D1, never
blocking the hot path.

---

## 3. Document Map

This specification is organized as a set of interlinked documents. Each document
is self-contained for its topic but cross-references others by section number.

```
┌──────────────────────────────────────────────────────────────────┐
│                                                                  │
│   00-overview.md  ◄── You are here                               │
│   (Problem, goals, glossary, principles, phases)                 │
│                                                                  │
│   01-architecture.md                                             │
│   (Components, primitives, layers, deployment, request flow)     │
│        │                                                         │
│        ├──▶ 02-auth.md                                           │
│        │    (WorkOS OAuth 2.1, PRM, CIMD, JWT validation)        │
│        │                                                         │
│        ├──▶ 03-multi-account.md                                  │
│        │    (Account linking, credential storage, switching)     │
│        │                                                         │
│        ├──▶ 04-discovery-tools.md                                │
│        │    (Discovery parsing, tool generation, tiered exposure) │
│        │                                                         │
│        ├──▶ 05-execution.md                                      │
│        │    (URL construction, validation, HTTP execution)       │
│        │                                                         │
│        ├──▶ 06-dynamic-workers.md                                │
│        │    (Code Mode, capabilities, facets — Phase 2+3)        │
│        │                                                         │
│        ├──▶ 07-infrastructure.md                                 │
│        │    (KV, D1, R2, Queues, CI/CD, wrangler config)         │
│        │                                                         │
│        └──▶ 08-security.md                                       │
│             (Threat model, encryption, isolation, audit)          │
│                                                                  │
└──────────────────────────────────────────────────────────────────┘
```

### 3.1 Document Dependency Matrix

| Document               | Depends On               | Depended On By                        |
|------------------------|--------------------------|---------------------------------------|
| `00-overview`          | —                        | All                                   |
| `01-architecture`      | `00-overview`            | `02` through `08`                     |
| `02-auth`              | `00`, `01`               | `03`, `08`                            |
| `03-multi-account`     | `00`, `01`, `02`         | `05`, `06`, `08`                      |
| `04-discovery-tools`   | `00`, `01`               | `05`, `06`                            |
| `05-execution`         | `00`, `01`, `03`, `04`   | `06`                                  |
| `06-dynamic-workers`   | `00`, `01`, `03`, `04`, `05` | `08`                              |
| `07-infrastructure`    | `00`, `01`               | `08`                                  |
| `08-security`          | `00`, `01`, `02`, `03`, `06`, `07` | —                             |

---

## 4. Technology Decisions

### 4.1 Platform: Cloudflare Workers

The server runs on Cloudflare's edge platform. The following primitives are used:

| Primitive         | Role in This System                                                        | Spec Reference   |
|-------------------|----------------------------------------------------------------------------|------------------|
| Workers           | Stateless HTTP entry point, request routing, auth middleware               | `01-architecture §2` |
| Durable Objects   | Per-tenant session state, per-API Discovery cache                          | `01-architecture §3` |
| KV                | JWKS cache, OAuth state tokens, Discovery doc fast-path cache              | `07-infrastructure §2` |
| D1                | Audit logs, tenant metadata, cross-tenant analytics                        | `07-infrastructure §3` |
| R2                | Temporary file staging for uploads/downloads exceeding memory limits       | `07-infrastructure §4` |
| Queues            | Async audit log writes (decouple from request hot path)                    | `07-infrastructure §5` |
| Rate Limiting     | Per-tenant, per-tool abuse prevention                                      | `08-security §6`   |
| Dynamic Workers   | AI code execution sandbox with capability-based bindings (Phase 2)         | `06-dynamic-workers` |
| DO Facets         | Per-user automation storage with isolated SQLite (Phase 3)                 | `06-dynamic-workers §5` |

### 4.2 Protocol: MCP over Streamable HTTP

The server implements MCP protocol version `2025-11-25` or later, using the
Streamable HTTP transport:

- **POST `/mcp`** — JSON-RPC requests and notifications.
- **GET `/mcp`** — Server-Sent Events stream for server-initiated messages.
- **DELETE `/mcp`** — Session termination.

Session management uses the `mcp-session-id` header. The server operates in
**stateful mode** with `sessionIdGenerator` producing UUIDs.

### 4.3 Language: TypeScript (not Rust)

The MCP server is implemented in TypeScript using the official
`@modelcontextprotocol/server` SDK (v2.x). Rationale:

| Factor                    | TypeScript SDK                                  | Rust SDK (RMCP)                                  |
|---------------------------|-------------------------------------------------|--------------------------------------------------|
| Workers compatibility     | First-class (`workerd` shims, Hono middleware)  | Not supported (tokio, axum, hyper incompatible)  |
| MCP conformance           | Tier 1 (~100%)                                  | 87.5% server, 80% client                        |
| OAuth/CIMD integration    | Built-in helpers                                | Client-focused, manual server-side               |
| Durable Objects access    | Native JS API                                   | Requires WASM bridge (unsupported)               |
| Developer velocity        | Fast iteration, no compile step                 | Slower, stronger type guarantees                 |
| JSON Schema validation    | `@cfworker/json-schema` (no `eval`)             | `schemars` (not applicable on Workers)           |

This specification, together with its compatibility fixture suite, is the
normative reference for validation logic, URL construction, and Discovery
Document parsing. All implementations — TypeScript, Rust, or otherwise — MUST
produce identical results for the published golden I/O vectors.

### 4.4 Authentication: WorkOS AuthKit

WorkOS AuthKit serves as the OAuth 2.1 Authorization Server for MCP client
authentication. See `02-auth.md` for the full specification.

---

## 5. Phased Delivery Plan

### 5.1 Phase 1 — Standard MCP Tools

**Scope:** A fully functional MCP server with curated and Discovery-driven tools,
multi-tenant authentication, and multi-account credential management.

| Milestone         | Deliverable                                                          | Spec Docs          |
|-------------------|----------------------------------------------------------------------|---------------------|
| Foundation        | Worker scaffolding, Hono routing, MCP transport, health checks       | `01`, `07`          |
| Discovery Cache   | DiscoveryCache DO, fetch/parse/cache, tool definition generation     | `04`                |
| Tool Execution    | URL construction, parameter validation, HTTP execution, response formatting | `05`          |
| Authentication    | WorkOS OAuth 2.1, PRM endpoint, JWT validation, JWKS caching        | `02`                |
| Multi-Account     | Google OAuth consent flow, credential encryption, account switching  | `03`                |
| Curated Tools     | Tier 1 hand-written tools for Drive, Gmail, Calendar, Sheets        | `04`                |
| Meta-Tool         | `google_workspace_discover` for Tier 2 on-demand tools              | `04`                |
| Composite Tools   | Tier 3 orchestration tools (send email, upload file, write doc)     | `04`, `05`          |
| Audit Logging     | D1 schema, Queue-based async writes, auth event logging             | `07`, `08`          |
| Security Hardening| Input validation, rate limiting, credential isolation tests         | `08`                |

**Conformance Profile:** Core (see §6.1).

### 5.2 Phase 2 — Code Mode (Dynamic Workers)

**Scope:** AI agents can write JavaScript code that executes in a sandboxed
Dynamic Worker with capability-scoped access to Google APIs.

| Milestone              | Deliverable                                                      | Spec Docs          |
|------------------------|------------------------------------------------------------------|---------------------|
| Capability Stubs       | Per-service `WorkerEntrypoint` classes (DriveAPI, GmailAPI, etc.)| `06 §2`            |
| Egress Gateway         | `HttpGateway` restricting outbound to `*.googleapis.com`          | `06 §3`            |
| Code Mode Tool         | `google_workspace_execute_code` MCP tool                         | `06 §4`            |
| Observability          | Tail Workers for Dynamic Worker logs                             | `06 §6`, `07`      |
| Bundler Integration    | `@cloudflare/worker-bundler` for TypeScript/npm in dynamic code  | `06 §4`            |

**Conformance Profile:** Extended (see §6.2).

### 5.3 Phase 3 — User Automations

**Scope:** Users save reusable scripts with schedules. Scripts execute via
Dynamic Workers with per-user isolated storage in DO Facets.

| Milestone              | Deliverable                                                      | Spec Docs          |
|------------------------|------------------------------------------------------------------|---------------------|
| Automation CRUD        | MCP tools for create/list/update/delete automations              | `06 §5`            |
| Facet Storage          | Per-automation isolated SQLite via DO Facets                     | `06 §5`            |
| Scheduled Execution    | Cron Triggers invoking saved automations                         | `06 §5`, `07`      |
| Execution History      | Run logs, status tracking, error reporting                       | `06 §6`, `07`      |

**Conformance Profile:** Full (see §6.3).

---

## 6. Conformance Profiles

Implementations MAY target any of three conformance profiles. Each profile
includes all requirements of the profiles below it.

### 6.1 Core Conformance (Phase 1)

An implementation achieving Core Conformance MUST:

1. Serve MCP protocol version `2025-11-25` or later over Streamable HTTP.
2. Implement `tools/list` returning at least one Curated Tool per registered Service.
3. Implement `tools/call` for all listed tools with correct Google API execution.
4. Authenticate MCP clients via OAuth 2.1 with WorkOS AuthKit (PRM + CIMD + PKCE).
5. Support multi-account Google credential management (link, list, switch, disconnect).
6. Encrypt all stored Google credentials with per-tenant derived keys (HKDF + AES-256-GCM).
7. Validate all tool inputs against Discovery Document schemas before API execution.
8. Encode user-supplied values in URL path segments via percent-encoding.
9. Log all tool calls and auth events to an audit store.
10. Enforce per-tenant rate limits.

### 6.2 Extended Conformance (Phase 2)

An implementation achieving Extended Conformance MUST additionally:

1. Support the `google_workspace_execute_code` tool.
2. Execute AI-generated code in Dynamic Workers with capability stubs.
3. Restrict Dynamic Worker egress to `*.googleapis.com` via an Egress Gateway.
4. Inject Google credentials via capability stubs, never exposing tokens to dynamic code.
5. Capture Dynamic Worker logs via Tail Workers.

### 6.3 Full Conformance (Phase 3)

An implementation achieving Full Conformance MUST additionally:

1. Support automation CRUD tools (create, list, update, delete).
2. Store automation scripts in DO Facets with per-user storage isolation.
3. Execute automations on schedule via Cron Triggers.
4. Record execution history per automation.

---

## 7. Product Surfaces & Compatibility Guarantees

### 7.1 Hosted surfaces

The production deployment exposes three public surfaces:

| Surface | URL pattern (canonical example) | Audience | Role |
|---|---|---|---|
| Marketing + onboarding site | `https://gws-mcp.example.com/` | Prospective users | Sign-up, Google account linking, host setup instructions |
| Admin console | `https://gws-mcp.example.com/app/` | Authenticated users, org admins | Connections, scopes, audit log, policy, recovery |
| MCP transport | `https://mcp.gws-mcp.example.com/mcp` | MCP hosts (Claude, Cursor, ChatGPT) | Remote Streamable HTTP + OAuth-at-transport |

### 7.2 End-user transport

The only supported production transport for MCP hosts is **remote Streamable
HTTP** with OAuth 2.1 bearer tokens attached by the host. End users MUST NOT
be required to install a local CLI, run a stdio proxy, or paste bearer tokens
into their host configuration (see NG-6).

### 7.3 Onboarding targets

| Persona | Time from landing page to first successful tool call |
|---|---|
| Individual user | ≤ 4 minutes |
| Small-team admin (per teammate, after workspace setup) | ≤ 4 minutes |
| Enterprise admin (governance review + pilot user) | ≤ 45 minutes |

### 7.4 Compatibility fixture suite

Algorithmic parity across implementations is guaranteed by a shared fixture
set, **not** by any local tool. The spec tree is normative for:

- URL construction from Discovery path templates (see `05-execution §2`).
- Percent-encoding of path segments (see `05-execution §2.3`).
- Resource name validation (see `08-security §5`).
- Discovery Document parsing and method enumeration (see `04-discovery-tools §2`).
- OAuth flow state machine (see `03-multi-account §5`).
- Credential encryption envelope (see `03-multi-account §7`).

Any implementation — TypeScript, Rust, or otherwise — MUST pass the golden
I/O fixtures published alongside this spec.

---

## 8. Open Questions

| ID   | Question                                                                     | Owner     | Status |
|------|-----------------------------------------------------------------------------|-----------|--------|
| OQ-1 | Tool naming convention: `drive_files_list` vs `google_drive_list_files`? Needs LLM A/B testing. | Design    | Open   |
| OQ-2 | Billing model: per-tool-call, per-tenant flat rate, or usage tiers?         | Business  | Open   |
| OQ-3 | Should `notifications/tools/list_changed` fire when a Discovery doc refreshes with schema changes? | Protocol  | Open   |
| OQ-4 | MCP Apps (interactive UI) for file pickers, calendar views — Phase 2 or later? | Design    | Open   |
| OQ-5 | Workspace Events push notifications as MCP Resources with subscriptions?    | Design    | Open   |
| OQ-6 | Maximum number of Google Accounts per Tenant?                               | Security  | Open   |

---

## Revision History

| Version | Date       | Changes         |
|---------|------------|-----------------|
| 0.1.0   | 2026-04-16 | Initial draft   |
