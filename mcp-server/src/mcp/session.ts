import type { McpPrincipal } from "../auth/mcp_oauth";

export const MCP_SESSION_HEADER = "MCP-Session-Id";
export const MCP_PROTOCOL_VERSION = "2025-11-25";

export interface StoredMcpSession {
  id: string;
  protocolVersion: string;
  clientName: string | null;
  clientVersion: string | null;
  createdAt: number;
  lastSeenAt: number;
}

export interface CreateSessionInput {
  id?: string;
  protocolVersion: string;
  clientName?: string;
  clientVersion?: string;
  now?: number;
}

export function generateSessionId(): string {
  const now = Date.now();
  const time = encodeTime(now, 10);
  const random = encodeRandom(16);
  return `${time}${random}`;
}

export function createSessionRecord(input: CreateSessionInput): StoredMcpSession {
  const now = input.now ?? Date.now();
  return {
    id: input.id ?? generateSessionId(),
    protocolVersion: input.protocolVersion,
    clientName: input.clientName ?? null,
    clientVersion: input.clientVersion ?? null,
    createdAt: now,
    lastSeenAt: now,
  };
}

export function sessionHeaderValue(headers: Headers): string | null {
  return headers.get(MCP_SESSION_HEADER) ?? headers.get(MCP_SESSION_HEADER.toLowerCase());
}

export function principalFromHeader(header: string): McpPrincipal {
  return JSON.parse(header) as McpPrincipal;
}

const ENCODING = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

function encodeTime(value: number, length: number): string {
  let output = "";
  for (let index = length - 1; index >= 0; index -= 1) {
    output = ENCODING[value % 32] + output;
    value = Math.floor(value / 32);
  }
  return output;
}

function encodeRandom(length: number): string {
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  let output = "";
  for (const byte of bytes) {
    output += ENCODING[byte % 32];
  }
  return output;
}
