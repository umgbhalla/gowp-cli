/**
 * MCP server factory + request dispatcher.
 *
 * Owned by: mcp-core worker.
 * Other workers fill in:
 *   - src/mcp/tools/*           → discovery+tools worker
 *   - src/auth/mcp_oauth.ts     → auth worker (principal resolution)
 *   - src/storage/session_do.ts → mcp-core worker (this one)
 */
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { ListToolsRequestSchema, CallToolRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import type { Context } from "hono";
import type { HonoBindings } from "../env";
import type { McpPrincipal } from "../auth/mcp_oauth";
import type { ToolContext } from "./tools/types";
import { registerTools } from "./tools";

export interface CreateMcpServerDeps {
  principal: McpPrincipal;
  getGoogleAccessToken: () => Promise<string>;
  logger?: ToolContext["logger"];
}

const defaultLogger: ToolContext["logger"] = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
};

/** Handle one MCP request (JSON-RPC) given an authenticated principal. */
export async function handleMcpRequest(
  c: Context<HonoBindings>,
  principal: McpPrincipal,
): Promise<Response> {
  const id = c.env.SESSION_AGENT.idFromName(principal.userId);
  const stub = c.env.SESSION_AGENT.get(id);

  const forwarded = new Request(c.req.raw.url, {
    method: c.req.raw.method,
    headers: c.req.raw.headers,
    body: c.req.raw.body,
  });
  forwarded.headers.set("x-gws-mcp-principal", JSON.stringify(principal));
  if (forwarded.method === "POST") {
    const accept = forwarded.headers.get("accept") ?? "*/*";
    if (!accept.includes("application/json") || !accept.includes("text/event-stream")) {
      forwarded.headers.set("accept", "application/json, text/event-stream");
    }
  }
  const res = await stub.fetch(forwarded);
  return new Response(res.body, {
    status: res.status,
    statusText: res.statusText,
    headers: new Headers(res.headers),
  });
}

export function createMcpServer(deps: CreateMcpServerDeps): Server {
  const tools = registerTools();
  const logger = deps.logger ?? defaultLogger;

  const server = new Server(
    { name: "gws-mcp", version: "0.1.0-alpha.0" },
    { capabilities: { tools: { listChanged: true } } },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: {
        type: "object",
        additionalProperties: true,
      },
    })),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const tool = tools.find((entry) => entry.name === request.params.name);
    if (!tool) {
      return {
        content: [{ type: "text", text: `Tool not found: ${request.params.name}` }],
        isError: true,
      };
    }

    try {
      const parsed = tool.inputSchema.parse((request.params.arguments ?? {}) as Record<string, unknown>);
      const googleAccessToken = await deps.getGoogleAccessToken();
      const ctx: ToolContext = {
        userId: deps.principal.userId,
        tenantId: deps.principal.tenantId,
        googleAccessToken,
        googleAccountEmail: deps.principal.email,
        logger,
      };
      const result = await tool.handler(parsed, ctx);
      return {
        content: [
          {
            type: "text",
            text: typeof result === "string" ? result : JSON.stringify(result, null, 2),
          },
        ],
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logger.error("mcp tool call failed", { tool: request.params.name, error: message });
      return {
        content: [{ type: "text", text: message }],
        isError: true,
      };
    }
  });

  return server;
}

/** Called once per SessionAgent instance to wire up tool handlers. */
export function bootstrapMcpServer(env: HonoBindings["Bindings"]) {
  void env;
  return { registerTools, createMcpServer };
}
