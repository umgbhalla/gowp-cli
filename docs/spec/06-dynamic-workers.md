# Spec 06 — Dynamic Worker Execution

| Field   | Value |
|---------|-------|
| Status  | Draft |
| Phase   | Phase 2 (Code Mode), Phase 3 (Automations) |
| Authors | GWS MCP Spec Team |
| Depends | [spec/01-architecture.md], [spec/02-auth.md], [spec/03-multi-account.md], [spec/07-infrastructure.md] |

> **Plan requirement.** All features specified in this document (Worker
> Loaders / Dynamic Workers, Durable Object Facets, Cron Triggers used for
> automation scheduling, and Tail Workers for dynamic-code observability)
> require the **Cloudflare Workers Paid plan**. Deployments on the Free
> plan MUST disable Phase 2 and Phase 3 features by omitting the `LOADER`
> binding and the `*/5 * * * *` cron trigger.

---

## 1. Problem Statement

A standard MCP tool call maps to a single Google Workspace API request. When an AI agent needs to process 500 spreadsheet rows, it must make 500+ sequential tool calls — each requiring a full LLM inference round-trip. This "death by a thousand tool calls" pattern wastes 80% of inference tokens on boilerplate orchestration and introduces minutes of unnecessary latency.

Dynamic Workers solve this by letting the LLM write a single script that the server executes in a sandboxed V8 isolate, with typed capability stubs for Google Workspace APIs and no direct credential access.

---

## 2. Goals and Non-Goals

### 2.1 Goals

1. Enable AI agents to submit JavaScript code for sandboxed execution against Google Workspace APIs.
2. Enforce capability-based security — dynamic code MUST NOT access raw credentials, arbitrary network hosts, or other tenants' data.
3. Support per-user persistent automation state via Durable Object Facets.
4. Provide a user-defined automation system with scheduled execution (Phase 3).
5. Maintain full audit trail of all dynamic code execution and outbound API calls.

### 2.2 Non-Goals

1. Supporting languages other than JavaScript/TypeScript for dynamic code (Python is deferred).
2. Long-running dynamic workers (>30 seconds CPU time).
3. Dynamic code that calls non-Google APIs (future extension).
4. A visual automation builder or no-code interface.

---

## 3. Terminology

| Term | Definition |
|------|-----------|
| Dynamic Worker | A child V8 isolate spawned at runtime by the parent MCP server Worker via `env.LOADER`. |
| Capability Stub | A typed RPC binding (`WorkerEntrypoint` subclass) exposed to a Dynamic Worker via its `env`. The stub proxies requests to the parent, which holds credentials and enforces policy. |
| Code Mode | An MCP tool interaction pattern where the AI agent submits executable code instead of structured parameters. |
| Supervisor DO | The Durable Object instance that manages facet lifecycle and automation scheduling for a given user. |
| Facet | An isolated storage partition within a Durable Object. Each facet has its own SQLite database, inaccessible to the supervisor or other facets. |
| Automation | A user-saved script with optional schedule (cron), stored in D1, executed via Dynamic Worker on trigger. |
| HttpGateway | A `WorkerEntrypoint` class that intercepts all `fetch()` calls from a Dynamic Worker, enforcing allowlists and injecting credentials. |

---

## 4. Architecture Overview

```
┌──────────────────────────────────────────────────────────────────┐
│  GWS MCP Server (Parent Worker)                                   │
│                                                                    │
│  ┌────────────────────────────────────────────────────────────┐  │
│  │  MCP Transport (Hono + StreamableHTTP)                      │  │
│  │  Auth Middleware (WorkOS JWT validation)                     │  │
│  └─────────────────────────┬──────────────────────────────────┘  │
│                             │                                      │
│  ┌──────────────────────────▼─────────────────────────────────┐  │
│  │  Tool Router                                                │  │
│  │                                                             │  │
│  │  Phase 1 tools (direct API calls):                          │  │
│  │    drive.files.list, gmail.messages.send, ...               │  │
│  │                                                             │  │
│  │  Phase 2 tool:                                              │  │
│  │    google_workspace_execute_code ──┐                        │  │
│  │                                    │                        │  │
│  │  Phase 3 tools:                    │                        │  │
│  │    automation.save ────────────────┤                        │  │
│  │    automation.list ────────────────┤                        │  │
│  │    automation.run  ────────────────┤                        │  │
│  │    automation.delete ──────────────┤                        │  │
│  └────────────────────────────────────┼────────────────────────┘  │
│                                       │                            │
│  ┌────────────────────────────────────▼────────────────────────┐  │
│  │  Dynamic Worker Spawner                                      │  │
│  │                                                              │  │
│  │  1. Assemble WorkerCode (code + capability bindings)         │  │
│  │  2. env.LOADER.load(code)   ← one-shot execution            │  │
│  │     env.LOADER.get(id, cb)  ← cached automation execution   │  │
│  │  3. Await result, capture logs                               │  │
│  │  4. Return structured output to MCP client                   │  │
│  └────────────────────────────┬─────────────────────────────────┘  │
│                               │ Cap'n Web RPC                      │
│  ┌────────────────────────────▼─────────────────────────────────┐  │
│  │  Dynamic Worker (Sandboxed V8 Isolate)                       │  │
│  │                                                              │  │
│  │  env.DRIVE    → DriveAPI stub      (scoped to user)          │  │
│  │  env.GMAIL    → GmailAPI stub      (scoped to user)          │  │
│  │  env.SHEETS   → SheetsAPI stub     (scoped to user)          │  │
│  │  env.CALENDAR → CalendarAPI stub   (scoped to user)          │  │
│  │  env.DOCS     → DocsAPI stub       (scoped to user)          │  │
│  │                                                              │  │
│  │  globalOutbound → HttpGateway                                │  │
│  │    → only *.googleapis.com                                   │  │
│  │    → injects Bearer token per-user                           │  │
│  │    → audit logs every request                                │  │
│  └──────────────────────────────────────────────────────────────┘  │
└────────────────────────────────────────────────────────────────────┘
```

