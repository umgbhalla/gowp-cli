/** Minimal structured logger. Replace with a real one (pino, tslog) post-MVP. */
import type { Env } from "../env";

type LogLevel = "debug" | "info" | "warn" | "error";
const ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

export function createLogger(env: Env, fields: Record<string, unknown> = {}) {
  const minLevel = ORDER[env.LOG_LEVEL ?? "info"];
  const emit = (level: LogLevel, msg: string, extra?: Record<string, unknown>) => {
    if (ORDER[level] < minLevel) return;
    const rec = { ts: new Date().toISOString(), level, msg, ...fields, ...extra };
    // Cloudflare captures stdout/stderr via Workers Logs.
    const line = JSON.stringify(rec);
    if (level === "error") console.error(line);
    else if (level === "warn") console.warn(line);
    else console.log(line);
  };
  return {
    debug: (msg: string, extra?: Record<string, unknown>) => emit("debug", msg, extra),
    info: (msg: string, extra?: Record<string, unknown>) => emit("info", msg, extra),
    warn: (msg: string, extra?: Record<string, unknown>) => emit("warn", msg, extra),
    error: (msg: string, extra?: Record<string, unknown>) => emit("error", msg, extra),
    child: (more: Record<string, unknown>) => createLogger(env, { ...fields, ...more }),
  };
}
export type Logger = ReturnType<typeof createLogger>;
