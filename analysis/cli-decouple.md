# CLI Decoupling Plan — GWS MCP Spec

## 1. Exhaustive CLI-reference inventory

| file:line | quoted text | role |
|---|---|---|
| `docs/spec/00-overview.md:22` | "The existing `gws` CLI exploits this to generate its command surface at runtime" | historical context; currently ties product framing to CLI lineage |
| `docs/spec/00-overview.md:54` | "Reuse validation, URL construction, and schema patterns from the existing `gws` Rust CLI as reference implementations." | design source; currently implies the CLI is the normative reference |
| `docs/spec/00-overview.md:60` | "Replacing the `gws` CLI. The CLI continues to serve local, single-user use cases." | product scope; currently positions CLI as a parallel user-facing runtime |
| `docs/spec/00-overview.md:123` | "equivalent to `gws` CLI `+verb` helpers" | composite-tool definition anchored to CLI helper model |
| `docs/spec/00-overview.md:302` | "The Rust CLI (`gws`) remains the reference implementation" | implementation guidance; currently makes CLI the semantic authority |
| `docs/spec/00-overview.md:407-445` | "## 7. Relationship to the `gws` CLI" … "A future hybrid is possible: `gws mcp serve --stdio`" | explicit product/runtime coupling; includes local MCP and stdio runtime path |
| `docs/spec/01-architecture.md:448-474` | "## 6. Interaction with the `gws` CLI" and divergence table (`localhost`, `OS keyring + encrypted file`, `stdout`) | explicit runtime comparison; leaks local-binary mental model into architecture |
| `docs/spec/04-discovery-tools.md:223` | "ported from the existing `services.rs` in the gws CLI" | maintainer provenance; acceptable only as non-runtime note |
| `docs/spec/04-discovery-tools.md:247` | "The `workflow` service from the CLI is omitted" | registry note framed relative to CLI feature set |
| `docs/spec/04-discovery-tools.md:670` | "Composite tools map to the existing `+verb` helper pattern from the gws CLI." | product design anchored to CLI helper semantics |
| `docs/spec/05-execution.md:1003` | "The gws CLI supports Model Armor sanitization of responses." | feature framing via CLI parity rather than server policy |
| `docs/spec/08-security.md:465` | "using the same logic as the `gws` CLI's `encode_path_segment()`" | security requirement pegged to CLI algorithm |
| `docs/spec/08-security.md:553` | "This mirrors the `gws` CLI's `--sanitize` flag behavior." | sanitization semantics pegged to CLI UX |
| `docs/spec/08-security.md:814-823` | "## 9. Security for the `gws` CLI Interaction" | explicit prod/runtime coupling and shared-user warning path |
| `docs/spec/03-multi-account.md:1187` | "gws CLI auth.rs" | maintainer-only source citation |
| `docs/spec/03-multi-account.md:1188` | "gws CLI credential_store.rs" | maintainer-only source citation |

## 2. Classification

| file:line | action | rationale |
|---|---|---|
| `00-overview.md:22` | REPLACE | Keep the discovery-history point, but remove CLI-centered framing. |
| `00-overview.md:54` | REPLACE | The server can inherit semantics from Rust source code without making the CLI a runtime dependency. |
| `00-overview.md:60` | REPLACE | Must say CLI is dev/ops tooling only, not a parallel prod-user path. |
| `00-overview.md:123` | REPLACE | Composite tools should be defined by server behavior, not CLI analogy. |
| `00-overview.md:302` | REPLACE | Keep semantic parity requirement, but cite Rust modules/repo code, not "CLI" as authority. |
| `00-overview.md:407-445` | REMOVE | This whole section reintroduces local/runtime coupling and explicitly proposes stdio product drift. |
| `01-architecture.md:448-474` | REMOVE | Architecture should describe only the remote Worker system, not compare against a local binary. |
| `04-discovery-tools.md:223` | REPLACE | Provenance is fine if rewritten as a maintainer note about repository source files. |
| `04-discovery-tools.md:247` | REPLACE | Say "legacy workflow alias" or "non-Google orchestration feature"; do not center the CLI. |
| `04-discovery-tools.md:670` | REPLACE | Define composite tools directly as server-side orchestrations. |
| `05-execution.md:1003` | REPLACE | Model Armor should be a server-policy question, not CLI parity. |
| `08-security.md:465` | REPLACE | Security spec should define the algorithm inline or cite shared Rust source modules, not the CLI product. |
| `08-security.md:553` | REPLACE | Sanitization behavior should be defined by this spec, not by a CLI flag. |
| `08-security.md:814-823` | REMOVE | Prod security should not discuss CLI interaction or shared-client side effects. |
| `03-multi-account.md:1187` | KEEP | Dev-only source citation is acceptable if explicitly marked non-runtime. |
| `03-multi-account.md:1188` | KEEP | Same as above. |

