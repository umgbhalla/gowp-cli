# Zero-gcloud Onboarding Plan — GWS MCP Spec

## 1. GCP/gcloud dependency inventory

Current state: the spec already leans toward a **platform-owned shared Google OAuth client**, not per-end-user BYO credentials. But it still leaves production onboarding underspecified, stores deployment client secrets in per-user credential blobs, and never explicitly commits to a zero-gcloud product path. The inventory below calls out every place where a real GCP/Google Cloud setup burden still exists.

| file:line | quoted text | what the user would have to do in GCP today |
|---|---|---|
| `docs/spec/03-multi-account.md:228-229` | "`client_id` ... Google OAuth client ID (shared per deployment)." / "`client_secret` ... Google OAuth client secret (shared per deployment)." | **End user:** none if we truly own the app. **Platform operator today:** create a GCP project, configure OAuth consent screen, create a Web OAuth client, keep the secret, and register redirect URIs. |
| `docs/spec/03-multi-account.md:245` | `"redirect_uri": "https://gws-mcp.example.com/oauth/google/callback"` | **Platform operator today:** add exact redirect URIs in the Google OAuth client. |
| `docs/spec/03-multi-account.md:280-289` | `client_id=...& redirect_uri=...& ... access_type=offline& prompt=consent` | **Platform operator today:** provision the Google OAuth client and make sure the callback URL is allowed. |
| `docs/spec/03-multi-account.md:316-319` | `POST oauth2.googleapis.com/token ... client_id, client_secret` | **Platform operator today:** store a Google OAuth client secret in Workers secrets. |
| `docs/spec/03-multi-account.md:356-357` | `client_id: GOOGLE_CLIENT_ID // Worker secret` | **Platform operator today:** inject `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` into deployment config. |
| `docs/spec/03-multi-account.md:403-404` | "Defaults to standard set if omitted." | **Platform operator today:** if the standard set includes sensitive/restricted scopes, complete OAuth app verification and possibly restricted-scope review/security assessment before production use. |
| `docs/spec/02-auth.md:744-756` | Default scopes include `drive`, `spreadsheets`, `gmail.modify`, `calendar`, `documents`, `presentations`, `tasks` | **Platform operator today:** request high-privilege Workspace scopes up front; this likely triggers sensitive/restricted scope review. No end-user GCP step, but strong platform compliance burden. |
| `docs/spec/08-security.md:281-282` | "All Google OAuth credentials (refresh tokens, client secrets) MUST be encrypted before storage." | **Platform operator today:** maintain a long-lived Google OAuth client secret and protect it like production credentials. |
| `docs/spec/08-security.md:417-428` | SQL schema stores `client_id` and encrypted `client_secret` per account | **Platform operator today:** duplicate deployment-scoped client configuration into every linked account record. This is unnecessary coupling and complicates rotation. |
| `docs/spec/08-security.md:817-825` | "the same Google OAuth application (client ID/secret) MAY be used by both [MCP and CLI]" | **End user today:** revoking one shared app can affect another client. **Platform operator:** must reason about app-sharing blast radius and user messaging. |
| `docs/spec/00-overview.md:105` | "Credential Record ... `{client_id, client_secret, refresh_token, scopes, email}`" | **Platform/operator today:** the spec bakes deployment OAuth client material into user credential records instead of treating the client as server configuration. |
| `docs/spec/00-overview.md:326` | "Multi-Account | Google OAuth consent flow, credential encryption, account switching" | **Platform operator today:** must own the Google OAuth app, consent screen, and API enablement, but the overview never states that this is product-managed and zero-gcloud for end users. |
| `docs/spec/00-overview.md:61` | "Implementing Google Admin SDK features that require domain-wide delegation ... out of scope for v1." | **Enterprise admin today, if they need Admin SDK automation:** create service accounts and configure domain-wide delegation manually. |
| `docs/spec/03-multi-account.md:47` | "This spec does NOT support Google service accounts per user" | **Enterprise admin today:** no admin-only zero-touch path is specified; any DWD path would require separate manual GCP setup outside the spec. |

Bottom line: the spec does **not** require each end user to create a GCP project or OAuth client, but it also does **not** explicitly productize the hosted, shared-client path. The remaining burden is pushed onto the operator, and the spec is silent on the required Google verification/compliance work that makes that path usable in production.

## 2. Options to eliminate gcloud

