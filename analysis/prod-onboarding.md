# GWS MCP Production Onboarding UX

**Date:** 2026-04-21  
**Status:** Proposal  
**Directory:** `/Users/umang/hub/zonko/gowp-cli`

## Recommendation

Ship **hosted remote MCP over Streamable HTTP** with **OAuth at the MCP transport layer** for host-to-server auth, plus a **first-party web onboarding app** for Google account linking and admin operations.

Reject these for prod onboarding:
- **Local stdio proxy / CLI wrapper** — violates the no-install constraint.
- **Anything requiring user-owned GCP project or `gcloud`** — violates the no-GCP-console constraint.
- **Pure in-chat onboarding only** — too opaque, too hard to recover, and too weak for admin/account lifecycle UX.

This is a deliberate spec change from `docs/spec/00-overview.md`, which says “no user-facing web dashboard” as a non-goal. For production, that non-goal should be dropped.

---

## 1. Personas

### A. Individual user
**Who:** Personal Gmail / Drive / Calendar user, often installing into Claude Desktop or Cursor for themselves.  
**Realistic:** Can sign into the MCP service with Google or email, connect exactly one Google account, and paste one remote MCP URL into their host.  
**Not realistic:** Any setup that requires creating OAuth clients, editing redirect URIs in Google Cloud Console, or understanding scopes beyond plain-language consent copy.

### B. Small-team admin
**Who:** Team lead / ops person at a startup or small company, wants 2–50 people to use the MCP server with their own Google Workspace accounts.  
**Realistic:** Can create an organization in the hosted dashboard, define recommended scopes/tool tiers, send teammates a connection link, and let each teammate connect their own account.  
**Not realistic:** Centralized domain-wide impersonation or org-wide token seeding without each user consenting.

### C. Enterprise admin
**Who:** Security-conscious Workspace admin evaluating rollout across a larger org.  
**Realistic:** Can review scopes, audit logs, allowed hosts, seat management, revocation, and policy defaults. May connect their own admin account for personal use.  
**Not realistic in v1:** True domain-wide delegation, background admin SDK automation across the whole tenant, or centralized grant without some Google-admin involvement. That would require org-level Google setup and is incompatible with constraint #2.

**Bottom line:** v1 should optimize for **user-delegated OAuth**, not domain-wide delegation. Enterprise support in v1 is governance + controls, not magical zero-admin tenant-wide access.

---

## 2. User journey per persona

## A. Individual user journey

### Goal
Get from landing page to first successful MCP call in under 4 minutes.

### Flow
1. User lands on `https://gws-mcp.example.com/`.
2. Hero copy:
   - **Headline:** “Connect Google Workspace to Claude, Cursor, and ChatGPT in 3 minutes.”
   - **Subcopy:** “No CLI. No Google Cloud setup. Just sign in, connect your Google account, and paste one URL.”
   - CTA: **Get started**.
3. User signs into the GWS onboarding app.
   - Preferred: WorkOS/AuthKit hosted login.
   - Copy: “This signs you into GWS MCP. You’ll connect your Google data in the next step.”
4. After login, user lands on **Connect your Google account** screen.
   - Show plain-language scopes grouped by product: Drive, Gmail, Calendar, Docs, Sheets.
   - Default tier: **Core tools**.
   - CTA: **Continue with Google**.
5. User is redirected to Google OAuth consent.
6. Google redirects back to `https://gws-mcp.example.com/auth/google/callback`.
7. User lands on **Choose your AI host** screen with 3 cards: Claude Desktop, Cursor, ChatGPT.
8. User selects a host.
9. Screen shows exactly one connection value to paste:
   - **Server URL:** `https://mcp.gws-mcp.example.com/mcp`
   - Optional org slug param only for managed tenants, e.g. `https://mcp.gws-mcp.example.com/acme/mcp`
10. Host-specific copy:
   - “Paste this remote MCP server URL into your host.”
   - “When the host prompts for authorization, approve access.”