## 3. Redesigns for REPLACE items

| item | replacement | minimal UX sketch |
|---|---|---|
| CLI origin/history in overview | Server-native wording: discovery docs enable runtime tool generation; prior Rust code is internal implementation prior art only. | MCP client connects to `https://mcp.gws.example.com/mcp`; no mention of local tooling. |
| G-9 / reference-implementation language | "Reuse semantics from the shared Rust codebase as maintainer reference; production runtime is the Cloudflare Worker only." | Maintainer reads repo source during implementation; end user only sees remote MCP endpoint. |
| NG-1 | Explicitly state: "The production MCP server must not depend on a local `gws` install. The CLI is optional maintainer/dev tooling." | User configures remote MCP URL + OAuth; no binary install step. |
| Composite tool definition | Define as server-side orchestrations implemented as MCP tools / Dynamic Worker flows. | LLM calls `gmail_send` or `docs_append_markdown`; Worker orchestrates APIs remotely. |
| Service registry provenance | Replace with internal source provenance note: "Registry values are maintained in-repo in Rust/TS source and copied into this spec as documentation." | Maintainer updates registry in codebase; user never sees or installs CLI. |
| Workflow omission note | Replace with product-language note: "`workflow` is omitted because it is not a Google Discovery API service." | Schema explorer lists only supported Google APIs. |
| Model Armor references | Define sanitization as server-side policy (`env.SANITIZE_*`) or future MCP resource/config, not a CLI flag analogy. | Tenant/admin sets sanitization mode in deployment config; client receives sanitized result or policy error. |
| Encoding/security algorithm refs | Inline the normative algorithm or cite shared Rust module paths as non-runtime references. | Maintainer copies semantics into Worker code; user only experiences correct URL handling. |

## 4. Concrete spec edits