Relevant Google policy / platform references:
- OAuth app verification requirements: https://support.google.com/cloud/answer/13464321?hl=en
- Sensitive scope verification: https://developers.google.com/identity/protocols/oauth2/production-readiness/sensitive-scope-verification
- Restricted scope verification: https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification
- Google Workspace Marketplace review requirements: https://developers.google.com/workspace/marketplace/about-app-review
- Domain-wide delegation admin setup: https://support.google.com/a/answer/162106?hl=en
- Service accounts for server-to-server auth: https://developers.google.com/identity/protocols/oauth2/service-account
- Quota project docs (`x-goog-user-project` context): https://cloud.google.com/docs/quotas/set-quota-project
- CASA / App Defense Alliance: https://appdefensealliance.dev/casa

### Option matrix

| Option | what it buys | what it costs us | which APIs it covers | quota attribution model | Google verification / brand-review requirements | rough timeline |
|---|---|---|---|---|---|---|
| **A: Shared OAuth client** owned by gws-mcp | True zero-gcloud onboarding for normal users. One hosted auth flow. Best UX. Works with MCP hosts and a small onboarding site. | We own the GCP project, OAuth consent screen, scopes, quota exhaustion risk, abuse handling, revocations, compliance, support burden. | All user-delegated Google Workspace APIs we request scopes for. Best for Drive/Gmail/Calendar/Sheets/Docs/Slides/Tasks. | **Our GCP project** for per-project quotas; per-user quotas still partition by the Google user. | Brand verification, homepage/privacy policy/authorized domains. Sensitive-scope verification for many Workspace scopes. Restricted-scope verification + annual security assessment if we request restricted scopes. | Implementation: ~2-4 weeks. Verification: ~2-8 weeks for sensitive scopes. If restricted scopes/CASA apply: ~8-12+ weeks total depending on assessor and Google review. |
| **B: Google Workspace Marketplace listing** | Better enterprise trust, admin-install/discovery, domain-level rollout, easier IT approval. Good complement for Workspace customers. | Does **not** remove the need to own an OAuth app. Adds listing assets, review, install semantics, admin support, app-review constraints. | Best for Workspace org deployments; not necessary for consumer/self-serve. Coverage depends on how the app is packaged/listed. | Usually still **our project** unless combined with BYO/admin-managed alternatives. | Marketplace review plus OAuth verification. If scopes are sensitive/restricted, those requirements still apply. Restricted scopes can still trigger security assessment. | Add ~3-6 weeks productization plus Google review on top of option A. |
| **C: BYO OAuth client** fallback for enterprises | Lets regulated enterprises use their own brand, their own quota pool, their own Google verification posture, and their own internal approval process. Good escape hatch. | Worse UX. Admin setup burden moves to the customer. More config branching, support, and docs. Not zero-gcloud for that customer admin. | Same user-delegated APIs as A, but only for tenants that bring credentials. | **Customer GCP project** for those tenants. | Customer handles verification/review for their own app. Our platform still needs review for shared-client tenants if we keep A. | ~1-2 weeks after A for spec + config plumbing; customer rollout timelines vary widely. |
| **D: Service account + domain-wide delegation** admin-only path | Best fit for org-wide Admin SDK and unattended automations. No per-user consent. Centralized enterprise install. | Only works for Workspace admins. Cannot be default for broad self-serve onboarding. High trust requirement. Some user-data APIs remain awkward or inappropriate for DWD. Must avoid JSON key sprawl. | Strong for Admin SDK and org-controlled Workspace data. Weak as a universal replacement for user-consent flows. | Typically **customer admin project/service account**, unless we host it (not recommended). | Admin-side DWD approval. If distributed broadly as a product, still policy-sensitive. Prefer keyless/service-account impersonation where possible; do not normalize downloaded JSON keys. | ~2-4 weeks to add as separate enterprise/admin path, plus customer admin rollout time. |

### Option notes

#### A: Shared OAuth client
- This is the only option that directly satisfies: "prod users MUST NOT have to run gcloud, open the GCP Console, create a GCP project, enable APIs, or set up an OAuth 2.0 client."
- It also matches the spec's current direction (`shared per deployment`) better than the other options.
- The real blocker is **not engineering**; it is **Google verification + quota ownership + abuse controls**.

