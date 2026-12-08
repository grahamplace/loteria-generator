import { createHash, timingSafeEqual } from 'node:crypto';

/** Shortest ADMIN_API_TOKEN accepted; a shorter one disables token auth. */
export const MIN_ADMIN_API_TOKEN_LENGTH = 32;

function digest(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}

/**
 * True when `authorization` is `Bearer <token>` and the token matches
 * `expected` (ADMIN_API_TOKEN). Compares SHA-256 digests in constant time, so
 * neither the token's length nor its contents leak through timing. Used by the
 * local admin MCP server (`mcp/loteria-admin/`) to act as the admin account.
 */
export function bearerTokenMatches(
  authorization: string | null,
  expected: string | undefined = process.env.ADMIN_API_TOKEN
): boolean {
  if (!expected || expected.length < MIN_ADMIN_API_TOKEN_LENGTH) return false;
  const match = authorization?.match(/^Bearer\s+(\S+)$/i);
  if (!match) return false;
  return timingSafeEqual(digest(match[1]), digest(expected));
}
