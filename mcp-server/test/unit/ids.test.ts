import { ulid } from "@/lib/ids";
import { describe, expect, it } from "vitest";

describe("ulid", () => {
  it("returns 26-character IDs", () => {
    expect(ulid()).toHaveLength(26);
  });

  it("is monotonic-ish by timestamp prefix", async () => {
    const first = ulid();
    await Promise.resolve();
    const second = ulid();

    expect(first.slice(0, 10) <= second.slice(0, 10)).toBe(true);
  });

  it("generates unique IDs across a batch", () => {
    const ids = Array.from({ length: 512 }, () => ulid());
    expect(new Set(ids).size).toBe(ids.length);
  });
});
