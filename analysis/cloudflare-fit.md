# Cloudflare Deployability Audit — GWS MCP Spec

## 1. Primitives used

| Primitive | How the spec uses it | Citations |
|---|---|---|
| Workers | Stateless MCP HTTP entrypoint, auth middleware, routing, health checks | `docs/spec/00-overview.md:39`, `docs/spec/00-overview.md:266`, `docs/spec/01-architecture.md:79-88`, `docs/spec/07-infrastructure.md:14-16` |
| Durable Objects | Per-user session/credential state, per-service discovery coordination, supervisor for automations | `docs/spec/00-overview.md:83`, `docs/spec/00-overview.md:109-112`, `docs/spec/01-architecture.md:184-200`, `docs/spec/07-infrastructure.md:490-616` |
| KV | JWKS cache, OAuth state, discovery cache, user credential storage in some sections | `docs/spec/00-overview.md:105-106`, `docs/spec/01-architecture.md:202-212`, `docs/spec/02-auth.md:504-527`, `docs/spec/03-multi-account.md:139-151`, `docs/spec/07-infrastructure.md:231-327` |
| D1 | Audit logs, tenant/user/account metadata, automations, automation runs | `docs/spec/00-overview.md:156-165`, `docs/spec/01-architecture.md:214-253`, `docs/spec/07-infrastructure.md:332-486` |
| R2 | Temp upload/download staging, audit archive destination | `docs/spec/00-overview.md:165-170`, `docs/spec/01-architecture.md:255-262`, `docs/spec/05-execution.md:506-512`, `docs/spec/07-infrastructure.md:484`, `docs/spec/08-security.md:798-806` |
| Queues | Async audit writes to D1 | `docs/spec/00-overview.md:199-200`, `docs/spec/01-architecture.md:264-270`, `docs/spec/08-security.md:793-799` |
| Rate Limiting bindings | Per-user/global/code-exec/auth throttling | `docs/spec/01-architecture.md:130`, `docs/spec/07-infrastructure.md:127-141`, `docs/spec/07-infrastructure.md:705-762`, `docs/spec/08-security.md:729-740` |
| Worker Loader / Dynamic Workers | Runtime one-shot code execution and cached automation isolates | `docs/spec/00-overview.md:110`, `docs/spec/06-dynamic-workers.md:43`, `docs/spec/06-dynamic-workers.md:84-85`, `docs/spec/06-dynamic-workers.md:634-754`, `docs/spec/07-infrastructure.md:118-121`, `docs/spec/07-infrastructure.md:223` |
| WorkerEntrypoint capability stubs | Scoped RPC surface for Drive/Gmail/Sheets/etc. | `docs/spec/00-overview.md:113`, `docs/spec/06-dynamic-workers.md:44`, `docs/spec/06-dynamic-workers.md:308-517` |
| globalOutbound / egress gateway | Dynamic worker network isolation and token injection | `docs/spec/00-overview.md:113`, `docs/spec/06-dynamic-workers.md:522-626`, `docs/spec/08-security.md:580-666` |
| DO Facets | Per-automation isolated SQLite state | `docs/spec/00-overview.md:112`, `docs/spec/06-dynamic-workers.md:758-845` |
| Cron Triggers | Discovery warming and automation scheduling | `docs/spec/00-overview.md:359`, `docs/spec/04-discovery-tools.md:779-782`, `docs/spec/06-dynamic-workers.md:878-922`, `docs/spec/07-infrastructure.md:152-154`, `docs/spec/07-infrastructure.md:205-209` |
| Analytics Engine | Metrics, execution telemetry, dashboard queries | `docs/spec/03-multi-account.md:1100-1104`, `docs/spec/06-dynamic-workers.md:1079-1117`, `docs/spec/07-infrastructure.md:144-149`, `docs/spec/07-infrastructure.md:863-941` |
| Tail Workers | Capture Dynamic Worker logs | `docs/spec/00-overview.md:345`, `docs/spec/06-dynamic-workers.md:1068-1117`, `docs/spec/07-infrastructure.md:928-941` |
| Workers Logs / Logpush | Structured logs and export | `docs/spec/03-multi-account.md:1100-1104`, `docs/spec/07-infrastructure.md:834-861` |
| Workers for Platforms | Mentioned only as a future/optional multi-tenant isolation path | `docs/spec/07-infrastructure.md:1351` |

