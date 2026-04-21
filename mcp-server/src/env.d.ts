/**
 * Cloudflare Worker bindings. Matches wrangler.jsonc.
 * Regenerated-ish view of `wrangler types` output — kept hand-authored so
 * agents can see the full binding contract without running a tool.
 */

export type AuthMode = "shared_client" | "byo_client";

export interface Env {
  // Vars
  ENVIRONMENT: "dev" | "staging" | "production";
  MCP_ISSUER_URL: string;
  MCP_RESOURCE_URL: string;
  GOOGLE_OAUTH_REDIRECT_URI: string;
  AUTH_MODE: AuthMode;
  WORKOS_CLIENT_ID: string;
  LOG_LEVEL: "debug" | "info" | "warn" | "error";

  // Secrets
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
  CREDENTIAL_ENCRYPTION_KEY: string; // 32-byte hex
  WORKOS_API_KEY: string;
  WORKOS_COOKIE_PASSWORD: string;
  SENTRY_DSN?: string;

  // Durable Objects
  SESSION_AGENT: DurableObjectNamespace;

  // KV
  DISCOVERY_CACHE: KVNamespace;
  JWKS_CACHE: KVNamespace;

  // D1
  DB: D1Database;

  // R2
  TEMP_FILES: R2Bucket;

  // Assets
  ASSETS: Fetcher;

  // Rate limiter
  RATE_LIMITER: {
    limit: (opts: { key: string }) => Promise<{ success: boolean }>;
  };
}

/** Hono bindings shorthand. */
export type HonoBindings = { Bindings: Env };
