/**
 * MCP Streamable HTTP transport mount.
 * Spec: docs/spec/01-architecture.md §5, docs/spec/02-auth.md §4.
 *
 * This file is a thin binder. Heavy lifting lives in:
 *   src/mcp/server.ts      → server factory (tools, resources, prompts)
 *   src/auth/mcp_oauth.ts  → OAuth-at-transport (401 + WWW-Authenticate)
 *   src/storage/session_do.ts → per-user DO
 */
import type { Hono } from "hono";
import type { HonoBindings } from "../env";
import { requireMcpBearer } from "../auth/mcp_oauth";
import { handleMcpRequest } from "./server";

export function mountMcpRoutes(app: Hono<HonoBindings>): void {
  // POST /mcp — JSON-RPC over HTTP (request/response + optional SSE stream).
  // GET  /mcp — SSE long-poll for server-initiated messages.
  // DELETE /mcp — terminate session.
  app.all("/mcp", async (c) => {
    const principal = await requireMcpBearer(c);
    return handleMcpRequest(c, principal);
  });
}