| file:line | current text | proposed rewrite |
|---|---|---|
| `docs/spec/00-overview.md:54` | "Reuse validation, URL construction, and schema patterns from the existing `gws` Rust CLI as reference implementations." | "Reuse validation, URL construction, and schema semantics from the shared Rust codebase as maintainer reference material. These references are non-runtime only; the production MCP server runs entirely in the Cloudflare Worker." |
| `docs/spec/00-overview.md:60` | "Replacing the `gws` CLI. The CLI continues to serve local, single-user use cases." | "Providing a local-binary runtime path for production users. Production access is through the remote MCP endpoint only. The `gws` CLI remains optional maintainer/dev/ops tooling and is not part of the production runtime." |
| `docs/spec/00-overview.md:123` | "equivalent to `gws` CLI `+verb` helpers." | "implementing multi-step orchestration or format translation beyond a single Discovery method." |
| `docs/spec/00-overview.md:302-304` | "The Rust CLI (`gws`) remains the reference implementation for validation logic, URL construction, and Discovery Document parsing. TypeScript equivalents MUST preserve the same semantic behavior." | "Rust source in this repository provides prior-art semantics for validation logic, URL construction, and Discovery Document parsing. TypeScript Worker implementations MUST preserve those semantics without requiring or invoking any local binary at runtime." |
| `docs/spec/00-overview.md:407-445` | Entire "Relationship to the `gws` CLI" section, including the diagram and `gws mcp serve --stdio` paragraph. | **Delete this section in full.** Replace with: `## 7. Runtime Boundary\n\nThe production system is a remote MCP server hosted on Cloudflare Workers and exposed over Streamable HTTP. Production users do not install or run a local binary, stdio bridge, or local daemon. Repository-local Rust and CLI code may be used by maintainers as implementation reference or dev/ops tooling, but they are not part of the production request path.` |
| `docs/spec/01-architecture.md:448-474` | Entire "Interaction with the `gws` CLI" section and divergence table. | **Delete this section in full.** Replace with: `## 6. Runtime Constraints\n\nThe architecture described in this document is the only production runtime: a remote Cloudflare Worker, Durable Objects, KV, D1, R2, and Streamable HTTP transport. No production request depends on a local install, local filesystem cache, OS keyring, stdout transport, or stdio MCP bridge.` |
| `docs/spec/04-discovery-tools.md:223` | "This table is ported from the existing `services.rs` in the gws CLI." | "This table is derived from the repository's maintained service registry source files and is included here as documentation. It does not imply any runtime dependency on local tooling." |
| `docs/spec/04-discovery-tools.md:247` | "The `workflow` service from the CLI is omitted — it is a CLI-specific orchestration feature, not a Google API." | "The `workflow` alias is omitted because it is an orchestration convenience, not a Google Discovery API service." |
| `docs/spec/04-discovery-tools.md:670` | "Composite tools map to the existing `+verb` helper pattern from the gws CLI." | "Composite tools are server-side orchestration tools that combine multiple API operations or perform format translation beyond a single Discovery method." |
| `docs/spec/05-execution.md:1003` | "The gws CLI supports Model Armor sanitization of responses. Should this be a server-side feature (increased latency) or delegated to the MCP client?" | "Should response sanitization be enforced by the Worker before returning results, or exposed as an MCP-client policy choice? Server-side enforcement improves consistency but adds latency and policy complexity." |
| `docs/spec/08-security.md:465` | "using the same logic as the `gws` CLI's `encode_path_segment()`:" | "using the following normative percent-encoding logic:" |
| `docs/spec/08-security.md:553` | "This mirrors the `gws` CLI's `--sanitize` flag behavior." | "This defines the server's optional response-sanitization behavior." |
| `docs/spec/08-security.md:814-823` | Entire "Security for the `gws` CLI Interaction" section. | **Delete this section in full.** If cross-app OAuth revocation matters, move it to a neutral note: `Revoking a Google OAuth grant invalidates refresh tokens issued for the same OAuth client application, regardless of which application path originally obtained them.` |
| `docs/spec/03-multi-account.md:1187-1188` | `gws CLI auth.rs` / `gws CLI credential_store.rs` | `Rust auth implementation (maintainer reference only)` / `Rust credential-store implementation (maintainer reference only)` |

## 5. Hidden couplings

