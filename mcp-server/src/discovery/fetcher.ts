import type { Env } from "../env";
import type { DiscoveryDocument } from "./schema";

const TTL_SECONDS = 24 * 60 * 60;
const ACCEPT_HEADER = { accept: "application/json" };

function cacheKey(apiName: string, apiVersion: string) {
  return `discovery:${apiName}:${apiVersion}`;
}

function discoveryUrl(apiName: string, apiVersion: string) {
  return `https://www.googleapis.com/discovery/v1/apis/${encodeURIComponent(apiName)}/${encodeURIComponent(apiVersion)}/rest`;
}

export async function fetchDiscovery(
  env: Env,
  apiName: string,
  apiVersion: string,
): Promise<DiscoveryDocument> {
  const key = cacheKey(apiName, apiVersion);
  const cached = await env.DISCOVERY_CACHE.get(key, "json");
  if (cached) {
    return cached as DiscoveryDocument;
  }

  const response = await fetch(discoveryUrl(apiName, apiVersion), {
    headers: ACCEPT_HEADER,
  });

  if (response.ok) {
    const doc = (await response.json()) as DiscoveryDocument;
    await env.DISCOVERY_CACHE.put(key, JSON.stringify(doc), { expirationTtl: TTL_SECONDS });
    return doc;
  }

  const lastGood = await env.DISCOVERY_CACHE.get(key, "json");
  if (response.status >= 500 && lastGood) {
    return lastGood as DiscoveryDocument;
  }

  throw new Error(`Failed to fetch discovery document for ${apiName}/${apiVersion}: HTTP ${response.status}`);
}