11. User pastes URL in host settings.
12. Host attempts `POST /mcp` without token.
13. Server returns `401` with `WWW-Authenticate: Bearer ... resource_metadata=...`.
14. Host follows MCP auth flow:
   - fetches Protected Resource Metadata
   - discovers WorkOS AS metadata
   - runs OAuth + PKCE
   - stores MCP refresh token locally
15. User sees host auth browser popup / tab.
   - Copy: “Authorize Claude/Cursor/ChatGPT to access your GWS MCP connection.”
16. User approves.
17. Host retries with `Authorization: Bearer <access_token>`.
18. Server completes MCP `initialize` and host lists tools.
19. In onboarding UI, user sees **Test connection** button and suggested first prompt:
   - “List my 10 most recent Drive files.”
20. First tool call succeeds.

### Copy-critical moments
- After Google link success: “Your Google account is connected. One more step: connect your AI host.”
- After host auth success: “You’re live. Ask your host to list files, draft email, or read your calendar.”

## B. Small-team admin journey

1. Admin lands on site and clicks **Set up for my team**.
2. Signs in.
3. Lands on **Create workspace** screen.
   - Inputs: workspace name, allowed email domains, preferred host(s), default tool tier.
4. Lands on **Security defaults** screen.
   - Toggles: allow personal Gmail accounts? allow only company domain? allowed hosts: Claude/Cursor/ChatGPT.
   - Scope bundle options: Core / Collaboration / Mail-heavy.
5. Admin connects their own Google account or skips.
6. Lands on **Invite team** screen.
   - Gets a shareable onboarding URL like `https://gws-mcp.example.com/join/acme`.
   - Copy: “Each teammate signs in and connects their own Google account. No local install required.”
7. Teammate opens invite URL.
8. Teammate signs in, is domain-checked, links Google account, then sees host-specific URL instructions.
9. Teammate pastes the same org-scoped MCP URL into their host:
   - `https://mcp.gws-mcp.example.com/acme/mcp`
10. Host performs OAuth against the same MCP service.
11. First successful call is attributed to that user inside the admin workspace.

## C. Enterprise admin journey

1. Admin lands on **Enterprise setup** page.
2. Sees explicit message:
   - “This product does not require Google Cloud or domain-wide delegation for pilot rollout.”
   - “Each user authorizes their own Google account.”
3. Signs in and creates org.
4. Reviews **Security & Compliance** screen:
   - scopes by tool tier
   - data storage model
   - token encryption
   - supported hosts
   - audit events captured
5. Configures policy:
   - allowed email domains
   - session duration
   - who may connect accounts
   - whether personal accounts are blocked
6. Optionally connects their own admin account.
7. Gets rollout package:
   - end-user onboarding link
   - remote MCP URL
   - internal help text
8. Pilot users onboard individually via the team flow.
9. Admin watches **Connections** and **Audit log** pages to confirm adoption.

**Important constraint callout:** enterprise-wide admin APIs that require domain-wide delegation remain out of scope for this zero-GCP-setup design.

---

## 3. MCP-host wiring

## Recommended transport
Use **remote MCP over Streamable HTTP**.

**Canonical server URL**  
`https://mcp.gws-mcp.example.com/mcp`

**Rejected**  
- stdio proxy
- local agent wrapper
- browser extension bridge

Those all add install friction or custom plumbing.

## Auth model at MCP transport
Use **OAuth 2.1 bearer tokens attached by the MCP host to HTTP requests**.

Per MCP authorization:
- the server returns `401` with `WWW-Authenticate` and `resource_metadata`
- the client discovers Protected Resource Metadata and Authorization Server metadata
- the client completes OAuth Authorization Code + PKCE
- the client sends `Authorization: Bearer <access-token>` on MCP requests

Relevant MCP spec sections:
- **Authorization → Authorization Server Discovery**
- **Authorization → Protected Resource Metadata Discovery Requirements**
- **Authorization → Authorization Flow Steps**
- **Authorization → Authorization Code Protection**
- MCP auth text explicitly says the client **MUST** use `Authorization: Bearer <access-token>`.
- **Transports → Streamable HTTP**
- **Transports → Session Management** for `MCP-Session-Id`

