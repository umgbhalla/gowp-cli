import type { Env } from "../env";

interface JsonCache<T> {
  get(env: Env, key: string): Promise<T | null>;
  put(env: Env, key: string, value: T, options?: { expirationTtl?: number }): Promise<void>;
  delete(env: Env, key: string): Promise<void>;
}

async function getJson<T>(namespace: KVNamespace, key: string): Promise<T | null> {
  const raw = await namespace.get(key);
  if (!raw) return null;
  return JSON.parse(raw) as T;
}

async function putJson<T>(
  namespace: KVNamespace,
  key: string,
  value: T,
  options?: { expirationTtl?: number },
): Promise<void> {
  await namespace.put(key, JSON.stringify(value), options);
}

function createJsonCache<T>(binding: keyof Pick<Env, "DISCOVERY_CACHE" | "JWKS_CACHE">): JsonCache<T> {
  return {
    get(env, key) {
      return getJson<T>(env[binding], key);
    },
    put(env, key, value, options) {
      return putJson(env[binding], key, value, options);
    },
    delete(env, key) {
      return env[binding].delete(key);
    },
  };
}

export const discoveryCache = createJsonCache<unknown>("DISCOVERY_CACHE");
export const jwksCache = createJsonCache<unknown>("JWKS_CACHE");
