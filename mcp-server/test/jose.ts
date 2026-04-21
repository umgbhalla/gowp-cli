export type JWTPayload = Record<string, unknown> & {
  sub?: string;
  email?: string;
  exp?: number;
  iss?: string;
  scope?: string;
  jti?: string;
};

export function createRemoteJWKSet() {
  return {};
}

export async function jwtVerify(): Promise<{ payload: JWTPayload }> {
  throw new Error("jose stub invoked in tests");
}

export const errors = {
  JWSSignatureVerificationFailed: class JWSSignatureVerificationFailed extends Error {},
  JWKSNoMatchingKey: class JWKSNoMatchingKey extends Error {},
};
