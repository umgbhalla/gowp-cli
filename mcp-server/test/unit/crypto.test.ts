import { describe, expect, it } from "vitest";
import { open, seal } from "../../src/storage/crypto";

describe("crypto seal/open", () => {
  it("round-trips AES-GCM ciphertext", async () => {
    const env = { CREDENTIAL_ENCRYPTION_KEY: "11".repeat(32) } as never;
    const sealed = await seal(env, "refresh-token", "user-1");
    const plaintext = await open(env, sealed, "user-1");
    expect(plaintext).toBe("refresh-token");
    expect(sealed.iv).toHaveLength(12);
  });
});
