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
 */
import { DurableObject } from "cloudflare:workers";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import type { Server } from "@modelcontextprotocol/sdk/server/index.js";
import type { Env } from "../env";
import { createMcpServer } from "../mcp/server";
import {
  createSessionRecord,
  generateSessionId,
  MCP_PROTOCOL_VERSION,
  principalFromHeader,
  sessionHeaderValue,
  type StoredMcpSession,
} from "../mcp/session";
import type { McpPrincipal } from "../auth/mcp_oauth";

interface SessionTransportState {
  sessionId?: string;
  _initialized?: boolean;
}

interface PendingInitializeMeta {
  protocolVersion: string;
  clientName?: string | undefined;
  clientVersion?: string | undefined;
}

export class SessionAgent extends DurableObject<Env> {
  private server: Server | undefined;
  private transport: WebStandardStreamableHTTPServerTransport | undefined;
  private currentPrincipal: McpPrincipal | undefined;
  private pendingInitializeMeta: PendingInitializeMeta | undefined;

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
    const url = new URL(request.url);
    if (request.method === "POST" && url.pathname === "/_do/put_google_credential") {
      const body = (await request.json()) as {
        accountId: string;
        googleSub: string;
        email: string;
        encryptedRefresh: number[];
        refreshIv: number[];
        scopes: string[];
      };
      const now = Date.now();
      this.ctx.storage.sql.exec(
        `INSERT OR REPLACE INTO google_credentials (
          account_id, google_sub, email, encrypted_refresh, refresh_iv, scopes, is_default, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, COALESCE((SELECT is_default FROM google_credentials WHERE account_id = ?), 0), COALESCE((SELECT created_at FROM google_credentials WHERE account_id = ?), ?), ?)`,
        body.accountId,
        body.googleSub,
        body.email,
        new Uint8Array(body.encryptedRefresh),
        new Uint8Array(body.refreshIv),
        JSON.stringify(body.scopes),
        body.accountId,
        body.accountId,
        now,
        now,
      );
      return Response.json({ ok: true });
    }

    if (request.method === "POST" && url.pathname === "/_do/get_google_credential") {
      const { accountId } = (await request.json()) as { accountId: string };
      const rows = this.ctx.storage.sql
        .exec(
          `SELECT encrypted_refresh, refresh_iv FROM google_credentials WHERE account_id = ?`,
          accountId,
        )
        .toArray() as Array<{ encrypted_refresh: ArrayBuffer | Uint8Array; refresh_iv: ArrayBuffer | Uint8Array }>;
      const row = rows[0];
      if (!row) {
        return Response.json({ error: "not_found" }, { status: 404 });
      }
      return Response.json({
        encryptedRefresh: Array.from(new Uint8Array(row.encrypted_refresh)),
        refreshIv: Array.from(new Uint8Array(row.refresh_iv)),
      });
    }

    const principalHeader = request.headers.get("x-gws-mcp-principal");
    if (!principalHeader) {
      return new Response(JSON.stringify({ error: "missing_principal" }), {
        status: 500,
        headers: { "content-type": "application/json" },
      });
    }

    this.currentPrincipal = principalFromHeader(principalHeader);
    this.pendingInitializeMeta = await readInitializeMetadata(request);

    const transport = await this.ensureTransport();
    const response = await transport.handleRequest(request);

    const sessionId = response.headers.get("mcp-session-id") ?? sessionHeaderValue(request.headers);
    if (sessionId) {
      this.touchSession(sessionId);
    }

    if (request.method === "DELETE" && response.ok) {
      this.server = undefined;
      this.transport = undefined;
    }

