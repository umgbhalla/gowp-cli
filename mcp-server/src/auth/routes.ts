import type { Hono } from "hono";
import type { HonoBindings } from "../env";
import { ValidationError } from "../lib/errors";
import { ulid } from "../lib/ids";
import { requireMcpBearer } from "./mcp_oauth";
import {
  buildGoogleAuthorizeUrl,
  exchangeGoogleCode,
  revokeGoogleToken,
} from "./google";
import { open, seal } from "../storage/crypto";

function defaultScopes(): string[] {
  return ["openid", "email", "profile"];
}

export function mountAuthRoutes(app: Hono<HonoBindings>): void {
  app.get("/.well-known/oauth-protected-resource", (c) =>
    c.json({
      resource: c.env.MCP_RESOURCE_URL,
      authorization_servers: [c.env.MCP_ISSUER_URL],
      bearer_methods_supported: ["header"],
      scopes_supported: ["openid", "profile", "email", "offline_access"],
      resource_name: "Google Workspace MCP Server",
      resource_documentation: `${c.env.MCP_ISSUER_URL}/docs`,
    }),
  );

  app.get("/.well-known/oauth-authorization-server", (c) =>
    c.json({
      issuer: c.env.MCP_ISSUER_URL,
      authorization_endpoint: `${c.env.MCP_ISSUER_URL}/authorize`,
      token_endpoint: `${c.env.MCP_ISSUER_URL}/oauth/token`,
      registration_endpoint: `${c.env.MCP_ISSUER_URL}/oauth/register`,
      jwks_uri: `${c.env.MCP_ISSUER_URL}/oauth2/jwks`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none", "client_secret_post", "private_key_jwt"],
      scopes_supported: ["openid", "profile", "email", "offline_access"],
      resource: c.env.MCP_RESOURCE_URL,
      client_id: c.env.WORKOS_CLIENT_ID,
    }),
  );

  app.get("/auth/google/start", async (c) => {
    const principal = await requireMcpBearer(c);
    const requestedScopes = c.req.query("scopes")?.split(/[\s,]+/).filter(Boolean) ?? defaultScopes();
    const returnTo = c.req.query("return_to");
    const { url } = await buildGoogleAuthorizeUrl(c.env, {
      userId: principal.userId,
      scopes: requestedScopes,
      ...(returnTo !== undefined ? { returnTo } : {}),
    });
    return c.redirect(url, 302);
  });

  app.get("/auth/google/callback", async (c) => {
    const code = c.req.query("code");
    const state = c.req.query("state");
    if (!code || !state) {
      throw new ValidationError("missing_google_callback_params");
    }

    const exchanged = await exchangeGoogleCode(c.env, code, state);
    if (!exchanged.refresh_token) {
      throw new ValidationError("missing_google_refresh_token");
    }

    const accountId = ulid();
    const sealed = await seal(c.env, exchanged.refresh_token, exchanged.user_id);
    const user = await c.env.DB.prepare(`SELECT tenant_id FROM users WHERE id = ?1`).bind(exchanged.user_id).first<{ tenant_id: string }>();
    if (!user) {
      throw new ValidationError("unknown_oauth_user");
    }

    const stub = c.env.SESSION_AGENT.get(c.env.SESSION_AGENT.idFromName(exchanged.user_id));
    const doResponse = await stub.fetch(new Request(new URL("/_do/put_google_credential", c.req.url), {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-gws-mcp-principal": JSON.stringify({ userId: exchanged.user_id, tenantId: user.tenant_id, email: exchanged.email, scopes: [] }),
      },
      body: JSON.stringify({
        accountId,
        googleSub: exchanged.google_sub,
        email: exchanged.email,
        encryptedRefresh: Array.from(sealed.ciphertext),
        refreshIv: Array.from(sealed.iv),
        scopes: exchanged.scopes,
      }),
    }));
    if (!doResponse.ok) {
      throw new Error(`session_agent_store_failed:${doResponse.status}`);
    }

    await c.env.DB.prepare(
      `INSERT INTO google_accounts (id, user_id, google_sub, email, scopes, is_default, status, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, COALESCE((SELECT CASE WHEN COUNT(*) = 0 THEN 1 ELSE 0 END FROM google_accounts WHERE user_id = ?2), 0), 'active', ?6, ?6)
       ON CONFLICT(user_id, google_sub) DO UPDATE SET email = excluded.email, scopes = excluded.scopes, status = 'active', updated_at = excluded.updated_at`,
    )
      .bind(accountId, exchanged.user_id, exchanged.google_sub, exchanged.email, JSON.stringify(exchanged.scopes), Date.now())
      .run();

    return c.redirect("/app", 302);
  });

  app.post("/auth/google/revoke", async (c) => {
    const principal = await requireMcpBearer(c);
    const body: { accountId?: string } = await c.req
      .json<{ accountId?: string }>()
      .catch(() => ({} as { accountId?: string }));
    if (!body.accountId) {
      throw new ValidationError("missing_account_id");
    }

    const account = await c.env.DB.prepare(
      `SELECT id, email FROM google_accounts WHERE id = ?1 AND user_id = ?2`,
    )
      .bind(body.accountId, principal.userId)
      .first<{ id: string; email: string }>();
    if (!account) {
      throw new ValidationError("unknown_google_account");
    }

    const stub = c.env.SESSION_AGENT.get(c.env.SESSION_AGENT.idFromName(principal.userId));
    const fetchRes = await stub.fetch(new Request(new URL("/_do/get_google_credential", c.req.url), {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-gws-mcp-principal": JSON.stringify(principal),
      },
      body: JSON.stringify({ accountId: account.id }),
    }));
    if (!fetchRes.ok) {
      throw new Error(`session_agent_read_failed:${fetchRes.status}`);
    }
    const stored = await fetchRes.json<{ encryptedRefresh: number[]; refreshIv: number[] }>();
    const refreshToken = await open(c.env, {
      ciphertext: new Uint8Array(stored.encryptedRefresh),
      iv: new Uint8Array(stored.refreshIv),
    }, principal.userId);

    await revokeGoogleToken(c.env, refreshToken);
    await c.env.DB.prepare(
      `UPDATE google_accounts SET status = 'revoked', updated_at = ?3 WHERE id = ?1 AND user_id = ?2`,
    ).bind(account.id, principal.userId, Date.now()).run();
    return c.json({ ok: true });
  });

  app.get("/auth/session", async (c) => {
    const auth = c.req.header("authorization");
    if (!auth) {
      return c.json({ error: "missing_bearer" }, 400);
    }
    const principal = await requireMcpBearer(c);
    return c.json(principal);
  });
}
