/**
 * MCP server factory + request dispatcher.
 *
 * Owned by: mcp-core worker.
 * Other workers fill in:
 *   - src/mcp/tools/*           → discovery+tools worker
 *   - src/auth/mcp_oauth.ts     → auth worker (principal resolution)
 *   - src/storage/session_do.ts → mcp-core worker (this one)
 */
import type { Context } from "hono";
import type { HonoBindings } from "../env";
import type { McpPrincipal } from "../auth/mcp_oauth";
import { registerTools } from "./tools";

/** Handle one MCP request (JSON-RPC) given an authenticated principal. */
export async function handleMcpRequest(
  c: Context<HonoBindings>,
  principal: McpPrincipal,
): Promise<Response> {
  // Route into the per-user SessionAgent Durable Object.
  // The DO owns MCP session state, JSON-RPC framing, and Google token refresh
  // serialization. Spec 03-multi-account.md §4 + 01-architecture.md §8.
  const id = c.env.SESSION_AGENT.idFromName(principal.userId);
  const stub = c.env.SESSION_AGENT.get(id);

  // Clone the request, attaching principal via headers for the DO side.
  const forwarded = new Request(c.req.raw.url, {
    method: c.req.raw.method,
    headers: c.req.raw.headers,
    body: c.req.raw.body,
  });
  forwarded.headers.set("x-gws-mcp-principal", JSON.stringify(principal));
  const res = await stub.fetch(forwarded);
  // DO sub-fetch responses have immutable headers. Rewrap so downstream
  // middleware (secureHeaders, logger) can append its own headers.
  return new Response(res.body, {
    status: res.status,
    statusText: res.statusText,
    headers: new Headers(res.headers),
  });
}

/** Called once per SessionAgent instance to wire up tool handlers. */
export function bootstrapMcpServer(env: HonoBindings["Bindings"]) {
  // The actual server instance is created inside the DO to keep state local.
  // See src/storage/session_do.ts.
  void env;
  return { registerTools };
}