Relevant repo spec cross-references:
- `docs/spec/02-auth.md:45` onward for PRM shape and `WWW-Authenticate`
- `docs/spec/02-auth.md:220` onward for the OAuth sequence
- `docs/spec/02-auth.md:540` onward for the bearer header requirement
- `docs/spec/01-architecture.md:243` onward for Streamable HTTP and session handling

## What the user pastes

### Claude Desktop
Recommended config shape:

```json
{
  "mcpServers": {
    "gws": {
      "type": "http",
      "url": "https://mcp.gws-mcp.example.com/mcp"
    }
  }
}
```

If Claude only exposes a UI instead of JSON, the user pastes just:

```text
https://mcp.gws-mcp.example.com/mcp
```

### Cursor
Preferred UX is UI-based:
- Name: `GWS`
- Transport: `HTTP`
- URL: `https://mcp.gws-mcp.example.com/mcp`

If Cursor accepts JSON, the equivalent is:

```json
{
  "name": "GWS",
  "type": "http",
  "url": "https://mcp.gws-mcp.example.com/mcp"
}
```

### ChatGPT
Recommended settings entry:

```text
https://mcp.gws-mcp.example.com/mcp
```

If ChatGPT supports structured MCP server objects, use:

```json
{
  "name": "GWS",
  "url": "https://mcp.gws-mcp.example.com/mcp"
}
```

## Opinionated host strategy
Do **not** make end users paste bearer tokens, API keys, or custom headers. The host should own the OAuth dance and token refresh entirely. Anything else is a support nightmare.

---

## 4. Connection model

## Recommendation
Use **stateful Streamable HTTP sessions backed by a per-user Durable Object session agent**.

### Why
- MCP itself benefits from session state via `MCP-Session-Id`.
- Google token refresh becomes serialized and safer in a DO.
- Per-user account state, default account, and progressive tool exposure fit naturally in one session authority.

### Model
- **Transport:** Streamable HTTP
- **Session state:** Durable Object keyed by authenticated MCP user
- **Request handling:** stateless Worker edge router → per-user SessionAgent DO
- **Discovery cache:** separate shared DO/KV cache

### Where the per-user OAuth token lives
Two token classes exist:

1. **MCP transport token** (WorkOS access/refresh token)
   - Lives in the MCP host client.
   - The server validates it; the server does not store it as a durable session credential.

2. **Google OAuth token set** (refresh token, cached access token, scopes)
   - Lives on the server side.
   - Stored encrypted at rest in the per-user SessionAgent durable storage.
   - Cached in-memory inside the DO for the active session when warm.
   - Refreshed server-side before Google API calls.

### Rejected alternatives
- **Pure stateless per-request Worker only:** simpler, but worsens refresh races and account-state coordination.
- **Per-session DO instead of per-user DO:** cleaner protocol separation, but fragments account state and complicates multi-host continuity.

**Recommended compromise:** per-user DO as the authority; session records nested inside it.

---

## 5. Onboarding artifacts

At the end of onboarding, the user should have:

1. **A GWS MCP account** in the hosted dashboard
2. **A linked Google account** with encrypted refresh token stored server-side
3. **A remote MCP server URL**
   - `https://mcp.gws-mcp.example.com/mcp`
4. **A host-side MCP authorization grant**
   - stored by Claude/Cursor/ChatGPT as their OAuth token set for this MCP server
5. **Optional org membership** if they joined a team workspace
6. **Optional selected default tool tier** (Core, Collaboration, Mail-heavy, Admin-limited)

The user should **not** need an API key in the default design.

API keys may exist later for automation or headless hosts, but they should not be part of first-run onboarding.

---

## 6. Admin console

The web UI should contain these ongoing-ops surfaces.

## A. Connections
- linked Google accounts per user
- account status: active / needs reauth / revoked
- default account
- last successful tool call
- scopes granted
- connect / reconnect / revoke / remove

## B. Workspace policy
- allowed email domains
- allowed AI hosts
- default tool tier
- blocked tool families
- whether personal Gmail accounts are allowed

## C. Tool tiers
- **Core**: Drive, Docs, Sheets, Calendar read/write basics
- **Collaboration**: adds Gmail send/modify, file sharing, comments
- **Admin-limited**: hidden by default; only for explicitly approved users

