import { describe, expect, it } from "vitest";
import { Hono } from "hono";
import type { HonoBindings } from "../../src/env";
import { mountOnboardingRoutes } from "../../src/onboarding/routes";

describe("onboarding routes", () => {
  it("renders the landing page with key copy", async () => {
    const app = new Hono<HonoBindings>();
    mountOnboardingRoutes(app);

    const response = await app.request("/");
    const html = await response.text();

    expect(response.status).toBe(200);
    expect(html).toContain("Connect Google Workspace to Claude, Cursor, ChatGPT");
    expect(html).toContain("No CLI. No Google Cloud setup.");
    expect(html).toContain("Get started");
  });
});