### 4.1 Abstraction Layers

| Layer | Responsibility |
|-------|---------------|
| **MCP Tool Layer** | Receives `google_workspace_execute_code` calls; validates input; returns structured result. |
| **Spawner Layer** | Constructs `WorkerCode`, attaches capability stubs and egress gateway, invokes `env.LOADER`, collects output. |
| **Capability Layer** | `WorkerEntrypoint` classes that translate RPC calls into authenticated Google API requests. Holds credentials; enforces per-user scoping via `ctx.props`. |
| **Egress Layer** | `HttpGateway` that intercepts raw `fetch()` from dynamic code. Allowlists domains, injects tokens, logs requests. |
| **Execution Layer** | The Dynamic Worker isolate itself — runs untrusted code with only the bindings it was given. |
| **Storage Layer** | DO Facets for per-user automation state; D1 for automation metadata; KV for cached scripts. |

---

## 5. MCP Tool: `google_workspace_execute_code`

### 5.1 Tool Registration

The server MUST register this tool during MCP initialization with the following metadata:

```typescript
server.tool("google_workspace_execute_code", {
  description:
    "Execute JavaScript/TypeScript code in a sandboxed environment with " +
    "typed access to Google Workspace APIs. Use for batch operations, " +
    "data processing, and multi-step workflows that would require many " +
    "sequential tool calls.",
  annotations: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
    openWorldHint: false,   // sandboxed, not open internet
  },
});
```

### 5.2 Input Schema

```json
{
  "type": "object",
  "required": ["code"],
  "properties": {
    "code": {
      "type": "string",
      "description": "JavaScript (ESM) source code. The default export must be an object with a `fetch(request, env)` handler or an `async run(env)` function.",
      "maxLength": 524288
    },
    "language": {
      "type": "string",
      "enum": ["javascript", "typescript"],
      "default": "javascript",
      "description": "Source language. TypeScript is transpiled via @cloudflare/worker-bundler before execution."
    },
    "bindings": {
      "type": "array",
      "items": {
        "type": "string",
        "enum": ["DRIVE", "GMAIL", "SHEETS", "CALENDAR", "DOCS", "SLIDES", "TASKS", "ADMIN"]
      },
      "default": [],
      "description": "Google Workspace API capability stubs to inject into the worker's `env`. Only requested bindings are attached. An empty array grants no API access."
    },
    "account": {
      "type": "string",
      "format": "email",
      "description": "Google account email to scope capabilities to. Resolved per spec/03-multi-account.md Section 5 if omitted."
    },
    "timeout_ms": {
      "type": "integer",
      "minimum": 1000,
      "maximum": 30000,
      "default": 15000,
      "description": "Maximum wall-clock execution time in milliseconds."
    },
    "allow_network": {
      "type": "boolean",
      "default": false,
      "description": "If true, outbound fetch() is routed through HttpGateway (restricted to *.googleapis.com). If false, globalOutbound is null (total network isolation)."
    }
  },
  "additionalProperties": false
}
```

### 5.3 Output Schema

```json
{
  "type": "object",
  "properties": {
    "result": {
      "description": "The value returned by the worker's run() function or the Response body from fetch(). Serialized as JSON if possible, otherwise as a string."
    },
    "logs": {
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "level": { "type": "string", "enum": ["log", "info", "warn", "error", "debug"] },
          "message": { "type": "string" },
          "timestamp": { "type": "string", "format": "date-time" }
        }
      },
      "description": "Console output captured from the Dynamic Worker via Tail Worker."
    },
    "api_calls": {
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "service": { "type": "string" },
          "method": { "type": "string" },
          "status": { "type": "integer" },
          "latency_ms": { "type": "integer" }
        }
      },
      "description": "Audit trail of Google API calls made during execution."
    },
    "duration_ms": {
      "type": "integer",
      "description": "Total wall-clock execution time."
    },
    "cpu_ms": {
      "type": "integer",
      "description": "CPU time consumed by the Dynamic Worker isolate."
    },
    "error": {
      "type": "object",
      "properties": {
        "name": { "type": "string" },
        "message": { "type": "string" },
        "stack": { "type": "string" }
      },
      "description": "Present only if the Dynamic Worker threw an unhandled exception."
    }
  }
}
```

### 5.4 Code Contract

Dynamic code MUST export one of two entry points:

**Option A — `fetch` handler (Workers-native):**
```javascript
export default {
  async fetch(request, env) {
    const files = await env.DRIVE.listFiles({ pageSize: 10 });
    return Response.json({ count: files.length, files });
  }
};
```

**Option B — `run` function (simplified):**
```javascript
export async function run(env) {
  const data = await env.SHEETS.getValues("Sheet1!A1:Z100");
  const totals = data.map(row => row.reduce((a, b) => a + b, 0));
  await env.SHEETS.updateValues("Sheet1!AA1:AA100", totals.map(t => [t]));
  return { processed: totals.length };
}
```

The Spawner Layer detects which export is present. If `run` is exported, the Spawner wraps it in a `fetch` handler internally:

```javascript
// Generated wrapper for run()-style code
export default {
  async fetch(request, env) {
    const { run } = await import("./user-code.js");
    const result = await run(env);
    return Response.json({ result });
  }
};
```

### 5.5 Validation Rules

The server MUST validate input before spawning a Dynamic Worker:

