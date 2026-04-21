import type { HonoBindings } from "@/env";
import {
  ForbiddenError,
  GwsError,
  UnauthorizedError,
  UpstreamGoogleError,
  ValidationError,
  errorHandler,
} from "@/lib/errors";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";

function app(register: (app: Hono<HonoBindings>) => void) {
  const hono = new Hono<HonoBindings>();
  register(hono);
  hono.onError(errorHandler);
  return hono;
}

describe("GwsError serialization", () => {
  it("serializes base errors through the app error handler", async () => {
    const testApp = app((hono) => {
      hono.get("/boom", () => {
        throw new GwsError("bad_thing", "nope", 418, { field: "x" });
      });
    });

    const response = await testApp.request("http://example.com/boom");

    expect(response.status).toBe(418);
    await expect(response.json()).resolves.toEqual({
      error: "bad_thing",
      message: "nope",
      details: { field: "x" },
    });
  });

  it("adds WWW-Authenticate for unauthorized errors", async () => {
    const testApp = app((hono) => {
      hono.get("/auth", () => {
        throw new UnauthorizedError("missing_bearer", 'Bearer realm="gws"');
      });
    });

    const response = await testApp.request("http://example.com/auth");

    expect(response.status).toBe(401);
    expect(response.headers.get("WWW-Authenticate")).toBe('Bearer realm="gws"');
    await expect(response.json()).resolves.toEqual({
      error: "unauthorized",
      message: "missing_bearer",
      details: null,
    });
  });

  it("preserves subclass status and details", async () => {
    const testApp = app((hono) => {
      hono.get("/validate", () => {
        throw new ValidationError("invalid", { reason: "bad-input" });
      });
      hono.get("/forbidden", () => {
        throw new ForbiddenError();
      });
      hono.get("/upstream", () => {
        throw new UpstreamGoogleError("google sad", 502, { service: "drive" });
      });
    });

    const validation = await testApp.request("http://example.com/validate");
    expect(validation.status).toBe(400);
    await expect(validation.json()).resolves.toEqual({
      error: "validation_failed",
      message: "invalid",
      details: { reason: "bad-input" },
    });

    const forbidden = await testApp.request("http://example.com/forbidden");
    expect(forbidden.status).toBe(403);
    await expect(forbidden.json()).resolves.toEqual({
      error: "forbidden",
      message: "forbidden",
      details: null,
    });

    const upstream = await testApp.request("http://example.com/upstream");
    expect(upstream.status).toBe(502);
    await expect(upstream.json()).resolves.toEqual({
      error: "upstream_google",
      message: "google sad",
      details: { service: "drive" },
    });
  });
});