## 2. Deployable as-is

- Core MCP-over-HTTP Worker shape is a clean fit: Hono router, JWT middleware, Streamable HTTP, SSE, PRM endpoint, and stateless edge entrypoint all map directly to Workers. `docs/spec/00-overview.md:39`, `docs/spec/01-architecture.md:293-343`, `docs/spec/01-architecture.md:397-431`, `docs/spec/02-auth.md:109-152`
- WorkOS JWT validation with Web Crypto + JWKS caching in KV is a clean Workers pattern. `docs/spec/02-auth.md:479-527`, `docs/spec/02-auth.md:841-865`
- Discovery-doc caching with KV plus a coordinating DO is deployable. `docs/spec/04-discovery-tools.md:732-789`, `docs/spec/07-infrastructure.md:544-612`
- Queue-backed audit writes into D1 are a normal Workers architecture. `docs/spec/00-overview.md:199-200`, `docs/spec/01-architecture.md:264-270`, `docs/spec/08-security.md:793-799`
- R2 staging for large uploads/downloads is a direct fit. `docs/spec/05-execution.md:506-512`, `docs/spec/05-execution.md:560-560`
- Environment separation, routes, secrets, and GitHub Actions-based Wrangler deploys are deployable with routine setup. `docs/spec/07-infrastructure.md:172-199`, `docs/spec/07-infrastructure.md:990-1232`, `docs/spec/07-infrastructure.md:1241-1287`

## 3. Friction points

- **CPU time limits**: the spec allows Dynamic Worker execution up to 30s and also a 60s retry budget for upstream calls. On Workers, CPU is capped per invocation, and waiting/backoff or long-running orchestration is a bad fit. Dynamic code + retries + pagination can exceed practical Worker budgets quickly. Move long retries/schedules to Queues/DO alarms/workflows, not a single request path. `docs/spec/06-dynamic-workers.md:33`, `docs/spec/06-dynamic-workers.md:176-183`, `docs/spec/06-dynamic-workers.md:1035`, `docs/spec/05-execution.md:859`, `docs/spec/05-execution.md:874`, `docs/spec/08-security.md:690-699`
- **Subrequest fan-out**: spec examples explicitly target hundreds of row operations and auto-pagination up to 100 pages; Dynamic Workers are bounded by per-invocation subrequest quotas. Any code-mode script that fans out across many Google calls can hit Worker subrequest ceilings fast. `docs/spec/06-dynamic-workers.md:14-16`, `docs/spec/05-execution.md:596-641`, `docs/spec/08-security.md:693-699`
- **Bundle size**: runtime TypeScript bundling in the parent Worker via `@cloudflare/worker-bundler`, plus MCP SDK, Hono, auth, discovery parsing, and Dynamic Worker support, is likely to stress Workers’ compressed bundle limits. The spec never budgets the parent bundle. `docs/spec/06-dynamic-workers.md:158`, `docs/spec/06-dynamic-workers.md:736-754`, `docs/spec/07-infrastructure.md:63`, `docs/spec/01-architecture.md:662-673`
- **WebSocket hibernation + inbound WS auth**: the spec talks about WebSocket hibernation for an SSE-based transport, but SSE is not WebSocket, and the shown config omits the required `websocket_hibernation` flag while claiming it. This is internally inconsistent and not deployable as written. `docs/spec/00-overview.md:63`, `docs/spec/01-architecture.md:427-431`, `docs/spec/07-infrastructure.md:518-539`
- **Crypto primitives**: the spec mostly uses Web Crypto correctly, but it still enables `nodejs_compat` broadly and references Node-vs-Workers crypto shims. Any implementation that drifts into `node:crypto` APIs will fail or bloat the bundle; the spec should ban Node crypto explicitly for secrets/JWT/encryption paths. `docs/spec/01-architecture.md:595`, `docs/spec/01-architecture.md:666-671`, `docs/spec/02-auth.md:841-865`, `docs/spec/03-multi-account.md:734-779`
- **Filesystem / process APIs unavailable**: runtime bundling/import-resolution is specified as if the parent Worker can behave like a build tool. Workers have no local filesystem or subprocess model, so arbitrary npm/TS resolution is much narrower than this text implies. `docs/spec/06-dynamic-workers.md:736-754`, `docs/spec/01-architecture.md:470-472`
- **OAuth redirect URIs require stable hostnames**: Google account linking hardcodes a public callback on the deployed MCP host. That works for prod/staging, but not for ephemeral preview deployments unless every preview has a registered redirect URI. The spec defines preview but does not solve Google OAuth callback registration there. `docs/spec/03-multi-account.md:245`, `docs/spec/03-multi-account.md:356-357`, `docs/spec/07-infrastructure.md:172-191`, `docs/spec/02-auth.md:260`, `docs/spec/02-auth.md:292-306`
- **Discovery-doc caching across regions / cold starts**: the spec claims sub-millisecond cold starts and also relies on global KV plus region-placed DOs for consistency. KV is eventually consistent and DO placement is per-first-request, so cross-region refresh behavior and first-hit latency are materially rougher than implied. `docs/spec/00-overview.md:34`, `docs/spec/04-discovery-tools.md:779-789`, `docs/spec/07-infrastructure.md:544-612`, `docs/spec/07-infrastructure.md:695`, `docs/spec/01-architecture.md:550`, `docs/spec/07-infrastructure.md:1348`
- **Dynamic code exec is the biggest mismatch**: `env.LOADER`, runtime `load()/get()`, facets, and per-request arbitrary code bundling are not a normal general-availability Workers deployment shape. Realistic mappings are: (a) prebuilt/versioned worker artifacts, (b) Workflows/Queues invoking fixed handlers, or (c) Workers for Platforms per-tenant scripts. Arbitrary user code compiled and launched from the request path is redesign territory, not “deploy as-is.” `docs/spec/00-overview.md:110`, `docs/spec/06-dynamic-workers.md:84-85`, `docs/spec/06-dynamic-workers.md:634-754`, `docs/spec/07-infrastructure.md:119-121`, `docs/spec/07-infrastructure.md:1351`

