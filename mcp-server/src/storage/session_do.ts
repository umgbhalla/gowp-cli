/**
 * SessionAgent — per-user Durable Object.
 *
 * Owns:
 *   - MCP session state (id, protocol version, initialized flag, client info)
 *   - Encrypted Google refresh tokens + cached access tokens (DO SQLite)
 *   - Serialized token refresh (single-writer lock)
 *   - Per-user rate limiting + concurrency control
 *
 * Spec: docs/spec/03-multi-account.md §4, docs/spec/07-infrastructure.md §7.
 *
 * Stub — mcp-core worker fills in the MCP server + SQLite migrations;
 * auth worker fills in refresh-token locking + encryption.
 */
import { DurableObject } from "cloudflare:workers";
import type { Env } from "../env";

export class SessionAgent extends DurableObject<Env> {
  constructor(state: DurableObjectState, env: Env) {
    super(state, env);
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS kv (
        k TEXT PRIMARY KEY,
        v TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS google_credentials (
        account_id       TEXT PRIMARY KEY,
        google_sub       TEXT NOT NULL,
        email            TEXT NOT NULL,
        encrypted_refresh BLOB NOT NULL,
        refresh_iv       BLOB NOT NULL,
        access_token_cache TEXT,
        access_token_expires_at INTEGER,
        scopes           TEXT NOT NULL,
        is_default       INTEGER NOT NULL DEFAULT 0,
        created_at       INTEGER NOT NULL,
        updated_at       INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS mcp_session (
        id              TEXT PRIMARY KEY,
        protocol_version TEXT NOT NULL,
        client_name     TEXT,
        client_version  TEXT,
        created_at      INTEGER NOT NULL,
        last_seen_at    INTEGER NOT NULL
      );
    `);
  }

  async fetch(request: Request): Promise<Response> {
    const principalHeader = request.headers.get("x-gws-mcp-principal");
    if (!principalHeader) {
      return new Response(JSON.stringify({ error: "missing_principal" }), {
        status: 500,
        headers: { "content-type": "application/json" },
      });
    }
    // mcp-core worker: instantiate the @modelcontextprotocol/sdk Server here,
    // hook up tool handlers, pipe JSON-RPC through the Streamable HTTP handler.
    // For now, echo so the plumbing is testable end-to-end.
    const body = request.method === "POST" ? await request.text() : "";
    return new Response(
      JSON.stringify({
        jsonrpc: "2.0",
        result: { ok: true, method: request.method, echo: body.slice(0, 200) },
        id: null,
      }),
      { headers: { "content-type": "application/json" } },
    );
  }
}
