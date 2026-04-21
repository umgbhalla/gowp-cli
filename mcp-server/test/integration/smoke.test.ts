import { requireMcpBearer } from "@/auth/mcp_oauth";
import { mountAuthRoutes } from "@/auth/routes";
import type { Env, HonoBindings } from "@/env";
import { errorHandler } from "@/lib/errors";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";

const env: Env = {
  ENVIRONMENT: "dev",
  MCP_ISSUER_URL: "http://localhost:8787",
  MCP_RESOURCE_URL: "http://localhost:8787/mcp",
  GOOGLE_OAUTH_REDIRECT_URI: "http://localhost:8787/auth/google/callback",
  AUTH_MODE: "shared_client",
  WORKOS_CLIENT_ID: "fake-workos-client-id",
  LOG_LEVEL: "debug",
  GOOGLE_CLIENT_ID: "fake-google-client-id",
  GOOGLE_CLIENT_SECRET: "fake-google-client-secret",
  CREDENTIAL_ENCRYPTION_KEY: "0000000000000000000000000000000000000000000000000000000000000000",
  WORKOS_API_KEY: "fake-workos-api-key",
  WORKOS_COOKIE_PASSWORD: "fake-workos-cookie-password",
  SENTRY_DSN: "",
  SESSION_AGENT: {} as DurableObjectNamespace,
  DISCOVERY_CACHE: {} as KVNamespace,
  JWKS_CACHE: {} as KVNamespace,
  DB: {} as D1Database,
  TEMP_FILES: {} as R2Bucket,
  ASSETS: {} as Fetcher,
  RATE_LIMITER: {
    limit: async () => ({ success: true }),
  },
};

function app() {
  const hono = new Hono<HonoBindings>();
  hono.get("/healthz", (c) =>
    c.json({ status: "ok", service: "gws-mcp", environment: c.env.ENVIRONMENT }),
  );
  hono.get("/version", (c) => c.json({ version: "0.1.0-alpha.0", protocol: "mcp/2025-11-25" }));
  mountAuthRoutes(hono);
  hono.all("/mcp", async (c) => {
    await requireMcpBearer(c);
    return c.json({ ok: true });
  });
  hono.onError(errorHandler);
  return hono;
}

describe("worker smoke", () => {
  it("serves health and discovery metadata", async () => {
    const worker = app();

    const health = await worker.request("http://example.com/healthz", {}, env);
    expect(health.status).toBe(200);
    await expect(health.json()).resolves.toMatchObject({
      status: "ok",
      service: "gws-mcp",
      environment: env.ENVIRONMENT,
    });

    const version = await worker.request("http://example.com/version", {}, env);
    expect(version.status).toBe(200);
    await expect(version.json()).resolves.toEqual({
      version: "0.1.0-alpha.0",
      protocol: "mcp/2025-11-25",
    });

    const prm = await worker.request(
      "http://example.com/.well-known/oauth-protected-resource",
      {},
      env,
    );
    expect(prm.status).toBe(200);
    await expect(prm.json()).resolves.toMatchObject({
      resource: env.MCP_RESOURCE_URL,
      authorization_servers: [env.MCP_ISSUER_URL],
    });
  });

  it("rejects /mcp without a bearer token", async () => {
    const response = await app().request(
      "http://example.com/mcp",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", method: "initialize", id: 1 }),
      },
      env,
    );

    expect(response.status).toBe(401);
    expect(response.headers.get("WWW-Authenticate")).toContain("resource_metadata=");
  });

  it("accepts dev bearer tokens in dev", async () => {
    const response = await app().request(
      "http://example.com/mcp",
      {
        method: "POST",
        headers: {
          authorization: "Bearer dev:USR01:TNT01:alice@example.com",
          "content-type": "application/json",
        },
        body: JSON.stringify({ jsonrpc: "2.0", method: "initialize", id: 1 }),
      },
      env,
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
  });
});