1. `code` MUST NOT be empty and MUST NOT exceed 512 KB.
2. `bindings` entries MUST correspond to services the user's resolved Google account has authorized scopes for. If the account lacks Drive scopes and `DRIVE` is requested, the server MUST return an error listing the missing scopes.
3. `account` MUST be validated per [spec/03-multi-account.md] Section 5 (account resolution).
4. `timeout_ms` MUST be clamped to the range [1000, 30000].
5. The server SHOULD reject code containing obvious indicators of abuse (e.g., `eval()`, `Function()` constructor) as a defense-in-depth measure. However, the primary security boundary is the isolate sandbox plus capability binding — not code scanning.

---

## 6. Capability Binding Architecture

### 6.1 Design Principle: Constructive Grants

Dynamic Workers follow the **Cap'n Web** security model. Instead of granting broad access and restricting it, the parent grants **only the specific capabilities** the child needs:

```
Traditional sandbox:    block_everything() → poke_holes()   // error-prone
Cap'n Web approach:     grant_nothing() → attach_stubs()     // secure by default
```

A Dynamic Worker literally **cannot** perform any action it was not given a stub for. There are no ambient capabilities — no global `fetch()` (unless `allow_network: true`), no KV bindings, no secrets, no `ctx.env`.

### 6.2 WorkerEntrypoint Classes

The parent Worker MUST export one `WorkerEntrypoint` class per Google Workspace service. Each class receives per-user context via `ctx.props`.

```typescript
interface UserProps {
  userId: string;         // WorkOS user ID (from JWT sub claim)
  accountEmail: string;   // Google account email
  sessionId: string;      // MCP session ID for audit correlation
}
```

#### 6.2.1 DriveAPI

```typescript
export class DriveAPI extends WorkerEntrypoint<Env, UserProps> {
  // Files
  async listFiles(params: {
    q?: string; pageSize?: number; pageToken?: string;
    fields?: string; orderBy?: string;
  }): Promise<FileListResponse>

  async getFile(fileId: string, params?: {
    fields?: string; alt?: "media";
  }): Promise<FileResource | ArrayBuffer>

  async createFile(metadata: {
    name: string; mimeType?: string; parents?: string[];
  }, content?: ArrayBuffer): Promise<FileResource>

  async updateFile(fileId: string, metadata: Partial<FileMetadata>,
    content?: ArrayBuffer): Promise<FileResource>

  async deleteFile(fileId: string): Promise<void>

  async copyFile(fileId: string, metadata?: {
    name?: string; parents?: string[];
  }): Promise<FileResource>

  // Permissions
  async listPermissions(fileId: string): Promise<PermissionList>
  async createPermission(fileId: string, permission: {
    role: string; type: string; emailAddress?: string;
  }): Promise<Permission>
  async deletePermission(fileId: string, permissionId: string): Promise<void>

  // Export
  async exportFile(fileId: string, mimeType: string): Promise<ArrayBuffer>
}
```

#### 6.2.2 GmailAPI

```typescript
export class GmailAPI extends WorkerEntrypoint<Env, UserProps> {
  async listMessages(params?: {
    q?: string; maxResults?: number; pageToken?: string;
    labelIds?: string[];
  }): Promise<MessageListResponse>

  async getMessage(messageId: string, params?: {
    format?: "full" | "metadata" | "minimal" | "raw";
  }): Promise<Message>

  async sendMessage(message: {
    to: string; subject: string; body: string;
    cc?: string; bcc?: string; mimeType?: "text/plain" | "text/html";
    attachments?: Array<{ filename: string; content: ArrayBuffer; mimeType: string }>;
  }): Promise<Message>

  async trashMessage(messageId: string): Promise<void>
  async untrashMessage(messageId: string): Promise<void>
  async deleteMessage(messageId: string): Promise<void>

  async listLabels(): Promise<LabelList>
  async modifyLabels(messageId: string, addLabelIds?: string[],
    removeLabelIds?: string[]): Promise<void>

  async listDrafts(): Promise<DraftList>
  async createDraft(message: DraftMessage): Promise<Draft>
  async sendDraft(draftId: string): Promise<Message>
}
```

#### 6.2.3 SheetsAPI

```typescript
export class SheetsAPI extends WorkerEntrypoint<Env, UserProps> {
  async getSpreadsheet(spreadsheetId: string, params?: {
    ranges?: string[]; includeGridData?: boolean;
  }): Promise<Spreadsheet>

  async getValues(spreadsheetId: string, range: string, params?: {
    majorDimension?: "ROWS" | "COLUMNS";
    valueRenderOption?: "FORMATTED_VALUE" | "UNFORMATTED_VALUE" | "FORMULA";
  }): Promise<ValueRange>

  async updateValues(spreadsheetId: string, range: string,
    values: any[][], params?: {
    valueInputOption?: "RAW" | "USER_ENTERED";
  }): Promise<UpdateValuesResponse>

  async appendValues(spreadsheetId: string, range: string,
    values: any[][], params?: {
    valueInputOption?: "RAW" | "USER_ENTERED";
  }): Promise<AppendValuesResponse>

  async batchGetValues(spreadsheetId: string,
    ranges: string[]): Promise<BatchGetValuesResponse>

  async batchUpdateValues(spreadsheetId: string,
    data: Array<{ range: string; values: any[][] }>,
    params?: { valueInputOption?: "RAW" | "USER_ENTERED" }
  ): Promise<BatchUpdateValuesResponse>

  async batchUpdate(spreadsheetId: string,
    requests: SpreadsheetRequest[]): Promise<BatchUpdateResponse>

  async createSpreadsheet(properties: {
    title: string; sheets?: SheetProperties[];
  }): Promise<Spreadsheet>
}
```

