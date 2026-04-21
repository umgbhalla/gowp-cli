import type { Context } from "hono";
import type { HonoBindings } from "../env";

/** Domain error hierarchy. Matches docs/spec/05-execution.md §10. */
export class GwsError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status = 500,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = "GwsError";
  }
}

export class UnauthorizedError extends GwsError {
  constructor(message = "unauthorized", public readonly wwwAuthenticate?: string) {
    super("unauthorized", message, 401);
  }
}
export class ForbiddenError extends GwsError {
  constructor(message = "forbidden") {
    super("forbidden", message, 403);
  }
}
export class NotFoundError extends GwsError {
  constructor(message = "not_found") {
    super("not_found", message, 404);
  }
}
export class ValidationError extends GwsError {
  constructor(message: string, details?: unknown) {
    super("validation_failed", message, 400, details);
  }
}
export class UpstreamGoogleError extends GwsError {
  constructor(message: string, status: number, details?: unknown) {
    super("upstream_google", message, status, details);
  }
}

export function errorHandler(err: Error, c: Context<HonoBindings>) {
  console.error({ err: err.message, stack: err.stack });
  if (err instanceof GwsError) {
    if (err instanceof UnauthorizedError && err.wwwAuthenticate) {
      c.header("WWW-Authenticate", err.wwwAuthenticate);
    }
    return c.json(
      { error: err.code, message: err.message, details: err.details ?? null },
      err.status as 400 | 401 | 403 | 404 | 500,
    );
  }
  return c.json({ error: "internal_error", message: "unexpected" }, 500);
}
