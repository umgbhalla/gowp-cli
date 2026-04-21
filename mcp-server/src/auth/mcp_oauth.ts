import type { Context } from "hono";
import type { HonoBindings } from "../env";
import { UnauthorizedError } from "../lib/errors";
import { ulid } from "../lib/ids";
import { verifyWorkosJwt } from "./workos";

export interface McpPrincipal {
  userId: string;
  tenantId: string;
  workosUserId?: string;
  email: string;
  scopes: string[];
  jti?: string;
  exp?: number;
}

function prmUrl(env: HonoBindings["Bindings"]): string {
  return `${env.MCP_ISSUER_URL}/.well-known/oauth-protected-resource`;
}

function invalidTokenHeader(env: HonoBindings["Bindings"], description: string): string {
  return `Bearer error="invalid_token", error_description="${description}", resource_metadata="${prmUrl(env)}"`;
}

async function ensurePrincipal(
  c: Context<HonoBindings>,
  claims: Awaited<ReturnType<typeof verifyWorkosJwt>>,
): Promise<McpPrincipal> {
  const now = Date.now();
  let user = await c.env.DB.prepare(
    `SELECT id, tenant_id, email FROM users WHERE workos_user_id = ?1`,
  )
    .bind(claims.workosUserId)
    .first<{ id: string; tenant_id: string; email: string }>();

  if (!user) {
    const tenantId = ulid();
    const userId = ulid();
    await c.env.DB.batch([
      c.env.DB.prepare(
        `INSERT INTO tenants (id, kind, name, auth_mode, created_at, updated_at)
         VALUES (?1, 'individual', ?2, 'shared_client', ?3, ?3)`,
      ).bind(tenantId, claims.email, now),
      c.env.DB.prepare(
        `INSERT INTO users (id, tenant_id, workos_user_id, email, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?5)`,
      ).bind(userId, tenantId, claims.workosUserId, claims.email, now),
    ]);
    user = { id: userId, tenant_id: tenantId, email: claims.email };
  }

  return {
    userId: user.id,
    tenantId: user.tenant_id,
    workosUserId: claims.workosUserId,
    email: user.email,
    scopes: claims.scopes,
    exp: claims.exp,
    ...(claims.jti !== undefined ? { jti: claims.jti } : {}),
  };
}

export async function requireMcpBearer(c: Context<HonoBindings>): Promise<McpPrincipal> {
  const auth = c.req.header("authorization") ?? "";
  const [scheme, token] = auth.split(" ", 2);
  if (scheme?.toLowerCase() !== "bearer" || !token) {
    throw new UnauthorizedError("missing_bearer", invalidTokenHeader(c.env, "No access token provided"));
  }

  if (c.env.ENVIRONMENT === "dev" && token.startsWith("dev:")) {
    const [_tag, userId, tenantId, email] = token.split(":");
    if (!userId || !tenantId || !email) {
      throw new UnauthorizedError("bad_dev_token", invalidTokenHeader(c.env, "Malformed dev token"));
    }
    return { userId, tenantId, email, scopes: ["mcp:tools"] };
  }

  try {
    const claims = await verifyWorkosJwt(c.env, token);
    return await ensurePrincipal(c, claims);
  } catch (error) {
    const description = error instanceof Error ? error.message : "WorkOS token verification failed";
    throw new UnauthorizedError("invalid_token", invalidTokenHeader(c.env, description));
  }
}
