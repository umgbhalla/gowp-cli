/// <reference types="@cloudflare/vitest-pool-workers" />
import type { Env } from "@/env";
import { beforeEach } from "vitest";

declare module "cloudflare:test" {
  // biome-ignore lint/suspicious/noEmptyInterface: type merge only
  interface ProvidedEnv extends Env {}
}

beforeEach(() => {
  // Keep tests isolated even when future suites add mocks or spies.
});