## 4. Wrong assumptions

- "sub-millisecond cold starts" is marketing, not an architecture guarantee, especially with Hono, MCP SDK, auth, discovery logic, and optional runtime bundling. `docs/spec/00-overview.md:34`
- The spec assumes one can do build-step work inside the Worker request path (`@cloudflare/worker-bundler` at runtime) without addressing bundle/runtime cost or module-resolution limits. `docs/spec/06-dynamic-workers.md:736-754`
- `03-multi-account` assumes KV is the credential store of record, while `00/01/08` assume SessionAgent DO SQLite. That is a fundamental storage-model conflict, not an implementation detail. `docs/spec/03-multi-account.md:139-151`, `docs/spec/01-architecture.md:211-212`, `docs/spec/08-security.md:414-427`
- The hibernation section assumes WebSocket hibernation applies to long-lived SSE transport and claims a flag requirement while showing a config that omits it. `docs/spec/01-architecture.md:427-431`, `docs/spec/07-infrastructure.md:536-539`
- The spec assumes discovery warming can hide all cold-start effects while also acknowledging stale/miss fallback to Google origin and cross-PoP placement. `docs/spec/04-discovery-tools.md:779-789`, `docs/spec/07-infrastructure.md:544-612`
- Automation scheduling SQL uses `schedule_interval(schedule)` as if D1/SQLite provides cron semantics. That is not a real D1 primitive. `docs/spec/06-dynamic-workers.md:885-895`
- `HttpGateway` allowlist prose oscillates between explicit hosts and `*.googleapis.com`, which weakens the security model and blurs what Workers egress policy is actually enforced. `docs/spec/06-dynamic-workers.md:184`, `docs/spec/06-dynamic-workers.md:626`, `docs/spec/08-security.md:602-606`

## 5. Missing pieces

