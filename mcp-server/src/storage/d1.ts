import type { Env } from "../env";
import { ulid } from "../lib/ids";

export interface UserRecord {
  id: string;
  tenantId: string;
  workosUserId: string | null;
  email: string;
  displayName: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface GoogleAccountRecord {
  id: string;
  userId: string;
  googleSub: string;
  email: string;
  scopes: string[];
  isDefault: boolean;
  status: "active" | "needs_reauth" | "revoked";
  lastUsedAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface HostConnectionRecord {
  id: string;
  userId: string;
  hostType: string;
  mcpClientId: string;
  lastSeenAt: number | null;
  revokedAt: number | null;
  createdAt: number;
}

export interface AuditEventRecord {
  id: string;
  tenantId: string | null;
  userId: string | null;
  action: string;
  resource: string | null;
  metadata: unknown;
  occurredAt: number;
}

function mapUser(row: Record<string, unknown> | null): UserRecord | null {
  if (!row) return null;
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    workosUserId: row.workos_user_id === null ? null : String(row.workos_user_id),
    email: String(row.email),
    displayName: row.display_name === null ? null : String(row.display_name),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

function mapGoogleAccount(row: Record<string, unknown>): GoogleAccountRecord {
  return {
    id: String(row.id),
    userId: String(row.user_id),
    googleSub: String(row.google_sub),
    email: String(row.email),
    scopes: JSON.parse(String(row.scopes)) as string[],
    isDefault: Number(row.is_default) === 1,
    status: String(row.status) as GoogleAccountRecord["status"],
    lastUsedAt: row.last_used_at === null ? null : Number(row.last_used_at),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

function mapHostConnection(row: Record<string, unknown>): HostConnectionRecord {
  return {
    id: String(row.id),
    userId: String(row.user_id),
    hostType: String(row.host_type),
    mcpClientId: String(row.mcp_client_id),
    lastSeenAt: row.last_seen_at === null ? null : Number(row.last_seen_at),
    revokedAt: row.revoked_at === null ? null : Number(row.revoked_at),
    createdAt: Number(row.created_at),
  };
}

function mapAuditEvent(row: Record<string, unknown>): AuditEventRecord {
  return {
    id: String(row.id),
    tenantId: row.tenant_id === null ? null : String(row.tenant_id),
    userId: row.user_id === null ? null : String(row.user_id),
    action: String(row.action),
    resource: row.resource === null ? null : String(row.resource),
    metadata: row.metadata ? JSON.parse(String(row.metadata)) : null,
    occurredAt: Number(row.occurred_at),
  };
}

export async function findUserById(env: Env, userId: string): Promise<UserRecord | null> {
  const row = await env.DB.prepare(
    `SELECT id, tenant_id, workos_user_id, email, display_name, created_at, updated_at
     FROM users WHERE id = ?1 LIMIT 1`,
  )
    .bind(userId)
    .first<Record<string, unknown>>();
  return mapUser(row ?? null);
}

export async function findUserByWorkosId(env: Env, workosUserId: string): Promise<UserRecord | null> {
  const row = await env.DB.prepare(
    `SELECT id, tenant_id, workos_user_id, email, display_name, created_at, updated_at
     FROM users WHERE workos_user_id = ?1 LIMIT 1`,
  )
    .bind(workosUserId)
    .first<Record<string, unknown>>();
  return mapUser(row ?? null);
}

export async function createUser(
  env: Env,
  input: {
    tenantId: string;
    workosUserId?: string | null;
    email: string;
    displayName?: string | null;
  },
): Promise<UserRecord> {
  const now = Date.now();
  const id = ulid();
  await env.DB.prepare(
    `INSERT INTO users (id, tenant_id, workos_user_id, email, display_name, created_at, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`,
  )
    .bind(
      id,
      input.tenantId,
      input.workosUserId ?? null,
      input.email,
      input.displayName ?? null,
      now,
      now,
    )
    .run();
  return {
    id,
    tenantId: input.tenantId,
    workosUserId: input.workosUserId ?? null,
    email: input.email,
    displayName: input.displayName ?? null,
    createdAt: now,
    updatedAt: now,
  };
}

export async function listGoogleAccounts(env: Env, userId: string): Promise<GoogleAccountRecord[]> {
  const result = await env.DB.prepare(
    `SELECT id, user_id, google_sub, email, scopes, is_default, status, last_used_at, created_at, updated_at
     FROM google_accounts
     WHERE user_id = ?1
     ORDER BY is_default DESC, created_at DESC`,
  )
    .bind(userId)
    .all<Record<string, unknown>>();
  return result.results.map(mapGoogleAccount);
}

export async function getGoogleAccount(
  env: Env,
  userId: string,
  accountId: string,
): Promise<GoogleAccountRecord | null> {
  const row = await env.DB.prepare(
    `SELECT id, user_id, google_sub, email, scopes, is_default, status, last_used_at, created_at, updated_at
     FROM google_accounts
     WHERE user_id = ?1 AND id = ?2
     LIMIT 1`,
  )
    .bind(userId, accountId)
    .first<Record<string, unknown>>();
  return row ? mapGoogleAccount(row) : null;
}

export async function updateGoogleAccountStatus(
  env: Env,
  userId: string,
  accountId: string,
  status: GoogleAccountRecord["status"],
): Promise<void> {
  await env.DB.prepare(
    `UPDATE google_accounts
     SET status = ?3, updated_at = ?4
     WHERE user_id = ?1 AND id = ?2`,
  )
    .bind(userId, accountId, status, Date.now())
    .run();
}

export async function setDefaultGoogleAccount(env: Env, userId: string, accountId: string): Promise<void> {
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare(`UPDATE google_accounts SET is_default = 0, updated_at = ?2 WHERE user_id = ?1`).bind(userId, now),
    env.DB.prepare(
      `UPDATE google_accounts
       SET is_default = 1, updated_at = ?3
       WHERE user_id = ?1 AND id = ?2`,
    ).bind(userId, accountId, now),
  ]);
}

export async function listHostConnections(env: Env, userId: string): Promise<HostConnectionRecord[]> {
  const result = await env.DB.prepare(
    `SELECT id, user_id, host_type, mcp_client_id, last_seen_at, revoked_at, created_at
     FROM host_connections
     WHERE user_id = ?1
     ORDER BY created_at DESC`,
  )
    .bind(userId)
    .all<Record<string, unknown>>();
  return result.results.map(mapHostConnection);
}

export async function insertAuditEvent(
  env: Env,
  input: {
    tenantId?: string | null;
    userId?: string | null;
    action: string;
    resource?: string | null;
    metadata?: unknown;
    occurredAt?: number;
  },
): Promise<AuditEventRecord> {
  const event: AuditEventRecord = {
    id: ulid(),
    tenantId: input.tenantId ?? null,
    userId: input.userId ?? null,
    action: input.action,
    resource: input.resource ?? null,
    metadata: input.metadata ?? null,
    occurredAt: input.occurredAt ?? Date.now(),
  };
  await env.DB.prepare(
    `INSERT INTO audit_log (id, tenant_id, user_id, action, resource, metadata, occurred_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`,
  )
    .bind(
      event.id,
      event.tenantId,
      event.userId,
      event.action,
      event.resource,
      JSON.stringify(event.metadata),
      event.occurredAt,
    )
    .run();
  return event;
}

export async function recentAuditEvents(
  env: Env,
  userId: string,
  limit = 20,
): Promise<AuditEventRecord[]> {
  const result = await env.DB.prepare(
    `SELECT id, tenant_id, user_id, action, resource, metadata, occurred_at
     FROM audit_log
     WHERE user_id = ?1
     ORDER BY occurred_at DESC
     LIMIT ?2`,
  )
    .bind(userId, limit)
    .all<Record<string, unknown>>();
  return result.results.map(mapAuditEvent);
}
