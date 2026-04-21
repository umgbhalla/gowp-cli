/**
 * Onboarding + admin console HTTP routes.
 * Owned by: onboarding UI worker.
 * Spec: docs/spec/00-overview.md §7 (Hosted surfaces), analysis/prod-onboarding.md.
 */
import type { Hono } from "hono";
import type { HonoBindings } from "../env";

export function mountOnboardingRoutes(app: Hono<HonoBindings>): void {
  // Landing page. Static HTML served from ./public/ in prod via ASSETS binding.
  app.get("/", (c) =>
    c.html(`<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>GWS MCP (alpha)</title>
    <meta name="viewport" content="width=device-width,initial-scale=1" />
    <style>
      body { font: 15px/1.5 ui-sans-serif, system-ui; max-width: 640px; margin: 4rem auto; padding: 0 1rem; color: #111; }
      code { background: #f4f4f5; padding: 0.1rem 0.4rem; border-radius: 4px; }
      a { color: #2563eb; }
      .pill { display: inline-block; background: #fef3c7; color: #92400e; padding: 2px 8px; border-radius: 999px; font-size: 12px; }
    </style>
  </head>
  <body>
    <h1>GWS MCP <span class="pill">alpha</span></h1>
    <p>Connect Google Workspace to Claude, Cursor, and ChatGPT.
       No CLI, no Google Cloud setup — just sign in, connect your Google
       account, and paste one URL into your AI host.</p>
    <p><a href="/auth/google/start?scopes=drive.readonly">Get started →</a></p>
    <hr />
    <h3>For operators</h3>
    <ul>
      <li><code>GET /healthz</code> — health</li>
      <li><code>GET /version</code> — version + protocol</li>
      <li><code>GET /.well-known/oauth-protected-resource</code> — MCP PRM</li>
      <li><code>ALL /mcp</code> — MCP Streamable HTTP (bearer auth required)</li>
    </ul>
  </body>
</html>`),
  );

  // Post-login console — TODO(onboarding worker).
  app.get("/app", (c) =>
    c.json({ todo: "onboarding worker — build admin console" }, 501),
  );
}
