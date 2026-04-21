/**
 * Google OAuth 2.0 client.
 *
 * Owned by: auth worker. Stubs here outline the contract.
 * Spec: docs/spec/03-multi-account.md §5, §7.
 */
import type { Env } from "../env";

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

export async function buildGoogleAuthorizeUrl(
  _env: Env,
  _input: StartLinkInput,
): Promise<{ url: string; state: string }> {
  throw new Error("TODO(auth worker): build Google authorize URL + persist PKCE state in D1");
}

export async function exchangeGoogleCode(
  _env: Env,
  _code: string,
  _state: string,
): Promise<GoogleTokenSet & { google_sub: string; email: string }> {
  throw new Error("TODO(auth worker): exchange code → token set + ID token verify");
}

export async function refreshGoogleToken(
  _env: Env,
  _refreshToken: string,
): Promise<GoogleTokenSet> {
  throw new Error("TODO(auth worker): refresh access token");
}
