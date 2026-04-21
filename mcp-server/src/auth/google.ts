import { createRemoteJWKSet, jwtVerify } from "jose";
import type { Env } from "../env";
import { ValidationError, UpstreamGoogleError } from "../lib/errors";
import { generatePkcePair } from "./pkce";

export interface GoogleTokenSet {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
  scope: string;
  token_type: "Bearer";
  id_token?: string;
}

export interface StartLinkInput {
  userId: string;
  scopes: string[];
  returnTo?: string;
}

interface OAuthStateRow {
  user_id: string;
  scopes: string;
  code_verifier: string;
  created_at: number;
  expires_at: number;
}

const GOOGLE_ISSUERS = new Set(["accounts.google.com", "https://accounts.google.com"]);

function randomState(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

async function verifyGoogleIdToken(env: Env, idToken: string): Promise<{ google_sub: string; email: string }> {
  const jwks = createRemoteJWKSet(new URL("https://www.googleapis.com/oauth2/v3/certs"));
  const { payload } = await jwtVerify(idToken, jwks, {
    audience: env.GOOGLE_CLIENT_ID,
    algorithms: ["RS256"],
    clockTolerance: 30,
  });

  if (!GOOGLE_ISSUERS.has(String(payload.iss ?? ""))) {
    throw new ValidationError("invalid_google_issuer");
  }

  const googleSub = typeof payload.sub === "string" ? payload.sub : null;
  const email = typeof payload.email === "string" ? payload.email : null;
  if (!googleSub || !email || typeof payload.exp !== "number") {
    throw new ValidationError("invalid_google_id_token");
  }

  return { google_sub: googleSub, email };
}

export async function buildGoogleAuthorizeUrl(
  env: Env,
  input: StartLinkInput,
): Promise<{ url: string; state: string }> {
  const { verifier, challenge, method } = await generatePkcePair();
  const state = randomState();
  const now = Date.now();
  const expiresAt = now + 5 * 60_000;

  await env.DB.prepare(
    `INSERT INTO google_oauth_state (state, user_id, scopes, code_verifier, created_at, expires_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6)`,
  )
    .bind(state, input.userId, JSON.stringify(input.scopes), verifier, now, expiresAt)
    .run();

  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.searchParams.set("client_id", env.GOOGLE_CLIENT_ID);
  url.searchParams.set("redirect_uri", env.GOOGLE_OAUTH_REDIRECT_URI);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("access_type", "offline");
  url.searchParams.set("include_granted_scopes", "true");
  url.searchParams.set("prompt", "consent");
  url.searchParams.set("scope", input.scopes.join(" "));
  url.searchParams.set("state", state);
  url.searchParams.set("code_challenge", challenge);
  url.searchParams.set("code_challenge_method", method);
  if (input.returnTo) url.searchParams.set("login_hint", input.returnTo);

  return { url: url.toString(), state };
}

export async function exchangeGoogleCode(
  env: Env,
  code: string,
  state: string,
): Promise<GoogleTokenSet & { google_sub: string; email: string; user_id: string; scopes: string[] }> {
  const row = await env.DB.prepare(
    `SELECT user_id, scopes, code_verifier, created_at, expires_at
     FROM google_oauth_state WHERE state = ?1`,
  )
    .bind(state)
    .first<OAuthStateRow>();

  if (!row || row.expires_at < Date.now()) {
    throw new ValidationError("invalid_google_oauth_state");
  }

  await env.DB.prepare("DELETE FROM google_oauth_state WHERE state = ?1").bind(state).run();

  const body = new URLSearchParams({
    code,
    state,
    client_id: env.GOOGLE_CLIENT_ID,
    client_secret: env.GOOGLE_CLIENT_SECRET,
    redirect_uri: env.GOOGLE_OAUTH_REDIRECT_URI,
    grant_type: "authorization_code",
    code_verifier: row.code_verifier,
  });

  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body,
  });

  if (!response.ok) {
    throw new UpstreamGoogleError("google_code_exchange_failed", response.status, await response.text());
  }

  const tokens = (await response.json()) as GoogleTokenSet;
  if (!tokens.id_token) {
    throw new ValidationError("missing_google_id_token");
  }

  const identity = await verifyGoogleIdToken(env, tokens.id_token);
  return { ...tokens, ...identity, user_id: row.user_id, scopes: JSON.parse(row.scopes) as string[] };
}

export async function refreshGoogleToken(
  env: Env,
  refreshToken: string,
): Promise<GoogleTokenSet> {
  const body = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID,
    client_secret: env.GOOGLE_CLIENT_SECRET,
    refresh_token: refreshToken,
    grant_type: "refresh_token",
  });

  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body,
  });

  if (!response.ok) {
    throw new UpstreamGoogleError("google_refresh_failed", response.status, await response.text());
  }

  return (await response.json()) as GoogleTokenSet;
}

export async function revokeGoogleToken(_env: Env, token: string): Promise<void> {
  const response = await fetch("https://oauth2.googleapis.com/revoke", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ token }),
  });

  if (!response.ok) {
    throw new UpstreamGoogleError("google_revoke_failed", response.status, await response.text());
  }
}