#### 6.2.4 CalendarAPI

```typescript
export class CalendarAPI extends WorkerEntrypoint<Env, UserProps> {
  async listCalendars(): Promise<CalendarList>

  async listEvents(calendarId: string, params?: {
    timeMin?: string; timeMax?: string; maxResults?: number;
    q?: string; pageToken?: string; singleEvents?: boolean;
    orderBy?: "startTime" | "updated";
  }): Promise<EventList>

  async getEvent(calendarId: string, eventId: string): Promise<Event>

  async createEvent(calendarId: string, event: {
    summary: string; start: EventDateTime; end: EventDateTime;
    description?: string; location?: string;
    attendees?: Array<{ email: string }>;
  }): Promise<Event>

  async updateEvent(calendarId: string, eventId: string,
    event: Partial<EventData>): Promise<Event>

  async deleteEvent(calendarId: string, eventId: string): Promise<void>

  async listFreeBusy(params: {
    timeMin: string; timeMax: string;
    items: Array<{ id: string }>;
  }): Promise<FreeBusyResponse>
}
```

#### 6.2.5 DocsAPI

```typescript
export class DocsAPI extends WorkerEntrypoint<Env, UserProps> {
  async getDocument(documentId: string): Promise<Document>

  async createDocument(title: string): Promise<Document>

  async batchUpdate(documentId: string,
    requests: DocumentRequest[]): Promise<BatchUpdateResponse>
}
```

Additional capability classes (SlidesAPI, TasksAPI, AdminAPI) follow the same pattern. Each class MUST:

1. Validate all input parameters before making API calls.
2. Resolve the Google access token via the Credential Manager (see [spec/03-multi-account.md]).
3. Use `this.ctx.props.userId` and `this.ctx.props.accountEmail` for credential lookup — never accept identity from the child.
4. Log every API call to the audit trail (service, method, status, latency).
5. Enforce per-user rate limits (see [spec/07-infrastructure.md] Section 8).

### 6.3 Binding Assembly

The Spawner Layer assembles capability stubs based on the `bindings` array:

```typescript
function assembleBindings(
  ctx: DurableObjectState,
  bindings: string[],
  userProps: UserProps
): Record<string, Fetcher> {
  const env: Record<string, Fetcher> = {};

  const BINDING_MAP: Record<string, string> = {
    DRIVE:    "DriveAPI",
    GMAIL:    "GmailAPI",
    SHEETS:   "SheetsAPI",
    CALENDAR: "CalendarAPI",
    DOCS:     "DocsAPI",
    SLIDES:   "SlidesAPI",
    TASKS:    "TasksAPI",
    ADMIN:    "AdminAPI",
  };

  for (const binding of bindings) {
    const className = BINDING_MAP[binding];
    if (!className) continue;
    env[binding] = ctx.exports[className]({ props: userProps });
  }

  return env;
}
```

---

## 7. Egress Control

### 7.1 globalOutbound Configuration

Every Dynamic Worker's outbound network access is controlled via the `globalOutbound` field on `WorkerCode`:

| `allow_network` param | `globalOutbound` value | Effect |
|----------------------|----------------------|--------|
| `false` (default) | `null` | **Total network isolation.** `fetch()` and `connect()` throw `TypeError`. |
| `true` | `HttpGateway` stub | All traffic routed through the gateway. |

The server MUST default to `globalOutbound: null`. Network access is opt-in.

### 7.2 HttpGateway WorkerEntrypoint

```typescript
export class HttpGateway extends WorkerEntrypoint<Env, GatewayProps> {
  // GatewayProps: { userId, accountEmail, sessionId, executionId }

  private static readonly ALLOWED_HOSTS = new Set([
    "www.googleapis.com",
    "googleapis.com",
    "sheets.googleapis.com",
    "gmail.googleapis.com",
    "drive.googleapis.com",
    "docs.googleapis.com",
    "slides.googleapis.com",
    "calendar-json.googleapis.com",
    "content-sheets.googleapis.com",
    "storage.googleapis.com",
    "oauth2.googleapis.com",
    "people.googleapis.com",
    "admin.googleapis.com",
    "tasks.googleapis.com",
  ]);

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    // 1. Domain allowlist enforcement
    if (!HttpGateway.ALLOWED_HOSTS.has(url.hostname)) {
      await this.auditLog("blocked", url.hostname, request.method);
      return new Response(JSON.stringify({
        error: "network_blocked",
        message: `Outbound requests to ${url.hostname} are not permitted. ` +
                 `Only Google API hosts (*.googleapis.com) are allowed.`,
      }), { status: 403, headers: { "Content-Type": "application/json" } });
    }

    // 2. Strip any existing Authorization header (defense-in-depth)
    const headers = new Headers(request.headers);
    headers.delete("Authorization");

    // 3. Inject per-user Google OAuth token
    const token = await this.getGoogleToken();
    headers.set("Authorization", `Bearer ${token}`);

    // 4. Forward request
    const start = Date.now();
    const response = await fetch(new Request(url.toString(), {
      method: request.method,
      headers,
      body: request.body,
    }));
    const latency = Date.now() - start;

    // 5. Audit log
    await this.auditLog("allowed", url.hostname, request.method,
      url.pathname, response.status, latency);

    return response;
  }

  private async getGoogleToken(): Promise<string> {
    // Delegates to Credential Manager via parent bindings
    // Uses this.ctx.props.userId + this.ctx.props.accountEmail
    // See spec/03-multi-account.md Section 5
  }

  private async auditLog(
    action: "allowed" | "blocked",
    hostname: string, method: string,
    path?: string, status?: number, latencyMs?: number
  ): Promise<void> {
    // Writes to Analytics Engine or D1 audit_log
    // See spec/07-infrastructure.md Section 9
  }
}
```