    this.pendingInitializeMeta = undefined;
    return response;
  }

  private async ensureTransport(): Promise<WebStandardStreamableHTTPServerTransport> {
    if (this.server && this.transport) {
      return this.transport;
    }

    const server = createMcpServer({
      principal: this.currentPrincipal!,
      getGoogleAccessToken: () => getGoogleAccessToken(this.ctx),
      logger: createLogger(this.currentPrincipal!),
    });
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: generateSessionId,
      onsessioninitialized: async (sessionId) => {
        const meta = this.pendingInitializeMeta;
        this.insertSession(
          createSessionRecord({
            id: sessionId,
            protocolVersion: meta?.protocolVersion ?? MCP_PROTOCOL_VERSION,
            ...(meta?.clientName ? { clientName: meta.clientName } : {}),
            ...(meta?.clientVersion ? { clientVersion: meta.clientVersion } : {}),
          }),
        );
      },
      onsessionclosed: async (sessionId) => {
        this.deleteSession(sessionId);
      },
    });

    const persisted = this.getLatestSession();
    if (persisted) {
      const mutable = transport as unknown as SessionTransportState;
      mutable.sessionId = persisted.id;
      mutable._initialized = true;
    }

    await server.connect(transport as never);
    this.server = server;
    this.transport = transport;
    return transport;
  }

  private insertSession(session: StoredMcpSession): void {
    this.ctx.storage.sql.exec(
      `INSERT OR REPLACE INTO mcp_session (
        id,
        protocol_version,
        client_name,
        client_version,
        created_at,
        last_seen_at
      ) VALUES (?, ?, ?, ?, ?, ?)`,
      session.id,
      session.protocolVersion,
      session.clientName,
      session.clientVersion,
      session.createdAt,
      session.lastSeenAt,
    );
  }

  private touchSession(sessionId: string): void {
    this.ctx.storage.sql.exec(
      "UPDATE mcp_session SET last_seen_at = ? WHERE id = ?",
      Date.now(),
      sessionId,
    );
  }

  private deleteSession(sessionId: string): void {
    this.ctx.storage.sql.exec("DELETE FROM mcp_session WHERE id = ?", sessionId);
  }

  private getLatestSession(): StoredMcpSession | null {
    const rows = this.ctx.storage.sql
      .exec(
        `SELECT id, protocol_version, client_name, client_version, created_at, last_seen_at
         FROM mcp_session
         ORDER BY last_seen_at DESC
         LIMIT 1`,
      )
      .toArray() as Array<{
      id: string;
      protocol_version: string;
      client_name: string | null;
      client_version: string | null;
      created_at: number;
      last_seen_at: number;
    }>;

    const row = rows[0];
    if (!row) {
      return null;
    }

    return {
      id: row.id,
      protocolVersion: row.protocol_version,
      clientName: row.client_name,
      clientVersion: row.client_version,
      createdAt: row.created_at,
      lastSeenAt: row.last_seen_at,
    };
  }
}

export async function getGoogleAccessToken(_ctx: DurableObjectState): Promise<string> {
  // TODO(auth worker): resolve the active Google account, refresh when expired,
  // and persist any rotated token inside this DO transaction boundary.
  return "todo-google-access-token";
}

function createLogger(principal: McpPrincipal) {
  const base = {
    userId: principal.userId,
    tenantId: principal.tenantId,
    email: principal.email,
  };

  return {
    debug: (msg: string, extra?: Record<string, unknown>) => console.debug(msg, { ...base, ...extra }),
    info: (msg: string, extra?: Record<string, unknown>) => console.info(msg, { ...base, ...extra }),
    warn: (msg: string, extra?: Record<string, unknown>) => console.warn(msg, { ...base, ...extra }),
    error: (msg: string, extra?: Record<string, unknown>) => console.error(msg, { ...base, ...extra }),
  };
}

async function readInitializeMetadata(request: Request): Promise<PendingInitializeMeta | undefined> {
  if (request.method !== "POST") {
    return undefined;
  }

  try {
    const body = (await request.clone().json()) as unknown;
    const message = Array.isArray(body) ? body[0] : body;
    if (!isInitializeEnvelope(message)) {
      return undefined;
    }

    return {
      protocolVersion: message.params.protocolVersion,
      clientName: message.params.clientInfo?.name,
      clientVersion: message.params.clientInfo?.version,
    };
  } catch {
    return undefined;
  }
}

function isInitializeEnvelope(
  value: unknown,
): value is { method: "initialize"; params: { protocolVersion: string; clientInfo?: { name?: string; version?: string } } } {
  if (!value || typeof value !== "object") {
    return false;
  }

  const candidate = value as {
    method?: unknown;
    params?: { protocolVersion?: unknown; clientInfo?: { name?: unknown; version?: unknown } };
  };

  return candidate.method === "initialize" && typeof candidate.params?.protocolVersion === "string";
}