- No authoritative `wrangler.toml/jsonc` for **all** phases in one place: `01` has one binding set, `07` has another, and names differ (`SESSION_AGENT` vs `USER_SESSION`, `AUDIT_DB` vs `DB`). `docs/spec/01-architecture.md:589-650`, `docs/spec/07-infrastructure.md:53-199`
- No single full bindings matrix for production/staging/preview, including Queue consumer, R2 bucket for audit archive, Tail Worker binding names, and all Dynamic Worker classes. `docs/spec/07-infrastructure.md:216-227`, `docs/spec/07-infrastructure.md:1329-1331`
- Secret names are inconsistent (`MASTER_ENCRYPTION_KEY`, `CREDENTIAL_ENCRYPTION_KEY`, `MASTER_KEY`), which is risky for deployment automation. `docs/spec/01-architecture.md:650`, `docs/spec/03-multi-account.md:696`, `docs/spec/07-infrastructure.md:1241-1256`, `docs/spec/08-security.md:434`
- Custom domains/route rules exist for prod/staging, but preview domain strategy is incomplete and OAuth callback/domain registration for preview is missing. `docs/spec/07-infrastructure.md:172-199`
- Preview/staging environment behavior for Google OAuth and WorkOS resource URLs is underspecified. `docs/spec/03-multi-account.md:245`, `docs/spec/07-infrastructure.md:1209-1232`
- Zero-downtime deploy and rollback are only partially covered: Worker rollback exists, but D1/DO/schema rollback sequencing is not operationally complete. `docs/spec/07-infrastructure.md:1230-1232`, `docs/spec/07-infrastructure.md:1339-1340`
- No Rate Limit binding for per-service Google API throttling beyond examples; no clear namespace strategy if precise global quotas are required. `docs/spec/07-infrastructure.md:760-762`, `docs/spec/05-execution.md:793-824`
- Edge caching policy for discovery responses and well-known auth metadata is not specified beyond KV; no CDN cache headers strategy. `docs/spec/04-discovery-tools.md:732-789`, `docs/spec/02-auth.md:109-152`
- Observability names are incomplete: Analytics Engine dataset exists, but no dataset schema contract/versioning; Workers Logs/Logpush are suggested, not bound to concrete jobs; Tail Worker deployment wiring is not specified. `docs/spec/07-infrastructure.md:144-149`, `docs/spec/07-infrastructure.md:846-861`, `docs/spec/07-infrastructure.md:928-941`
- CI/CD is GitHub Actions + Wrangler deploy, but there is no verified flow for Worker Loader/Dynamic Worker rollout, secret promotion, or environment-specific OAuth callback validation. `docs/spec/07-infrastructure.md:990-1171`
- JWT verification in Workers is described with Web Crypto, but the spec is silent on the concrete JWKS/JWT library choice and cache strategy standardization for WorkOS/Clerk/Auth0-style providers. `docs/spec/02-auth.md:504-527`, `docs/spec/02-auth.md:841-865`

## 6. Top 10 concrete spec edits

1. `docs/spec/00-overview.md:34`
   - Current: "Runs at the edge with sub-millisecond cold starts, strong per-user isolation, and no long-running infrastructure to manage."
   - Proposed rewrite: "Runs on Cloudflare Workers with low cold-start overhead, strong per-user isolation, and no user-managed servers. Cold-start and first-hit latency depend on bundle size, cache state, and region placement; the design MUST tolerate cache misses and cross-region variation."

2. `docs/spec/03-multi-account.md:139-151`
   - Current: "### 4.1 KV Namespace: `gws-credentials`\nAll credential and account data lives in a single KV namespace."
   - Proposed rewrite: "### 4.1 Credential storage\nCredential secrets MUST have a single source of truth. For Cloudflare deployment, the source of truth MUST be the per-user Durable Object SQLite store described in `01-architecture.md`; KV MAY be used only for short-lived locks or cache entries, not primary credential persistence."

3. `docs/spec/07-infrastructure.md:536-539`
   - Current: "**Hibernation:** The DO SHOULD support WebSocket Hibernation for long-lived SSE connections. This requires the `websocket_hibernation` compatibility flag:\n`\"compatibility_flags\": [\"nodejs_compat\"]`"
   - Proposed rewrite: "**Hibernation:** SSE does not use WebSocket hibernation. If the transport remains SSE-only, remove WebSocket hibernation requirements entirely. If WebSockets are introduced later, add `websocket_hibernation` explicitly and document inbound auth, resume semantics, and backpressure behavior for that transport."

