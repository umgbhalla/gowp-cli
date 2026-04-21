/**
 * AES-256-GCM envelope encryption for Google refresh tokens.
 * Key comes from env.CREDENTIAL_ENCRYPTION_KEY (32 bytes hex).
 * Spec: docs/spec/08-security.md §4.
 *
 * Owned by: auth worker.
 */
import type { Env } from "../env";

export interface Sealed {
  ciphertext: Uint8Array;
  iv: Uint8Array;
}

async function importKey(env: Env): Promise<CryptoKey> {
  const hex = env.CREDENTIAL_ENCRYPTION_KEY;
  if (!hex || hex.length !== 64) {
    throw new Error("CREDENTIAL_ENCRYPTION_KEY must be 32 bytes hex");
  }
  const raw = new Uint8Array(32);
  for (let i = 0; i < 32; i++) raw[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return crypto.subtle.importKey("raw", raw, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

export async function seal(env: Env, plaintext: string, aad?: string): Promise<Sealed> {
  const key = await importKey(env);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, ...(aad ? { additionalData: new TextEncoder().encode(aad) } : {}) },
    key,
    new TextEncoder().encode(plaintext),
  );
  return { ciphertext: new Uint8Array(ct), iv };
}

export async function open(env: Env, sealed: Sealed, aad?: string): Promise<string> {
  const key = await importKey(env);
  const pt = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: sealed.iv,
      ...(aad ? { additionalData: new TextEncoder().encode(aad) } : {}),
    },
    key,
    sealed.ciphertext,
  );
  return new TextDecoder().decode(pt);
}
