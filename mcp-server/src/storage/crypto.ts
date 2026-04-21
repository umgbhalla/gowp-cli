import type { Env } from "../env";

export interface Sealed {
  ciphertext: Uint8Array;
  iv: Uint8Array;
}

function decodeHex(hex: string): Uint8Array {
  if (!hex || hex.length !== 64) {
    throw new Error("CREDENTIAL_ENCRYPTION_KEY must be 32 bytes hex");
  }
  const raw = new Uint8Array(32);
  for (let i = 0; i < 32; i++) raw[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return raw;
}

async function importKey(env: Env): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    decodeHex(env.CREDENTIAL_ENCRYPTION_KEY) as unknown as BufferSource,
    { name: "AES-GCM" },
    false,
    ["encrypt", "decrypt"],
  );
}

export async function seal(env: Env, plaintext: string, aad?: string): Promise<Sealed> {
  const key = await importKey(env);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    {
      name: "AES-GCM",
      iv: iv as unknown as BufferSource,
      ...(aad ? { additionalData: new TextEncoder().encode(aad) as unknown as BufferSource } : {}),
    },
    key,
    new TextEncoder().encode(plaintext),
  );
  return { ciphertext: new Uint8Array(ciphertext), iv };
}

export async function open(env: Env, sealed: Sealed, aad?: string): Promise<string> {
  const key = await importKey(env);
  const plaintext = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: sealed.iv as unknown as BufferSource,
      ...(aad ? { additionalData: new TextEncoder().encode(aad) as unknown as BufferSource } : {}),
    },
    key,
    sealed.ciphertext,
  );
  return new TextDecoder().decode(plaintext);
}