#### B: Marketplace listing
- Marketplace is a **distribution/admin-trust layer**, not the core auth primitive.
- It is valuable later, especially for Workspace admins, but it does not replace A.
- Treat it as phase 2/GTM, not the default auth architecture.

#### C: BYO OAuth client fallback
- Necessary for enterprises that reject shared third-party OAuth apps or need isolated quotas/branding.
- Should be **tenant-admin only**, never the default onboarding path.
- The product should expose this as an advanced admin feature, not force it on normal users.

#### D: Service-account + DWD
- This is a distinct **admin-only execution model**, not a user onboarding model.
- Keep it for Admin SDK / org automation / back-office jobs.
- Do not pretend it can replace normal user-consent Gmail/Drive onboarding for everybody.

## 3. Recommended default

**Pick: A — shared OAuth client owned by gws-mcp.**

Why:
1. It is the only option that gives real zero-gcloud onboarding to ordinary users.
2. It is already closest to the current spec language (`shared per deployment`).
3. It keeps the UX coherent across web onboarding, MCP clients, multi-account linking, and scope upgrades.
4. It avoids pushing GCP complexity onto every user or customer admin.

Opt-in alternatives:
- **C (BYO OAuth client)** should be an enterprise fallback.
- **D (service account + DWD)** should be an admin-only path for Workspace org automation and Admin SDK use cases.
- **B (Marketplace)** should be additive distribution/trust packaging after A works, not the primary auth model.

Important product decision:
- Treat the Google OAuth app as **platform infrastructure**, not tenant data.
- Stop storing deployment-scoped `client_id`/`client_secret` inside each user credential record.
- Split onboarding into two surfaces:
  - **Hosted onboarding site** for sign-in, Google account linking, scope upgrades, and multi-account management.
  - **MCP server** for tool execution and MCP auth.

## 4. Zero-gcloud auth flow

### Step-by-step flow under the recommended default

1. **User lands on the gws-mcp onboarding site.**
   - This is a minimal hosted control plane, not a general dashboard.
   - Purpose: sign-in, connect Google account(s), manage scopes, copy/install MCP connection details.

2. **User signs in to our auth system (WorkOS/AuthKit).**
   - Browser signs in via OIDC/OAuth to WorkOS.
   - We establish a first-party web session for the onboarding site.
   - This gives us a stable tenant identity before any Google linking starts.

3. **Onboarding site detects linked-account state.**
   - If no Google account is linked, it prompts "Connect Google Workspace".
   - If accounts exist, it shows status, default account, granted scopes, and any `needs_reauth` accounts.

4. **User clicks Connect Google.**
   - Browser is redirected to a Worker endpoint like `/auth/google/start`.
   - Worker reads the authenticated web session, resolves `tenant_id`, creates one-time OAuth state, and redirects to Google OAuth using the **platform-owned shared client**.
   - No GCP console or `client_secret.json` is exposed to the user.

5. **Google consent screen appears.**
   - We request a minimal initial scope bundle plus `openid email profile`.
   - For first-run, prefer a smaller default scope set than the current spec; drive incremental upgrades later.
   - Use `access_type=offline`, `include_granted_scopes=true`.
   - Use `prompt=consent` on first link or explicit re-consent only, not every upgrade unless required.

6. **Google redirects back to the Worker callback.**
   - Worker validates state and tenant binding.
   - Worker exchanges the code using the platform client ID/secret.
   - Worker fetches Google profile info to get email/display name.

7. **Worker stores tokens.**
   - Store per-account metadata in `SessionAgent` DO SQLite.
   - Encrypt the refresh token at rest with per-tenant HKDF-derived AES-256-GCM key.
   - Treat `client_id`/`client_secret` as deployment config, not per-user credential payload.
   - Keep short-lived access token cache in DO state/SQLite with expiry; refresh transparently.

8. **Onboarding site confirms the linked account.**
   - User can choose default account or link more accounts.
   - User can now install/connect the MCP server in Claude/Cursor/VS Code.

9. **MCP client authenticates to the MCP server via WorkOS/AuthKit.**
   - Same user identity, same tenant.
   - Because the browser likely already has a WorkOS session, this can be near-SSO.

10. **First MCP tool call resolves the active Google account and succeeds.**
    - SessionAgent resolves explicit account → default account → sole active account.
    - If valid access token missing or stale, SessionAgent refreshes using the encrypted refresh token.
    - Worker executes the Google API call and returns the MCP result.

