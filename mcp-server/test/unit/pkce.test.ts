import { describe, expect, it } from "vitest";
import { generatePkcePair } from "../../src/auth/pkce";

function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

describe("generatePkcePair", () => {
  it("creates an S256 verifier and matching challenge", async () => {
    const pair = await generatePkcePair();
    expect(pair.method).toBe("S256");
    expect(pair.verifier.length).toBeGreaterThanOrEqual(43);
    expect(pair.verifier.length).toBeLessThanOrEqual(128);

    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(pair.verifier));
    expect(pair.challenge).toBe(base64Url(new Uint8Array(digest)));
  });
});
