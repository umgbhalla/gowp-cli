import { createLocalJWKSet, jwtVerify, errors as joseErrors, type JWTPayload, type JSONWebKeySet } from "jose";
import type { Env } from "../env";

const memoryCache = new Map<string, { jwks: Record<string, unknown>; expiresAt: number }>();

export interface WorkosJwtClaims {
  sub: string;
  email: string;
  workosUserId: string;
  scopes: string[];
  exp: number;
  jti?: string;
}

function parseCacheControl(header: string | null): number | null {
  if (!header) return null;
  const match = header.match(/max-age=(\d+)/i);
  if (!match) return null;
  const ttl = Number.parseInt(match[1] ?? "", 10);
  return Number.isFinite(ttl) && ttl > 0 ? ttl : null;
}

function issuerKey(issuer: string): string {
  return `jwks:${issuer}`;
}

async function fetchJwks(env: Env, issuer: string): Promise<Record<string, unknown>> {
  const response = await fetch(`${issuer.replace(/\/$/, "")}/oauth2/jwks`);
  if (!response.ok) {
    throw new Error(`workos_jwks_fetch_failed:${response.status}`);
  }

  const jwks = (await response.json()) as Record<string, unknown>;
  const ttl = parseCacheControl(response.headers.get("cache-control")) ?? 3600;
  const expiresAt = Date.now() + ttl * 1000;
  memoryCache.set(issuer, { jwks, expiresAt });
  await env.JWKS_CACHE.put(issuerKey(issuer), JSON.stringify(jwks), { expirationTtl: ttl });
  return jwks;
}

async function getCachedJwks(env: Env, issuer: string): Promise<Record<string, unknown>> {
  const cached = memoryCache.get(issuer);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.jwks;
  }

  const kvValue = await env.JWKS_CACHE.get(issuerKey(issuer));
  if (kvValue) {
    const jwks = JSON.parse(kvValue) as Record<string, unknown>;
    memoryCache.set(issuer, { jwks, expiresAt: Date.now() + 3600_000 });
    return jwks;
  }

  return fetchJwks(env, issuer);
}

async function verifyWithJwks(
  token: string,
  jwks: Record<string, unknown>,
  env: Env,
): Promise<JWTPayload> {
  const local = createLocalJWKSet(jwks as unknown as JSONWebKeySet);
  const { payload } = await jwtVerify(token, local, {
    issuer: env.MCP_ISSUER_URL,
    audience: env.MCP_RESOURCE_URL,
    algorithms: ["RS256"],
    clockTolerance: 30,
  });
  return payload;
}

function claimsToResult(payload: JWTPayload, env: Env): WorkosJwtClaims {
  const email = typeof payload.email === "string" ? payload.email : null;
  const sub = typeof payload.sub === "string" ? payload.sub : null;
  const exp = typeof payload.exp === "number" ? payload.exp : null;
  const clientId = typeof payload.client_id === "string"
    ? payload.client_id
    : typeof payload.azp === "string"
      ? payload.azp
      : null;
  if (!email || !sub || !exp) {
    throw new Error("workos_claims_invalid");
  }
  if (clientId && clientId !== env.WORKOS_CLIENT_ID) {
    throw new Error("workos_client_id_mismatch");
  }
  const scopeClaim = typeof payload.scope === "string" ? payload.scope : "";
  const jti = typeof payload.jti === "string" ? payload.jti : undefined;
  return {
    sub,
    email,
    workosUserId: sub,
    scopes: scopeClaim.split(/\s+/).filter(Boolean),
    exp,
    ...(jti !== undefined ? { jti } : {}),
  };
}

export async function verifyWorkosJwt(env: Env, token: string): Promise<WorkosJwtClaims> {
  const issuer = env.MCP_ISSUER_URL;
  const cached = await getCachedJwks(env, issuer);

  try {
    return claimsToResult(await verifyWithJwks(token, cached, env), env);
  } catch (error) {
    if (!(error instanceof joseErrors.JWSSignatureVerificationFailed) && !(error instanceof joseErrors.JWKSNoMatchingKey)) {
      throw error;
    }
  }

  const fresh = await fetchJwks(env, issuer);
  return claimsToResult(await verifyWithJwks(token, fresh, env), env);
}