11. **Multi-account linking.**
    - Repeat step 4 from the onboarding site or via a `google/connect-account` tool that returns a hosted action URL.
    - Each linked Google account gets its own encrypted refresh token and scope set.

12. **Scope upgrades.**
    - If a tool requires a missing scope, return structured error: `scope_required`, required scopes, and a hosted upgrade URL.
    - User completes incremental consent in the browser.
    - SessionAgent updates stored scopes and retries succeed afterward.

### Token storage

- **Where:** `SessionAgent` Durable Object embedded SQLite.
- **Encrypted how:** per-tenant key via HKDF-SHA256 from a Worker secret master key; refresh tokens encrypted with AES-256-GCM.
- **What is stored per account:**
  - encrypted refresh token
  - scopes granted
  - Google email / display name
  - account status (`active`, `needs_reauth`)
  - cached access token + expiry (optional persisted cache)
- **What is not stored per account:** deployment-wide Google `client_id` and `client_secret`.

### Refresh model

- SessionAgent refreshes Google access tokens server-side.
- Single-threaded DO execution prevents refresh races.
- On rotated refresh token, persist the new refresh token before using the new access token.
- On `invalid_grant`, mark account `needs_reauth` and return a hosted reconnect URL.

### Multi-account linking

- First linked account becomes default.
- Subsequent accounts are additive.
- Every API call resolves account by explicit parameter, default, or sole active account.
- Onboarding site exposes list/switch/disconnect/reconnect controls.

### Scope upgrade flow

- Tool metadata declares required Google scopes.
- Before execution, SessionAgent compares tool requirements to stored account scopes.
- If missing, return:
  - missing scopes
  - affected account
  - hosted upgrade URL
  - short explanation of why
- Upgrade URL launches incremental Google consent with `include_granted_scopes=true`.
- Callback updates stored scopes; no manual GCP action required.

### ASCII sequence diagram

```text
User Browser          Onboarding Site/Worker       WorkOS/AuthKit           Google OAuth           SessionAgent DO        MCP Client
     |                         |                         |                         |                        |                 |
     |-- open site ----------->|                         |                         |                        |                 |
     |                         |-- sign-in redirect ---->|                         |                        |                 |
     |<----- login UI / SSO ---|<------------------------|                         |                        |                 |
     |-- complete sign-in ---->|------------------------>|                         |                        |                 |
     |<---- web session -------|<------------------------|                         |                        |                 |
     |                         |                         |                         |                        |                 |
     |-- connect Google ------>|                         |                         |                        |                 |
     |                         |-- create state -------->|                         |                        |                 |
     |                         |-- redirect to Google ----------------------------------------------->|                        |
     |<------------------------------------------------- Google consent screen ----------------------->|                        |
     |-- approve -------------->------------------------------------------------->|                   |                        |
     |                         |<-------------------------- auth code + state ------|                        |                 |
     |                         |-- exchange code ----------------------------------------------------->|                        |
     |                         |<------------------------- tokens/profile ----------|                        |                 |
     |                         |--------------------------------------------------------------->| store encrypted creds |
     |<---- linked account ----|                                                        <-------| status/default        |
     |                         |                         |                         |                        |                 |
     |-- install/connect MCP ------------------------------------------------------------------------------->|                 |
     |                                                                                          |           |-- Auth -> AS -->|
     |                                                                                          |           |<- token --------|
     |                                                                                          |<----------| first tool call |
     |                                                                                          | resolve acct/refresh |
     |                                                                                          | call Google API      |
     |                                                                                          |---------->| result          |
```

## 5. Spec edits

The current spec mostly assumes a **deployment-owned** Google OAuth client, not a per-user BYO client, which is good. The missing pieces are: explicit zero-gcloud product positioning, removal of per-user storage of deployment secrets, smaller default initial scope set, and an explicit hosted onboarding surface.

