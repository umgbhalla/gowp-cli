# Spec Update Synthesis — Prod MCP Server on Cloudflare

**Branch:** `mcp-server-prod-cloudflare`
**Date:** 2026-04-21
**Sources:** `analysis/cli-decouple.md`, `analysis/cloudflare-fit.md`, `analysis/gcloud-decouple.md`, `analysis/prod-onboarding.md`

---

## 1. Product-direction decisions (spec-level)

These are the load-bearing calls that cascade through every other edit.

| # | Decision | Impact |
|---|---|---|
| D1 | **Drop non-goal NG-5 "no user-facing web dashboard".** Replace with an explicit goal: hosted web onboarding + admin console. | 00-overview §1.3, §2, §5 |
| D2 | **Make the `gws` CLI non-normative.** No prod user flow depends on it. Remove all "Relationship to the `gws` CLI" sections and the hybrid `gws mcp serve --stdio` promise. | 00 §7, 01 §6, 08 §9 |
| D3 | **Replace "Rust CLI is the reference implementation" with "spec + compatibility fixtures are the reference."** Algorithms are normative in this document tree; Rust code becomes one consumer. | 00 §4.3, 03 §refs, 04 §2/§6, 05 §open-questions, 08 §5/§7 |
| D4 | **Adopt Option A (single shared OAuth client, zero-gcloud) as prod default.** BYO client is an explicit enterprise opt-in (`auth_mode=byo_client`). Service-account DWD and Marketplace are separate future modes. | 00 §1.2, 03 §1, 03 §4.3, 07 §secrets |
| D5 | **Remote Streamable HTTP is the only client transport; OAuth-at-MCP-transport is the only end-user auth path.** No local stdio, no pasted bearer tokens. | 00 §4.2, 02, onboarding section |
| D6 | **Per-user Durable Object is the authority for Google credentials and session state.** Resolve the KV-vs-DO-SQLite conflict in favor of DO SQLite as source of truth; KV only as cache. | 03 §4, 07 §2/§3 |
| D7 | **All Phase 2/3 features require the paid Workers plan.** Free-plan friction is called out explicitly. | 06, 07 |

---

## 2. CLI coupling — exact edits (from `cli-decouple.md`)

### 2.1 Remove dedicated CLI-relationship sections

| File | Lines | Action |
|---|---|---|
| `docs/spec/00-overview.md` | 407–445 (Section 7) | **Delete.** Replace with short "§7 Compatibility Guarantees" block. |
| `docs/spec/01-architecture.md` | 448–470 (Section 6) | **Delete.** Replace with short "§6 Compatibility Sources" block. |
| `docs/spec/08-security.md` | 814–823 (Section 9) | **Delete.** Replace with "§9 OAuth Client Reuse Risk" block. |

Replacement text for 00 §7:

> ## 7. Compatibility Guarantees
>
> The server defines canonical behavior via normative algorithms and golden test
> vectors for URL construction, path encoding, schema validation, and Discovery
> parsing. Implementations MUST pass the same fixture set regardless of
> language or runtime. See `docs/spec/appendix-algorithm-compat.md` (future).

Replacement text for 01 §6:

> ## 6. Compatibility Sources
>
> This architecture is defined by protocol and behavior contracts, not by any
> local tool. Algorithmic parity is enforced by shared fixtures for Discovery
> parsing, URL rendering, validation, and auth/session semantics.

Replacement text for 08 §9:

> ## 9. OAuth Client Reuse Risk
>
> If multiple deployments or applications share the same Google OAuth client
> credentials, token revocation in one application may affect others.
> Production deployments SHOULD use dedicated OAuth clients per environment
> and per product surface. Shared-client mode is the default for the hosted
> `gws-mcp` service; `auth_mode=byo_client` deployments MUST use their own
> client.

### 2.2 Replace "gws CLI" provenance text