### 7.3 Security Properties

The egress control layer provides three guarantees:

1. **Domain restriction**: Dynamic code can only reach `*.googleapis.com`. No data exfiltration to arbitrary hosts.
2. **Credential injection**: The Google OAuth token is injected by the gateway, never visible to dynamic code. The gateway strips any `Authorization` header the child attempts to set.
3. **Audit completeness**: Every outbound request — allowed or blocked — is logged with user ID, session ID, execution ID, method, host, path, status, and latency.

### 7.4 Allowlist Maintenance

The allowlist in Section 7.2 covers standard Google Workspace API hosts. When the GWS MCP server adds support for new Google services:

1. Add the service's API host to `HttpGateway.ALLOWED_HOSTS`.
2. Add the corresponding capability class (e.g., `MeetAPI`).
3. Update the `bindings` enum in the tool input schema.

The allowlist MUST NOT include wildcard patterns (e.g., `*.googleapis.com`) because some `googleapis.com` subdomains serve user content (e.g., `lh3.googleusercontent.com` is proxied through `googleapis.com` paths). Explicit enumeration is required.

---

## 8. Dynamic Worker Lifecycle

### 8.1 Spawning (One-Shot Execution)

For `google_workspace_execute_code` calls, the server uses `env.LOADER.load()` — a fresh isolate per execution:

```typescript
async function executeCode(
  env: Env,
  ctx: DurableObjectState,
  params: ExecuteCodeParams,
  userProps: UserProps
): Promise<ExecutionResult> {
  const executionId = crypto.randomUUID();
  const startTime = Date.now();

  // 1. Assemble WorkerCode
  const workerCode: WorkerCode = {
    compatibilityDate: "2026-04-01",
    compatibilityFlags: ["nodejs_compat"],
    mainModule: "main.js",
    modules: buildModules(params.code, params.language),
    env: assembleBindings(ctx, params.bindings, userProps),
    globalOutbound: params.allow_network
      ? ctx.exports.HttpGateway({
          props: { ...userProps, executionId }
        })
      : null,
    tails: [
      ctx.exports.ExecutionTailWorker({
        props: { executionId }
      })
    ],
  };

  // 2. Spawn Dynamic Worker
  const worker = env.LOADER.load(workerCode);
  const entrypoint = worker.getEntrypoint();

  // 3. Execute with timeout
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(),
    params.timeout_ms
  );

  try {
    const response = await entrypoint.fetch(
      new Request("https://internal/run"),
      { signal: controller.signal }
    );
    clearTimeout(timer);

    // 4. Collect results
    const body = await response.json();
    const logs = await collectLogs(executionId);
    const apiCalls = await collectApiCalls(executionId);

    return {
      result: body.result ?? body,
      logs,
      api_calls: apiCalls,
      duration_ms: Date.now() - startTime,
    };
  } catch (err) {
    clearTimeout(timer);
    return {
      error: {
        name: err.name,
        message: err.message,
        stack: err.stack,
      },
      logs: await collectLogs(executionId),
      api_calls: await collectApiCalls(executionId),
      duration_ms: Date.now() - startTime,
    };
  }
}
```

### 8.2 Cached Execution (Automations)

For user-defined automations (Phase 3), the server uses `env.LOADER.get()` with a stable ID to reuse warm isolates:

```typescript
const automationId = `automation:${automation.id}:v${automation.version}`;

const worker = env.LOADER.get(automationId, async () => ({
  compatibilityDate: "2026-04-01",
  mainModule: "main.js",
  modules: buildModules(automation.code, automation.language),
  env: assembleBindings(ctx, automation.bindings, userProps),
  globalOutbound: ctx.exports.HttpGateway({
    props: { ...userProps, executionId: crypto.randomUUID() }
  }),
  tails: [ctx.exports.ExecutionTailWorker({ props: { executionId } })],
}));
```

The ID MUST encode the code version. When automation code is updated, the version increments, producing a new ID and forcing a fresh isolate.

### 8.3 TypeScript Compilation

When `language` is `"typescript"`, the Spawner MUST transpile code before loading:

```typescript
import { bundle } from "@cloudflare/worker-bundler";

function buildModules(
  code: string,
  language: "javascript" | "typescript"
): Record<string, { js: string } | { text: string }> {
  if (language === "typescript") {
    const result = bundle({
      entrypoint: "main.ts",
      modules: { "main.ts": code },
      target: "es2022",
    });
    return { "main.js": { js: result.code } };
  }
  return { "main.js": { js: code } };
}
```

The `@cloudflare/worker-bundler` package runs at runtime in the parent Worker. It strips type annotations and resolves imports. It does NOT perform type checking — the TypeScript MUST be structurally valid but type errors are not caught at compile time.

---

## 9. Durable Object Facets (Per-User Automation State)

### 9.1 Supervisor DO Architecture

Each user's automation lifecycle is managed by a **Supervisor Durable Object**, keyed by WorkOS user ID:

```
UserSupervisor DO (id: idFromName(userId))
│
├── this.ctx.storage.sql   ← supervisor's own SQLite (metadata)
│   ├── automations table
│   └── execution_history table
│
├── Facet "scratch"        ← temporary workspace for code mode
│   └── isolated SQLite DB (ephemeral state)
│
├── Facet "auto-{id}-v{n}" ← per-automation persistent state
│   └── isolated SQLite DB (automation state)
│
└── Facet "auto-{id}-v{n}" ← another automation
    └── isolated SQLite DB
```

### 9.2 Facet Lifecycle

