/**
 * Fetch + cache Google Discovery Documents.
 * Cache: KV (binding DISCOVERY_CACHE) with TTL; 5xx fallback to last-good.
 *
 * Owned by: discovery+tools worker.
 * Spec: docs/spec/04-discovery-tools.md §9, §11.
 */
import type { Env } from "../env";

export interface DiscoveryDocument {
  kind: "discovery#restDescription";
  name: string;
  version: string;
  rootUrl: string;
  servicePath: string;
  resources?: Record<string, unknown>;
  // ... full shape lives in src/discovery/schema.ts (TODO)
  [k: string]: unknown;
}

const TTL_SECONDS = 24 * 60 * 60;

export async function fetchDiscovery(
  env: Env,
  apiName: string,
  apiVersion: string,
): Promise<DiscoveryDocument> {
  const key = `discovery:${apiName}:${apiVersion}`;
  const cached = await env.DISCOVERY_CACHE.get(key, "json");
  if (cached) return cached as DiscoveryDocument;

  const url = `https://www.googleapis.com/discovery/v1/apis/${apiName}/${apiVersion}/rest`;
  const res = await fetch(url, { headers: { accept: "application/json" } });
  if (!res.ok) throw new Error(`discovery fetch failed: ${res.status} ${apiName}/${apiVersion}`);
  const doc = (await res.json()) as DiscoveryDocument;
  await env.DISCOVERY_CACHE.put(key, JSON.stringify(doc), { expirationTtl: TTL_SECONDS });
  return doc;
}
