import { afterEach, describe, expect, it, vi } from "vitest";
import { verifyWorkosJwt } from "../../src/auth/workos";

function kv(): KVNamespace {
  const store = new Map<string, string>();
  return {
    get: vi.fn(async (key: string) => store.get(key) ?? null),
    put: vi.fn(async (key: string, value: string) => void store.set(key, value)),
  } as unknown as KVNamespace;
}

afterEach(() => {
  vi.restoreAllMocks();
});

function base64UrlJson(value: unknown): string {
  const json = JSON.stringify(value);
  let binary = "";
  for (const byte of new TextEncoder().encode(json)) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlBytes(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

async function signJwt(privateKey: CryptoKey, payload: Record<string, unknown>, kid: string): Promise<string> {
  const header = base64UrlJson({ alg: "RS256", kid, typ: "JWT" });
  const claims = base64UrlJson(payload);
  const signingInput = `${header}.${claims}`;
  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    privateKey,
    new TextEncoder().encode(signingInput),
  );
  return `${signingInput}.${base64UrlBytes(new Uint8Array(signature))}`;
}

describe("verifyWorkosJwt", () => {
  it("verifies a token against mocked JWKS", async () => {
    const issuer = "https://example.authkit.app";
    const audience = "https://example.com/mcp";
    const { privateKey, publicKey } = await crypto.subtle.generateKey(
      {
        name: "RSASSA-PKCS1-v1_5",
        hash: "SHA-256",
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
      },
      true,
      ["sign", "verify"],
    ) as CryptoKeyPair;
    const jwk = (await crypto.subtle.exportKey("jwk", publicKey)) as JsonWebKey & {
      kid?: string;
      alg?: string;
      use?: string;
    };
    jwk.kid = "kid-1";
    jwk.alg = "RS256";
    jwk.use = "sig";

    const now = Math.floor(Date.now() / 1000);
    const token = await signJwt(privateKey, {
      iss: issuer,
      aud: audience,
      sub: "user_123",
      jti: "jti_123",
      email: "alice@example.com",
      scope: "openid profile",
      iat: now,
      exp: now + 3600,
    }, "kid-1");

    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ keys: [jwk] }), {
      status: 200,
      headers: { "cache-control": "public, max-age=120" },
    })));

    const claims = await verifyWorkosJwt({
      MCP_ISSUER_URL: issuer,
      MCP_RESOURCE_URL: audience,
      WORKOS_CLIENT_ID: "client_123",
      JWKS_CACHE: kv(),
    } as never, token);

    expect(claims).toEqual({
      sub: "user_123",
      email: "alice@example.com",
      workosUserId: "user_123",
      scopes: ["openid", "profile"],
      exp: expect.any(Number),
      jti: "jti_123",
    });
  });
});