```typescript
export class UserSupervisor extends DurableObject<Env> {
  // Create or resume a facet for an automation
  async runAutomation(
    automationId: string,
    version: number,
    code: WorkerCode
  ): Promise<Response> {
    const facetName = `auto-${automationId}-v${version}`;

    const facet = this.ctx.facets.get(facetName, async () => {
      const worker = this.env.LOADER.get(
        `${facetName}`,
        async () => code
      );
      const appClass = worker.getDurableObjectClass("AutomationState");
      return { class: appClass };
    });

    return facet.fetch(new Request("https://internal/run"));
  }

  // Abort a running facet (preserves storage)
  async pauseAutomation(automationId: string, version: number): Promise<void> {
    const facetName = `auto-${automationId}-v${version}`;
    this.ctx.facets.abort(facetName, "User paused automation");
  }

  // Delete facet and its storage permanently
  async deleteAutomationState(
    automationId: string,
    version: number
  ): Promise<void> {
    const facetName = `auto-${automationId}-v${version}`;
    this.ctx.facets.delete(facetName);
  }
}
```

### 9.3 Storage Isolation Model

DO Facets provide **bidirectional isolation**:

| Access Direction | Permitted? |
|-----------------|-----------|
| Supervisor → Facet SQL | ❌ No. The supervisor cannot read facet databases. |
| Facet → Supervisor SQL | ❌ No. The facet cannot read the supervisor's database. |
| Facet A → Facet B SQL | ❌ No. Facets are mutually isolated. |
| Facet → env bindings | Only what was passed via `WorkerCode.env`. |

This means:
- A malicious automation script cannot read another automation's saved state.
- The supervisor manages metadata (which automations exist, their schedules) but cannot access the internal state of running automations.
- Automation state is private to the automation's code.

### 9.4 Scratch Facet (Code Mode)

For one-shot `google_workspace_execute_code` calls, the server MAY allocate a `scratch` facet per execution if the code needs persistent state within a single session. The scratch facet is deleted when the MCP session ends.

---

## 10. User-Defined Automations (Phase 3)

### 10.1 Automation Storage Schema

Automation metadata is stored in D1 (see [spec/07-infrastructure.md] Section 6 for full DDL):

```sql
CREATE TABLE automations (
  id            TEXT PRIMARY KEY,          -- ULID
  user_id       TEXT NOT NULL,             -- WorkOS user ID
  name          TEXT NOT NULL,             -- Human-readable name
  description   TEXT,                      -- Optional description
  code          TEXT NOT NULL,             -- JavaScript/TypeScript source
  language      TEXT NOT NULL DEFAULT 'javascript',
  bindings      TEXT NOT NULL DEFAULT '[]', -- JSON array of binding names
  account_email TEXT NOT NULL,             -- Google account to scope to
  schedule      TEXT,                      -- Cron expression (null = manual only)
  next_run_at   TEXT,                      -- ISO 8601; concrete next-run
                                           -- timestamp computed from `schedule`
                                           -- in application code
  version       INTEGER NOT NULL DEFAULT 1,
  status        TEXT NOT NULL DEFAULT 'active',
    -- active | paused | error | needs_reauth
  last_run_at   TEXT,                      -- ISO 8601
  last_run_status TEXT,                    -- success | error | timeout
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at    TEXT NOT NULL DEFAULT (datetime('now')),

  CONSTRAINT fk_user FOREIGN KEY (user_id)
    REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX idx_automations_user ON automations(user_id);
CREATE INDEX idx_automations_next_run ON automations(next_run_at)
  WHERE next_run_at IS NOT NULL AND status = 'active';
```

**Scheduling model.** D1 does not provide cron-expression helpers. The server
MUST compute `next_run_at` in application code (using a cron-parser library)
at two points: when an automation is created or its `schedule` changes, and
at the end of each run. The cron-trigger handler queries on this concrete
timestamp — it MUST NOT rely on SQL cron helpers.

### 10.2 Cron-Triggered Execution