| Ref | Current (approx) | Replace with |
|---|---|---|
| 00:22 | "The existing `gws` CLI exploits this to generate" | "Existing internal implementations already use this pattern to generate API surfaces at runtime" |
| 00:54 | "existing `gws` Rust CLI as reference implementations" | "existing compatibility algorithms and test vectors as reference implementations" |
| 00:60 (NG-1) | "Replacing the `gws` CLI. The CLI continues to serve local, single-user use cases." | "Replacing local tooling. Any local tools are optional and out of scope for this hosted server specification." |
| 00:123 (glossary Composite Tool) | "equivalent to `gws` CLI `+verb` helpers" | "composite orchestration tools spanning multiple API calls" |
| 00:302 | "The Rust CLI (`gws`) remains the reference implementation for validation logic…" | "The compatibility test suite remains the reference for validation logic, URL construction, and Discovery parsing." |
| 03:1187 | "gws CLI auth.rs" | "Compatibility fixture: oauth-flow-v1.json" |
| 03:1188 | "gws CLI credential_store.rs" | "Compatibility fixture: credential-encryption-v1.json" |
| 04:223 | "ported from … gws CLI" | "defined normatively in this specification" |
| 04:247 | "`workflow` service from the CLI is omitted — it is a CLI-specific orchestration feature…" | "`workflow` is omitted because it is not a Google Discovery API service" |
| 04:670 | "existing `+verb` helper pattern from the gws CLI" | "composite orchestration pattern for multi-step workflows" |
| 05:1003 | "The gws CLI supports Model Armor sanitization…" | "Model Armor sanitization can be enforced server-side; evaluate latency/security tradeoffs" |
| 08:465 | "same logic as the `gws` CLI's `encode_path_segment()`" | "the canonical path-segment encoding algorithm defined in this spec" |
| 08:553 | "mirrors the `gws` CLI's `--sanitize` flag behavior" | "follows the server's sanitization policy controls (`SANITIZE_TEMPLATE`, `SANITIZE_MODE`)" |

**Kept as-is:** all `wrangler` operator commands, localhost OAuth dev allowances, SDK stdio capability notes.

---

## 3. gcloud decoupling — exact edits (from `gcloud-decouple.md`)

### 3.1 New auth-mode contract (00-overview + 03-multi-account)

Add explicit `auth_mode` enum to the spec:

- `shared_client` (default, prod) — end users never touch GCP.
- `byo_client` (opt-in, enterprise) — tenant brings its own OAuth client.
- `service_account_dwd` (admin-only, future) — out of scope for v1.

### 3.2 Concrete edits

| File:line | Current | Proposed |
|---|---|---|
| `03-multi-account.md:228–229` | "OAuth client is shared per deployment" (no mode contract) | Define `auth_mode` explicitly and reference shared-client as default |
| `03-multi-account.md:245, 353–357` | Single redirect URI example | Add callback-strategy section for shared vs BYO modes |
| `05-execution.md:458` | `x-goog-user-project` header used whenever configured | Only emit `x-goog-user-project` in `quota_mode=tenant_project`; default `shared_project` |
| `05-execution.md:718` | `"API not enabled. Enable it at: {enable_url}"` returned to caller | Return user-safe message + opaque incident code; log enable URL server-side |
| `05-execution.md:729–734` | Extract & surface enable URL to user | Keep extraction for operator telemetry; never instruct end users to use GCP Console |
| `07-infrastructure.md:1242–1243` | Lists Google client ID/secret secrets without ownership model | "Production default uses operator-managed shared OAuth client secrets; end users never provide GCP credentials." |
| `07-infrastructure.md:1291–1292` | Rotation requires GCP Console steps (implicitly baseline) | Clarify: internal operator procedure only; end users never perform GCP Console actions |
| `00-overview.md:61` (NG-2) | DWD out of scope in v1 | Keep non-goal; add explicit future "enterprise mode" reference |

### 3.3 Quota risk mitigations (new subsection in 05-execution or 07-infrastructure)