4. `docs/spec/06-dynamic-workers.md:736-754`
   - Current: "The `@cloudflare/worker-bundler` package runs at runtime in the parent Worker. It strips type annotations and resolves imports."
   - Proposed rewrite: "Arbitrary runtime bundling inside the request path MUST NOT be required for production deployment. User code MUST either (a) be restricted to plain JavaScript with no external imports, or (b) be precompiled out of band before execution. If runtime code isolation is required, define a Workers for Platforms or prebuilt-script model instead of assuming general in-request bundling."

5. `docs/spec/06-dynamic-workers.md:634-666`
   - Current: "For `google_workspace_execute_code` calls, the server uses `env.LOADER.load()` — a fresh isolate per execution:"
   - Proposed rewrite: "For `google_workspace_execute_code`, the production design MUST specify one of two supported execution models: (1) prebuilt worker artifacts addressed by versioned IDs, or (2) a Workers for Platforms tenant-script model. The spec MUST NOT assume arbitrary `env.LOADER.load()` of user-authored source code is available in standard Workers deployments."

6. `docs/spec/06-dynamic-workers.md:878-895`
   - Current: "AND (last_run_at IS NULL OR\n             datetime(last_run_at, schedule_interval(schedule)) <= datetime('now'))"
   - Proposed rewrite: "The scheduler MUST NOT rely on SQL cron helpers that D1 does not provide. Store `next_run_at` as a concrete timestamp, recompute it in application code after each run, and query `WHERE next_run_at <= datetime('now')`."

7. `docs/spec/07-infrastructure.md:63-199`
   - Current: mixed binding names across sections and environments.
   - Proposed rewrite: "Binding names MUST be canonical and reused across all documents. Adopt one production set only: `SESSION_AGENT`, `DISCOVERY_CACHE`, `USER_SUPERVISOR`, `OAUTH_KV`, `DISCOVERY_KV`, `CREDENTIALS_KV`, `DB`, `AUDIT_QUEUE`, `TEMP_FILES`, `LOADER`, `RL_MCP_GLOBAL`, `RL_CODE_EXEC`, `RL_AUTH_FLOW`, `ANALYTICS`. Remove alternative names from other spec documents."

8. `docs/spec/03-multi-account.md:245` and `docs/spec/07-infrastructure.md:172-191`
   - Current: callback uses a public host, but preview env has no callback strategy.
   - Proposed rewrite: "Google OAuth redirect URIs MUST be defined only for stable production and staging hosts. Preview deployments MUST disable Google account-linking flows unless a dedicated preview callback broker is configured. The spec MUST list the exact callback URLs to register with Google for each enabled environment."

9. `docs/spec/04-discovery-tools.md:779-789`
   - Current: "Worker startup ... SHOULD fetch all registered Discovery documents concurrently via `Promise.allSettled()`"
   - Proposed rewrite: "Startup MUST NOT depend on fetching every Discovery document. The server SHOULD lazily hydrate documents per service and MAY prewarm a small hot set via cron. All request paths MUST tolerate cache misses, eventual consistency in KV, and cross-region DO placement."

10. `docs/spec/07-infrastructure.md:1232`
   - Current: "Use `wrangler rollback --env production` to revert to the previous Worker version. D1 schema rollbacks require a reverse migration file."
   - Proposed rewrite: "Rollback MUST be defined as a coordinated procedure: (1) deploy-compatible schema first, (2) switch Worker traffic, (3) keep DO/class migrations forward-compatible, and (4) treat `wrangler rollback` as code-only rollback unless an explicit reverse D1 migration and DO compatibility plan exists."

## 7. Verdict

DEPLOYABLE-WITH-REDESIGN

Phase 1 is broadly deployable on Cloudflare with ordinary changes: Worker + Hono transport, JWT verification, KV/DO discovery cache, D1/Queues audit logging, and R2 staging all fit the platform well. The blockers are concentrated in the Phase 2/3 execution model and a few internal spec contradictions: arbitrary runtime Dynamic Worker code loading/bundling is not a safe “standard Workers” assumption, storage-of-record for credentials conflicts between docs, scheduler SQL assumes nonexistent D1 features, and the hibernation story is wrong for SSE. Fix those, narrow code execution to a real Cloudflare-supported model, and the design becomes credible.