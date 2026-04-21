/**
 * Auth HTTP routes — owned by auth worker.
 *   GET  /.well-known/oauth-protected-resource    → PRM
 *   GET  /.well-known/oauth-authorization-server  → AS metadata (proxy/shim to WorkOS)
 *   GET  /auth/google/start                       → kick off Google OAuth link
 *   GET  /auth/google/callback                    → handle Google OAuth callback
 *   POST /auth/google/revoke                      → revoke linked Google account
 *   GET  /auth/session                            → current user session info
 */
import type { Hono } from "hono";
import type { HonoBindings } from "../env";

export function mountAuthRoutes(app: Hono<HonoBindings>): void {
  // Stubs — auth worker fills in.
  app.get("/.well-known/oauth-protected-resource", (c) =>
    c.json({
      resource: c.env.MCP_RESOURCE_URL,
      authorization_servers: [c.env.MCP_ISSUER_URL],
      bearer_methods_supported: ["header"],
      scopes_supported: ["mcp:tools", "google:drive", "google:gmail", "google:calendar"],
      resource_documentation: `${c.env.MCP_ISSUER_URL}/docs`,
    }),
  );

  app.get("/.well-known/oauth-authorization-server", (c) =>
    c.json({
      issuer: c.env.MCP_ISSUER_URL,
      authorization_endpoint: `${c.env.MCP_ISSUER_URL}/auth/authorize`,
      token_endpoint: `${c.env.MCP_ISSUER_URL}/auth/token`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"], // PKCE public client
    }),
  );

  app.get("/auth/google/start", (c) =>
    c.json({ todo: "auth worker — build Google OAuth kickoff" }, 501),
  );
  app.get("/auth/google/callback", (c) =>
    c.json({ todo: "auth worker — build Google OAuth callback" }, 501),
  );
  app.post("/auth/google/revoke", (c) =>
    c.json({ todo: "auth worker — revoke" }, 501),
  );
  app.get("/auth/session", (c) => c.json({ todo: "auth worker — session info" }, 501));
}