| file:line | current text | proposed rewrite |
|---|---|---|
| `docs/spec/00-overview.md:61` | "Implementing Google Admin SDK features that require domain-wide delegation (Workspace admin tooling is out of scope for v1)." | "Normal end-user onboarding MUST NOT require service accounts or domain-wide delegation. Domain-wide delegation MAY be added as an enterprise admin-only path and is out of scope for the default v1 onboarding flow." |
| `docs/spec/00-overview.md:64` | "Building a user-facing web dashboard. All interaction is through MCP clients." | "Building a full productivity dashboard is out of scope. A minimal hosted onboarding and account-management site is in scope for sign-in, Google account linking, scope upgrades, and MCP connection setup." |
| `docs/spec/00-overview.md:105` | "Credential Record ... `{client_id, client_secret, refresh_token, scopes, email}`" | "Credential Record — an encrypted per-account blob containing the Google refresh token, granted scopes, account metadata, and optional cached access token for one linked Google Account. Deployment-scoped OAuth client configuration is stored separately as server configuration, not in each Credential Record." |
| `docs/spec/00-overview.md:326` | "Multi-Account | Google OAuth consent flow, credential encryption, account switching" | "Multi-Account | hosted Google account linking using a platform-owned shared OAuth client, encrypted credential storage, account switching, and incremental scope upgrade flow" |
| `docs/spec/02-auth.md:81-83` | `Google OAuth (internal)` | `Google OAuth (platform-managed shared client by default; tenant BYO client optional for enterprise fallback)` |
| `docs/spec/02-auth.md:721-723` | "The MCP Client NEVER sees or requests Google scopes... The RS manages Google scopes internally through the account-linking flow" | "The MCP Client NEVER sees Google client credentials. Google scopes are managed by the server through a hosted account-linking flow backed by a platform-owned shared OAuth client by default, with tenant-specific BYO clients only as an enterprise opt-in." |
| `docs/spec/02-auth.md:744-756` | Default scopes include broad Drive/Gmail/Calendar/Docs/Slides/Tasks set at initial link | Replace with: "Initial account linking SHOULD request the smallest useful base scope set for first-run onboarding. Additional scopes SHOULD be requested just-in-time through incremental authorization when a user invokes a tool that needs them. The exact initial scope bundle MUST be chosen to minimize verification burden and user friction." |
| `docs/spec/02-auth.md:759-760` | `### 10.4 Scope Upgrade Flow` | Add under this section: "Scope upgrades MUST use a hosted browser flow exposed by the server or onboarding site. Users MUST NOT be asked to create their own Google Cloud project, OAuth client, or consent screen to complete an upgrade." |
| `docs/spec/03-multi-account.md:101-103` | "Credential — ... the Google OAuth client credentials and the user's refresh token." | "Credential — the sensitive OAuth material for an Account: primarily the user's Google refresh token, granted scopes, and token cache. Deployment-scoped Google OAuth client configuration is server configuration, not account data." |
| `docs/spec/03-multi-account.md:206-217` | Plaintext credential example includes `client_id` and `client_secret` | Replace example to store only per-account data: `refresh_token`, optional `access_token`, `access_token_expires_at`, `scopes`, `email`, `linked_at`, `display_name`, `status`. |
| `docs/spec/03-multi-account.md:228-229` | `client_id` / `client_secret` are fields in every credential | Remove these fields from the per-account credential schema. Add note: "The Google OAuth client ID/secret are deployment-level configuration owned by the platform, or tenant-level configuration for BYO mode." |
| `docs/spec/03-multi-account.md:245` | `redirect_uri`: fixed callback in OAuth state example | Keep callback, but add: "This callback is owned by the hosted service. Users do not configure redirect URIs themselves in the default onboarding path." |
| `docs/spec/03-multi-account.md:280-289` | Google OAuth URL built with hidden deployment client values | Add explicit statement: "In the default mode, the Google OAuth client belongs to gws-mcp. End users are never asked to create or supply a Google OAuth client." |
| `docs/spec/03-multi-account.md:316-319` | token exchange includes `client_id`, `client_secret` from credential context | Rewrite to: `client_id` and `client_secret` are loaded from deployment config or tenant BYO config, not from the user credential record. |
| `docs/spec/03-multi-account.md:356-357` | `client_id: GOOGLE_CLIENT_ID // Worker secret` | Rewrite comment to: `client_id: PLATFORM_GOOGLE_CLIENT_ID // default hosted client; may be overridden by tenant BYO config in enterprise mode` |
| `docs/spec/03-multi-account.md:390-393` | `google/connect-account` tool directly returns Google auth URL | Rewrite to: `google/connect-account` MAY return either a direct Google auth URL or a hosted onboarding/action URL. The hosted URL is preferred because it lets the service resolve tenant context, browser session, and future UX changes without exposing implementation details to the MCP client.` |
| `docs/spec/03-multi-account.md:403-404` | default scopes array is broad | Replace with a smaller base-scope policy plus explicit just-in-time upgrades. |
| `docs/spec/03-multi-account.md:636-679` | scope upgrade tool returns Google auth URL directly | Prefer hosted upgrade URL generated by the service. Add: "Users MUST NOT need a personal Google Cloud project or personal OAuth client to grant additional scopes." |
| `docs/spec/03-multi-account.md:690-691` | "All Google credentials ... master key ..." | Keep, but clarify that this covers refresh tokens and per-account data; deployment client secrets live in standard server secret storage, not in per-account encrypted blobs. |
| `docs/spec/08-security.md:417-428` | SQL schema stores `client_id` and encrypted `client_secret` per account | Rewrite schema to remove per-account `client_secret_enc`. Example: `refresh_token_enc`, `scopes`, `is_default`, `status`, `linked_at`, `last_refresh_at`, optional `provider_mode` (`shared`/`byo`). |
| `docs/spec/08-security.md:817-825` | same OAuth app MAY be used by both CLI and MCP | Rewrite to: "The hosted MCP service SHOULD use a dedicated Google OAuth application separate from the CLI by default, to reduce cross-product revocation coupling, improve auditability, and isolate quota/compliance posture." |

## 6. Quota & billing

Under the shared-client default, API calls run against **our** Google Cloud project unless the API supports an alternate quota/billing attribution model and we explicitly use it.

### Relevant quota limits

Grounded public examples:
- **Gmail API**: public docs state both a **per-project rate limit of 1,200,000 quota units/minute** and a **per-user limit of 15,000 quota units/minute per user**. Method costs vary (`messages.send` is much more expensive than reads). Source: Gmail API Usage limits page.
- **Drive API**: public docs state **12,000 queries per 60 seconds** and **12,000 queries per 60 seconds per user**. Source: Drive API Usage limits page.
- **Sheets API**: public docs state **300 read requests/minute/project**, **60 read requests/minute/user/project**, **300 write requests/minute/project**, **60 write requests/minute/user/project**. Source: Sheets API Usage limits page.
- **Calendar API**: public docs state quota is enforced **per minute per project** and **per minute per project per user**, using a **sliding window**. The doc is explicit about the model even where defaults are configurable. Source: Calendar API quota guide.
- **Admin SDK Directory API**: public docs state the default **per-user limit is 2,400 queries per minute per user per Google Cloud project**. Source: Directory API limits page.

Implications:
- The real shared-client risk is mostly **per-project** exhaustion.
- Per-user limits still isolate heavy individual users to some degree.
- Gmail is especially dangerous because its quota is unit-based and write methods are expensive.
- Sheets is dangerous for fan-out automations because per-project write limits are small.
- Calendar adds both per-project and per-user sliding-window constraints and also has per-calendar hot-spot behavior.
- Admin SDK is not a v1 default path, but if added it should probably ride a separate admin-only auth mode.

### Noisy-neighbor risk and mitigations

Risk:
- One tenant can consume disproportionate project quota, causing 403/429s for everyone else.
- Bursty MCP agents are worse than human users because they can issue dozens of requests in seconds.

Mitigations:
1. **Per-tenant rate limits in the Worker**
   - Keep the existing per-tenant rate-limiting model.
   - Add service- and method-specific budgets: e.g. Gmail send/write, Sheets write, Calendar write.
2. **Cloudflare Rate Limiting binding**
   - Enforce outer guardrails by tenant and by route class (`/mcp`, `/auth/google/start`, `/auth/google/callback`).
3. **DO-native quota ledger / token bucket**
   - In `SessionAgent`, keep rolling counters by tenant + service + method family.
   - This lets us reject expensive workloads before burning Google quota.
4. **Tool-level concurrency caps**
   - Serialize or cap bulk write helpers.
   - For dynamic workers, impose per-run subrequest limits well below platform max.
5. **Scope-aware product defaults**
   - Do not grant broad write scopes on day 1 unless the user needs them.
6. **Tiered plans / feature gating**
   - Put bulk sync, high-volume sends, and long-running automations behind plan limits and explicit quotas.
7. **Dedicated projects for hotspots**
   - If Gmail or Admin SDK becomes a bottleneck, split them into separate Google apps/projects rather than sharing one quota pool across every service.

### Whether/when to push users to a quota-project model (`x-goog-user-project`)

Short answer: **not as the default answer for Workspace APIs.**

Why:
- `x-goog-user-project` is a Google Cloud quota/billing mechanism, but many Workspace APIs are not designed around customer-supplied quota projects the way Cloud APIs are.
- It does not solve the main UX requirement because it still assumes the customer has a GCP project.
- Even where technically supported, it creates the exact onboarding burden we are trying to remove.

Recommendation:
- Do **not** make quota projects part of default self-serve onboarding.
- Use **BYO OAuth client/project (option C)** instead for enterprise tenants that truly need quota isolation.
- Reserve quota-project support for a narrow advanced enterprise mode where the customer already operates GCP and explicitly wants user-attributed billing/quota semantics.

If we ever add it, UX should be:
1. tenant admin opens advanced settings
2. enters/authorizes customer GCP project info
3. platform validates support for the target APIs
4. platform clearly shows which APIs honor the setting and which do not

### Billing exposure

Likely exposure under shared client:
- We own the Cloudflare bill regardless.
- For Google Workspace APIs, the main exposure is usually **quota exhaustion / service throttling**, not traditional per-request Google billing overages.
- Still, if we use related Google Cloud services or quota-project-backed flows, cost attribution can become real.

Strategies to cap exposure:
- strict per-tenant service budgets
- conservative defaults for expensive write tools
- separate quota pools/projects for especially hot APIs
- kill-switches for abusive tenants or whole services
- plan-based limits for automations and bulk operations
- audit dashboards for quota burn by tenant/service/method
- hard caps on Gmail send-like operations and Sheets batch-write fan-out

## 7. Verification/compliance checklist

What we need for a shared OAuth app that requests sensitive and possibly restricted Workspace scopes:

### Core Google verification prerequisites
- verified production domain(s)
- homepage on a verified domain
- privacy policy on a verified domain
- accurate branding/app name/logo
- authorized domains configured and verified
- support email / project contact hygiene
- clear scope justification for every requested scope
- demo/test instructions for reviewers

These come from Google's OAuth verification requirements and production-readiness guidance.

### Scope review path
- **Sensitive scopes**: require sensitive-scope verification.
- **Restricted scopes**: require restricted-scope verification and stronger justification.
- If we keep broad scopes like `gmail.modify` and full `drive`, assume we may trigger the restricted path and plan accordingly.

### Security assessment / CASA
- For restricted scopes, Google requires additional secure-data-handling evidence and may require an annual security assessment from an approved assessor path.
- In practice, this is the long pole.
- We should design the first-run scope bundle to minimize entering the restricted path before we absolutely need it.

### Marketplace-specific extras (if/when we do B)
- store listing assets
- support and admin documentation
- clear install/uninstall behavior
- passing Marketplace app review in addition to OAuth verification

### Realistic timeline
- **Shared client with only sensitive scopes**: 2-4 weeks engineering + 2-8 weeks Google verification, assuming strong docs and fast review cycles.
- **Shared client with restricted scopes / CASA**: 4-8 weeks engineering/compliance prep + 4-12+ weeks review/assessment, often longer depending on external assessor scheduling.
- **Marketplace on top**: add ~2-6 weeks for listing prep and Marketplace review.

### Recommended compliance strategy
1. launch shared client with the smallest viable base scope bundle
2. use incremental upgrades for heavier scopes
3. keep a dedicated hosted onboarding site with clear user-data disclosures
4. isolate MCP service OAuth app from CLI OAuth app
5. add BYO client for enterprises before broad restricted-scope rollout if review timelines block launch

## 8. Summary

- **Default to a platform-owned shared Google OAuth client.** It is the only option that actually delivers zero-gcloud onboarding for normal users.
- **Do not store deployment OAuth client secrets inside per-user credential records.** Treat them as server config; store only per-account refresh tokens/scopes/status.
- **Add a minimal hosted onboarding/account-management site.** The current "MCP only, no web surface" stance conflicts with the requested user experience.
- **Make BYO OAuth client and service-account+DWD opt-in enterprise paths, not the default.**
- **The real hard part is compliance and quota ownership, not implementation.** Shared-client onboarding is straightforward technically; Google verification, restricted-scope review, and noisy-neighbor controls are the gating work.