| file:line | hidden coupling | why it leaks CLI/local execution | action |
|---|---|---|---|
| `docs/spec/02-auth.md:260,292,306,325` | `http://localhost` redirect URIs and localhost wildcards | Not a CLI dependency, but it normalizes local-client flows in the same spec as prod runtime and can blur the boundary. | KEEP, but label as **development-only MCP client registration**, not server runtime. |
| `docs/spec/01-architecture.md:669-670` | SDK table includes `stdio transport` and `Both stdio and HTTP` | Not a runtime dependency today, but it preserves a local-transport expansion path inside architecture. | KEEP, but clarify this is SDK capability trivia, not an allowed production transport. |
| `docs/spec/07-infrastructure.md:1223` | Preview environment uses `Local D1` | Dev-only, but can read like local-prod parity. | KEEP, but mark explicitly as preview/developer workflow only. |
| `docs/spec/07-infrastructure.md:1273` | "Run migration Worker (one-time script)" | "script" phrasing invites out-of-band local operational tooling. | REPLACE with remote admin job / migration worker deployment language. |
| `docs/spec/03-multi-account.md:421` | "Open this URL in your browser" | Fine for OAuth, but still user-operated browser bootstrap instead of MCP-native UX. | KEEP; this is normal OAuth bootstrap, not CLI coupling. |
| `docs/spec/00-overview.md:64` | "Building a user-facing web dashboard" is a non-goal | This blocks a clean replacement for operator/bootstrap flows once CLI is removed from prod. | REVISIT: allow minimal account-link/admin web surfaces if needed for OAuth bootstrap or recovery. |
| `docs/spec/00-overview.md:77-79` | Audience includes "Operators" and "Integrators" | Fine, but without a web/admin surface this can regress into CLI-based ops by default. | KEEP, but add explicit remote admin surface expectations elsewhere. |
| `docs/spec/07-infrastructure.md:1113-1116` | `curl` smoke tests against remote endpoint | Safe, but codifies operator-centric terminal workflows. | KEEP; dev/ops only, not part of product/runtime. |

## 6. Risk of leakage

| concept | leakage risk | guardrail |
|---|---|---|
| OAuth bootstrap | Team reintroduces `gws auth login` as the easiest account-link flow. | Add a spec invariant: all production account linking starts from remote MCP-triggered OAuth URLs or a dedicated hosted bootstrap page owned by the Worker. |
| Local MCP transport | `gws mcp serve --stdio` returns as a "temporary" compatibility path. | Add a MUST NOT in overview/architecture: production transport is Streamable HTTP only; stdio is out of scope for this product. |
| Shared algorithm references | Engineers start shelling out to `gws` instead of porting logic. | Add explicit statement: Rust references are source-reading aids only; Worker code MUST NOT invoke external binaries or subprocesses. |
| Admin/recovery workflows | Emergency ops paths drift into CLI-only procedures. | Specify remote admin endpoints/dashboard or documented Wrangler-only ops runbooks for recovery. |
| Composite helpers | New orchestration tools get justified by "it worked in the CLI". | Require every composite tool to justify itself in terms of MCP user value, not parity with legacy helpers. |
| Sanitization | Server policy drifts into "match CLI flag semantics" instead of stable server config. | Define canonical server-side sanitization semantics in spec; ban CLI parity as normative language. |
| Service registry maintenance | Registry continues to be described as copied from the CLI. | Move ownership language to repository source modules or a neutral shared registry artifact. |
| Customer docs | Install instructions creep back in via integrator/operator docs. | Add documentation rule: production setup docs start with remote MCP URL, OAuth, and scopes; never with local install steps. |

## 7. Summary

- Explicit CLI/local-runtime references inventoried: **16**
- Classification totals: **KEEP 2**, **REPLACE 11**, **REMOVE 3**
- Hidden-coupling items flagged: **8**

Top 5 edits by blast radius:
1. **Delete `docs/spec/00-overview.md` §7** (`Relationship to the gws CLI`) and replace it with a strict runtime-boundary section.
2. **Delete `docs/spec/01-architecture.md` §6** (`Interaction with the gws CLI`) so architecture describes only the remote Worker system.
3. **Rewrite `docs/spec/00-overview.md:60`** so the spec states unambiguously that production users do not install `gws` and do not run local MCP bridges.
4. **Delete `docs/spec/08-security.md` §9** (`Security for the gws CLI Interaction`) to remove product-level coupling through shared-client side effects.
5. **Rewrite all remaining CLI analogies** in discovery, execution, and security (`04`, `05`, `08`) into server-native wording and maintainer-only source citations.

Bottom line: the spec is still conceptually too attached to the CLI. Keep Rust source references for maintainers if you want, but strip every sentence that suggests prod users, prod runtime, or prod security behavior depends on `gws`, stdio, localhost tooling, local files, or CLI parity.