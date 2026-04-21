/**
 * OAuth-at-MCP-transport: verify `Authorization: Bearer <jwt>` on /mcp.
 * On missing/invalid token: throw UnauthorizedError with a WWW-Authenticate
 * header that points the client at Protected Resource Metadata.
 *
 * Owned by: auth worker (fills in WorkOS JWT verification via JWKS).
 * Spec: docs/spec/02-auth.md §5 + §8.
 */
import type { Context } from "hono";
import type { HonoBindings } from "../env";
import { UnauthorizedError } from "../lib/errors";

export interface McpPrincipal {
  userId: string;      // our internal user id (users.id in D1)
  tenantId: string;    // tenants.id
  workosUserId?: string;
  email: string;
  scopes: string[];
  // Short-lived cached JWT claims.
  jti?: string;
  exp?: number;
}

export async function requireMcpBearer(c: Context<HonoBindings>): Promise<McpPrincipal> {
  const auth = c.req.header("authorization") ?? "";
  const [scheme, token] = auth.split(" ", 2);
  if (scheme?.toLowerCase() !== "bearer" || !token) {
    throw new UnauthorizedError(
      "missing_bearer",
      `Bearer resource="${c.env.MCP_RESOURCE_URL}", resource_metadata="${c.env.MCP_ISSUER_URL}/.well-known/oauth-protected-resource"`,
    );
  }

  // DEV-MODE ESCAPE HATCH — auth worker replaces with WorkOS JWKS verification.
  // For local smoke tests: accept `dev:<userId>:<tenantId>:<email>` as a bearer
  // when ENVIRONMENT=dev. This lets us wire end-to-end plumbing before WorkOS
  // is ready.
  if (c.env.ENVIRONMENT === "dev" && token.startsWith("dev:")) {
    const [_tag, userId, tenantId, email] = token.split(":");
    if (!userId || !tenantId || !email) {
      throw new UnauthorizedError("bad_dev_token");
    }
    return { userId, tenantId, email, scopes: ["mcp:tools"] };
  }

  // TODO(auth worker): WorkOS JWT verification via JWKS.
  throw new UnauthorizedError(
    "workos_verification_not_implemented",
    `Bearer resource="${c.env.MCP_RESOURCE_URL}", resource_metadata="${c.env.MCP_ISSUER_URL}/.well-known/oauth-protected-resource"`,
  );
}