1. Hierarchical limiter: tenant → user → API → method.
2. Per-tenant quota budgets with hard caps + adaptive backoff.
3. Per-API circuit breakers + graceful degradation.
4. Project sharding strategy for hot APIs.
5. Quota burn-rate telemetry + alerting.
6. Enterprise escape hatch: `quota_mode=tenant_project` attribution.

---

## 4. Cloudflare-fit fixes (from `cloudflare-fit.md`)

Top 10 updates, prioritized:

| # | File (approx) | Problem | Fix |
|---|---|---|---|
| 1 | scheduling SQL (03 or 06) | References non-existent `schedule_interval()` function | Replace with persisted `next_run_at` column + app-side scheduler |
| 2 | token-refresh pseudocode | Uses `sleep(2000)` (non-Worker) | Replace with DO-serialized refresh (single-writer lock in SessionAgent DO) |
| 3 | 07 canonical config | Missing `AUDIT_QUEUE` producer/consumer + DLQ | Add Queue binding in canonical `wrangler.jsonc` block |
| 4 | 07 canonical config | Missing `TEMP_FILES` R2 binding | Add R2 binding + lifecycle rule + presigned-URL TTL policy |
| 5 | 07 wrangler config | Missing WebSocket hibernation compat flag | Add required compat-flag checklist |
| 6 | 06, 07 | No plan requirement called out | Declare Phase 2/3 require paid plan; gate free-plan features |
| 7 | 07 CI | No bundle-size gate | Add CI gate (1 MB free / 10 MB paid) |
| 8 | Multiple | No subrequest-budget discussion | Add plan-aware subrequest accounting + runtime guard |
| 9 | 06 egress | Inconsistent wildcard vs explicit hostname allowlist | Normalize to explicit hostname allowlist (`*.googleapis.com`, `accounts.google.com`, `oauth2.googleapis.com`) |
| 10 | 03 vs 07 | Credential store split between KV and DO SQLite | Declare DO SQLite as source of truth; KV = cache only; add migration appendix |

---

## 5. Prod onboarding (from `prod-onboarding.md`)

### 5.1 New hosted surface (product-level change)

Add to `00-overview.md`:

- Web onboarding app at `https://gws-mcp.example.com/` (marketing + sign-up + host setup).
- Admin console at `https://gws-mcp.example.com/app/` (connections, audit, policy).
- MCP transport at `https://mcp.gws-mcp.example.com/mcp`.

### 5.2 Target times-to-first-call

| Persona | TTF-API-call |
|---|---|
| Individual | 2.5–4 min |
| Small-team admin | 5–10 min; then 2.5–4 min per teammate |
| Enterprise admin | 20–45 min (governance dominates) |

### 5.3 New admin-console surfaces (tracked in 00 or new doc)

Connections, Workspace policy, Tool tiers, Audit log, User management, Recovery UX — listed in `analysis/prod-onboarding.md §6`.

---

## 6. Execution order

Apply in this order to minimize rebase churn:

1. **00-overview.md**: flip NG-5, rewrite line 22/54/60/123/302, replace §7 with Compatibility Guarantees, add hosted-onboarding section.
2. **01-architecture.md**: replace §6 with Compatibility Sources; sanity-check binding tables; add paid-plan note.
3. **02-auth.md**: add explicit dev-vs-prod callout for localhost redirect allowances; call out OAuth-at-MCP-transport as the only end-user auth path.
4. **03-multi-account.md**: add `auth_mode` contract (shared_client / byo_client); rename two gws-source provenance refs; mark DO SQLite as source of truth.
5. **04-discovery-tools.md**: 3 provenance replacements.
6. **05-execution.md**: `quota_mode` contract; user-safe error for API-not-enabled; Model Armor rewording.
7. **06-dynamic-workers.md**: egress allowlist normalization; paid-plan gate note.
8. **07-infrastructure.md**: add Queue+R2 bindings to canonical config; compat-flag list; bundle-size CI gate; clarify secret ownership.
9. **08-security.md**: replace §9 with OAuth Client Reuse Risk; rename two gws-source provenance refs.

Commit once per file with a conventional-commits message; one final commit for the new analysis artifacts.
