/**
 * GWS MCP Server — Cloudflare Worker entrypoint.
 *
 * Request flow:
 *   client (MCP host)  ──▶  Worker (this file, Hono router)
 *                              │
 *                              ├─▶  /mcp          → MCP Streamable HTTP (src/mcp/transport.ts)
 *                              │                     ├─▶ SessionAgent DO (per-user state)
 *                              │                     └─▶ Google APIs (via src/discovery/*)
 *                              │
 *                              ├─▶  /auth/*       → Google OAuth flow (src/auth/google.ts)
 *                              ├─▶  /.well-known/*→ Protected Resource + AS metadata (src/auth/prm.ts)
 *                              └─▶  /             → Onboarding UI (src/onboarding/routes.ts)
 */
import { Hono } from "hono";
import { logger as honoLogger } from "hono/logger";
import { secureHeaders } from "hono/secure-headers";
import type { HonoBindings } from "./env";
import { mountMcpRoutes } from "./mcp/transport";
import { mountAuthRoutes } from "./auth/routes";
import { mountOnboardingRoutes } from "./onboarding/routes";
import { errorHandler } from "./lib/errors";

const app = new Hono<HonoBindings>();

app.use("*", honoLogger());
app.use("*", secureHeaders());

// Health / info.
app.get("/healthz", (c) =>
  c.json({ status: "ok", service: "gws-mcp", environment: c.env.ENVIRONMENT }),
);
app.get("/version", (c) =>
  c.json({ version: "0.1.0-alpha.0", protocol: "mcp/2025-11-25" }),
);

// Mount feature routers.
mountMcpRoutes(app);
mountAuthRoutes(app);
mountOnboardingRoutes(app);

app.onError(errorHandler);

export default {
  fetch: app.fetch,
} satisfies ExportedHandler<HonoBindings["Bindings"]>;

// Durable Object classes must be re-exported for the runtime to find them.
export { SessionAgent } from "./storage/session_do";