Cloudflare Workers support [Cron Triggers](https://developers.cloudflare.com/workers/configuration/cron-triggers/) that fire `scheduled` events. The MCP server Worker uses a single cron trigger to poll for due automations:

```typescript
export default {
  async scheduled(event: ScheduledEvent, env: Env, ctx: ExecutionContext) {
    // Query D1 for automations due to run
    const due = await env.DB.prepare(`
      SELECT id, user_id, code, language, bindings, account_email, version
      FROM automations
      WHERE next_run_at IS NOT NULL
        AND status = 'active'
        AND next_run_at <= datetime('now')
      ORDER BY next_run_at ASC
      LIMIT 50
    `).all();

    for (const automation of due.results) {
      // Route to user's Supervisor DO
      const doId = env.USER_SUPERVISOR.idFromName(automation.user_id);
      const stub = env.USER_SUPERVISOR.get(doId);

      ctx.waitUntil(
        stub.fetch(new Request("https://internal/run-automation", {
          method: "POST",
          body: JSON.stringify(automation),
        }))
      );
    }
  },
};
```

```jsonc
// wrangler.jsonc — cron trigger
{
  "triggers": {
    "crons": ["*/5 * * * *"]  // Every 5 minutes
  }
}
```

**Scheduling resolution**: Cron triggers fire at most once per minute. The server polls every 5 minutes and processes any automations whose schedule has elapsed since `last_run_at`. This gives 0–5 minute jitter on automation execution, which is acceptable for Google Workspace workflows.

### 10.3 Automation MCP Tools

#### `automation.save`

```json
{
  "type": "object",
  "required": ["name", "code"],
  "properties": {
    "id": {
      "type": "string",
      "description": "Automation ID for updates. Omit to create new."
    },
    "name": { "type": "string", "maxLength": 256 },
    "description": { "type": "string", "maxLength": 4096 },
    "code": { "type": "string", "maxLength": 524288 },
    "language": { "type": "string", "enum": ["javascript", "typescript"], "default": "javascript" },
    "bindings": {
      "type": "array",
      "items": { "type": "string", "enum": ["DRIVE","GMAIL","SHEETS","CALENDAR","DOCS","SLIDES","TASKS","ADMIN"] }
    },
    "account": { "type": "string", "format": "email" },
    "schedule": {
      "type": "string",
      "description": "Cron expression (e.g., '0 9 * * 1' for every Monday at 9am). Null or omitted for manual-only."
    }
  }
}
```

Returns: `{ id, name, version, status, schedule }`.

When updating an existing automation (`id` provided), the server MUST increment `version`. This invalidates the cached Dynamic Worker isolate (see Section 8.2).

#### `automation.list`

```json
{
  "type": "object",
  "properties": {
    "status": { "type": "string", "enum": ["active", "paused", "error", "needs_reauth"] },
    "limit": { "type": "integer", "minimum": 1, "maximum": 100, "default": 20 },
    "offset": { "type": "integer", "minimum": 0, "default": 0 }
  }
}
```

Returns: `{ automations: [...], total }`.

#### `automation.run`

```json
{
  "type": "object",
  "required": ["id"],
  "properties": {
    "id": { "type": "string", "description": "Automation ID to execute immediately." }
  }
}
```

Returns: same output schema as `google_workspace_execute_code` (Section 5.3).

#### `automation.delete`

```json
{
  "type": "object",
  "required": ["id"],
  "properties": {
    "id": { "type": "string" }
  }
}
```

Deletes the automation from D1, aborts any running facet, and deletes the facet's storage. Returns: `{ success: true }`.

### 10.4 Automation Status Transitions

```
                  ┌─────────────────────────┐
                  │                         │
     save()       ▼       pause()           │
  ──────────► [active] ──────────► [paused] │
                  │                    │     │
                  │ execution error    │     │
                  ▼                    │     │
              [error] ◄───────────────┘     │
                  │       resume()          │
                  │       (after fix)       │
                  └─────────────────────────┘
                        
                  │ Google auth revoked
                  ▼
           [needs_reauth]
                  │ user re-authenticates
                  ▼
              [active]
```

---

## 11. Security Model

### 11.1 Threat Model

| Threat | Vector | Mitigation |
|--------|--------|-----------|
| Credential theft | Dynamic code reads Google tokens | Tokens held in parent; capability stubs are RPC proxies. `ctx.props` properties are NOT accessible to the child. |
| Data exfiltration | Dynamic code sends data to attacker server | `globalOutbound: null` (default) or HttpGateway restricting to `*.googleapis.com`. |
| Cross-tenant access | Dynamic code accesses another user's data | Capability stubs are scoped via `ctx.props.userId`; parent validates identity per-request. |
| Denial of service | Infinite loop or memory exhaustion | CPU time limit (30s max on paid plan); `timeout_ms` parameter with 30s cap; V8 isolate memory limits (128MB). |
| Code injection in parent | Dynamic code escapes isolate | V8 isolate boundary; no shared memory with parent; separate address space. Cloudflare's production security model. |
| Persistent compromise | Malicious code modifies cached isolate | `load()` creates a fresh isolate per execution. `get()` uses version-tagged IDs — code changes force new isolate. |
| State poisoning | Automation writes malicious state to facet | Facet storage is isolated; only the same automation version can read it. Version bumps create new facets. |
| Token leakage via logs | Dynamic code logs the injected Bearer token | HttpGateway injects tokens at the gateway level, after the child's `fetch()` call. The child never sees the token string. |

### 11.2 Defense-in-Depth Layers

```
Layer 1: Input validation (code size, binding authorization, timeout limits)
Layer 2: V8 isolate boundary (separate address space, no shared memory)
Layer 3: Capability binding (constructive grants, no ambient capabilities)
Layer 4: Egress control (null outbound or allowlisted gateway)
Layer 5: Credential isolation (tokens in parent, injected by gateway)
Layer 6: Per-user scoping (ctx.props, validated by parent on every RPC call)
Layer 7: Audit logging (every API call, every egress attempt logged)
Layer 8: Time/resource limits (CPU cap, wall-clock timeout, memory cap)
```

### 11.3 Capability Class Security Requirements

Every `WorkerEntrypoint` capability class MUST:

1. **Validate all inputs** from the child. Treat all parameters as untrusted. Apply the same validation rules as [spec/05-execution.md] — path traversal checks, resource name validation, URL encoding.
2. **Never trust identity from the child.** The user identity comes from `this.ctx.props`, set by the parent during stub construction.
3. **Rate-limit per user.** Each capability call decrements the user's rate limit budget (see [spec/07-infrastructure.md] Section 8).
4. **Log for audit.** Every capability call MUST be recorded: `{userId, accountEmail, service, method, timestamp, latency, status}`.
5. **Handle errors gracefully.** Google API errors MUST be translated to structured error responses, not re-thrown as raw exceptions that might leak internal details.

---

## 12. Observability

### 12.1 Tail Worker for Dynamic Worker Logs

Dynamic Worker `console.*` output is NOT captured by the parent's log pipeline. A **Tail Worker** MUST be attached to every Dynamic Worker execution:

```typescript
export class ExecutionTailWorker extends WorkerEntrypoint<Env, TailProps> {
  // TailProps: { executionId: string }

  async tail(events: TailEvent[]): Promise<void> {
    for (const event of events) {
      for (const log of event.logs) {
        // Write to Analytics Engine for aggregation
        this.env.ANALYTICS.writeDataPoint({
          blobs: [
            this.ctx.props.executionId,
            log.level,
            log.message.slice(0, 4096),
          ],
          indexes: [this.ctx.props.executionId],
        });

        // Also write to structured log via console (captured by Workers Logs)
        console.log(JSON.stringify({
          source: "dynamic-worker",
          executionId: this.ctx.props.executionId,
          level: log.level,
          message: log.message,
          timestamp: log.timestamp,
        }));
      }
    }
  }
}
```

### 12.2 Execution Metrics

The server MUST track and expose the following metrics per execution:

| Metric | Source | Purpose |
|--------|--------|---------|
| `duration_ms` | Wall-clock in Spawner | End-to-end execution time |
| `cpu_ms` | Workers runtime billing data | Actual compute consumed |
| `api_call_count` | Capability class audit logs | API call volume |
| `api_error_count` | Capability class audit logs | Error rate |
| `egress_blocked_count` | HttpGateway audit logs | Abuse indicator |
| `code_size_bytes` | Input validation | Resource consumption |
| `bindings_requested` | Input parameters | Usage patterns |

These MUST be written to Analytics Engine (see [spec/07-infrastructure.md] Section 9.3) and included in the tool's output response.

---

## 13. Pricing Implications

### 13.1 Cost Model

| Resource | Charge | Notes |
|----------|--------|-------|
| Dynamic Workers created/day | $0.002/DW/day (not yet active) | Use `get()` with stable IDs for automations to minimize creation count |
| Requests | $0.30/million | Standard Workers pricing |
| CPU time | $0.02/million ms | Includes DW startup time |
| KV reads/writes | $0.50/million reads, $5.00/million writes | For automation metadata |
| D1 reads | $0.001/million rows | For automation queries |
| DO duration | $0.001/GB-month | For Supervisor DOs |

### 13.2 Cost Optimization Strategies

1. **Use `get()` for automations**: Cached isolates avoid re-creation charges and reduce cold start latency.
2. **Use `load()` for code mode**: One-shot execution doesn't benefit from caching; fresh isolates are cleaner.
3. **Batch API calls in capability classes**: Where possible, capability methods SHOULD batch Google API calls (e.g., `batchGetValues` instead of N `getValues` calls).
4. **Timeout enforcement**: The `timeout_ms` parameter prevents runaway CPU consumption.

---

## 14. Conformance Checklist

### 14.1 Phase 2: Code Mode (Required)

- [ ] `google_workspace_execute_code` tool registered with correct schema and annotations
- [ ] Input validation: code size, binding authorization, timeout clamping
- [ ] `WorkerCode` assembly with capability stubs, egress control, and tail worker
- [ ] `env.LOADER.load()` spawning with timeout enforcement
- [ ] Capability classes for Drive, Gmail, Sheets, Calendar, Docs (minimum viable set)
- [ ] Each capability class validates inputs, injects credentials, rate-limits, and audit-logs
- [ ] HttpGateway restricts outbound to enumerated `*.googleapis.com` hosts
- [ ] HttpGateway injects per-user Bearer token and strips child-set Authorization headers
- [ ] `globalOutbound: null` when `allow_network` is false
- [ ] Tail Worker captures Dynamic Worker console output
- [ ] Structured execution result with result, logs, api_calls, duration_ms, error
- [ ] TypeScript compilation via `@cloudflare/worker-bundler` when `language` is `typescript`

### 14.2 Phase 3: Automations (Required)

- [ ] `automation.save` tool with validation and version incrementing
- [ ] `automation.list` tool with filtering and pagination
- [ ] `automation.run` tool for manual execution
- [ ] `automation.delete` tool with facet cleanup
- [ ] D1 `automations` table with schema per Section 10.1
- [ ] Cron trigger polling for scheduled automations
- [ ] Supervisor DO with facet lifecycle management
- [ ] `env.LOADER.get()` with version-tagged IDs for cached automation isolates
- [ ] Automation status transitions (active → paused → error → needs_reauth)

### 14.3 Security (Required)

- [ ] No capability is granted unless explicitly requested via `bindings` parameter
- [ ] `globalOutbound` defaults to `null` (total isolation)
- [ ] HttpGateway uses explicit allowlist, not wildcard patterns
- [ ] Capability classes never expose credentials to child isolate
- [ ] All egress attempts (allowed and blocked) are audit-logged
- [ ] CPU and wall-clock timeout enforced on every execution
- [ ] Facet storage is bidirectionally isolated from supervisor and other facets

### 14.4 Observability (Required)

- [ ] Tail Worker attached to every Dynamic Worker execution
- [ ] Execution metrics written to Analytics Engine
- [ ] API call audit trail persisted with correlation IDs
- [ ] Structured logs emitted for every execution (start, complete, error, timeout)

---

## 15. Open Questions

1. **Python support**: Cloudflare Dynamic Workers support Python, but with slower cold starts. Should we support `language: "python"` in Phase 2 or defer?
2. **Code signing**: Should user-saved automations be signed to prevent tampering? The D1 storage is controlled by us, so the threat is internal.
3. **Shared automations**: Should users be able to share automations within a WorkOS organization? This would require cross-user facet access patterns.
4. **Capability versioning**: When we add methods to a capability class, do existing automations see the new methods? Yes (stubs are resolved at call time), but should we offer pinned capability versions?
5. **Multi-account in automations**: An automation is scoped to one Google account (`account_email`). Should automations support multi-account orchestration (e.g., "copy file from work Drive to personal Drive")?
6. **Execution quotas**: Beyond rate limiting, should each user have a daily execution budget (e.g., 100 code mode executions/day)?