## D. Audit log
- sign-in events
- Google account linked / unlinked
- scope upgrades
- MCP host connected
- tool calls by user / host / service
- reauth required events
- revocations and policy changes

## E. User management
- invite / remove member
- suspend access
- view connected hosts per user
- rotate org connection URL if org-scoped URLs are used

## F. Recovery UX
- “Reconnect Google account”
- “Disconnect this host”
- “Reset default account”
- “Show host setup instructions again”

This is not optional polish. Without this UI, support load will spike.

---

## 7. Cold-start friction metrics

## Recommended design estimates

| Persona | Time to first API call | Notes |
|---|---:|---|
| Individual | 2.5–4 min | Site login, Google consent, paste URL, host OAuth, first tool call |
| Small-team admin | 5–10 min for admin setup; 2.5–4 min per teammate | Admin config once, then repeatable self-serve user flow |
| Enterprise admin | 20–45 min for security review + pilot setup; 3–5 min per pilot user | Governance review dominates, not technical setup |

## Current spec implied friction

| Persona | Current-spec implied time | Why slower |
|---|---:|---|
| Individual | 6–10 min | No dashboard, user must infer flow inside MCP host, likely invoke `google/connect-account`, context switching is worse |
| Small-team admin | 15–30 min | No org onboarding surface, no invite flow, no clear host setup handoff |
| Enterprise admin | 1–3 hours for a confident pilot | No governance UI; security/compliance questions answered ad hoc |

## Main friction reductions
- move account linking from in-chat/tool-first to web-first
- remove local install entirely
- make host setup a single URL paste
- let MCP host do OAuth automatically from spec-driven discovery

---

## 8. Risks / unknowns / decisions needed

1. **Host support reality for remote MCP OAuth**  
   Claude/Cursor/ChatGPT support differs and moves fast. Product must validate exact config formats and OAuth UX for each host before implementation locks.

2. **Do we require org-scoped URLs or a single global URL?**  
   Single global URL is simpler. Org-scoped URLs improve policy routing and enterprise clarity. I would start with a single global URL plus org context from login/token claims.

3. **Do we keep the current “no dashboard” non-goal?**  
   We should not. It is wrong for production onboarding.

4. **How broad are default Google scopes?**  
   Broad first-consent improves first-run success but hurts enterprise trust. Recommendation: default to **Core** scope bundle, expand incrementally.

5. **Where exactly is encrypted Google credential state stored?**  
   Current architecture leans toward SessionAgent durable storage. Team should finalize DO SQLite as source of truth, not KV.

6. **How do we represent host connections in the data model?**  
   A user may connect Claude and Cursor separately. The system should track host grants independently from Google accounts.

7. **Do we support enterprise admin SDK features in v1?**  
   Under the “no GCP-console setup” constraint, probably not. If admin SDK/domain-wide delegation is important, that becomes a separate enterprise mode with different onboarding.

8. **Do we expose all tools immediately or gate by tier?**  
   Recommendation: tiered exposure by default. Full discovery-driven breadth should remain available but not dumped into every first-run host session.

---

## Recommended path

### Product direction
Build a **two-surface onboarding system**:

```text
Landing page / dashboard
  -> user signs in
  -> user links Google account
  -> user selects host
  -> user pastes one remote MCP URL
  -> host performs OAuth via MCP spec
  -> first tool call succeeds
```

### Architecture direction
Use:
- remote MCP over **Streamable HTTP**
- **OAuth bearer auth at MCP transport**
- **per-user Durable Object authority** for account state and Google token refresh
- **web onboarding + admin console** as a first-class product surface

### Alternatives
- **Chat-first onboarding via `google/connect-account` tool**: technically valid, worse UX
- **API-key-based remote MCP**: simpler in some hosts, but weaker security model and worse revocation story
- **Per-session DO**: acceptable, but inferior to per-user DO for this product

## Final recommendation
Optimize for **self-serve hosted onboarding**: website for humans, OAuth for hosts, remote HTTP MCP for transport. That is the only path that satisfies both constraints without becoming brittle or support-heavy.
