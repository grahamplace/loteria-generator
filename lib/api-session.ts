import { createHash, timingSafeEqual } from 'node:crypto';
import { headers } from 'next/headers';
import { eq } from 'drizzle-orm';
import { auth } from '@/lib/auth';
import { db, user } from '@/db';
import { ADMIN_EMAIL } from '@/lib/admin';

/** Shortest ADMIN_API_TOKEN accepted; a shorter one disables token auth. */
export const MIN_ADMIN_API_TOKEN_LENGTH = 32;

type RequestSession = { user: { id: string; email: string } };

function digest(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}

/**
 * True when `authorization` is `Bearer <token>` and the token matches
 * `expected`. Compares SHA-256 digests in constant time, so neither the
 * token's length nor its contents leak through timing.
 */
export function bearerTokenMatches(
  authorization: string | null,
  expected: string | undefined
): boolean {
  if (!expected || expected.length < MIN_ADMIN_API_TOKEN_LENGTH) return false;
  const match = authorization?.match(/^Bearer\s+(\S+)$/i);
  if (!match) return false;
  return timingSafeEqual(digest(match[1]), digest(expected));
}

/**
 * The signed-in user for an API route. Browsers authenticate with the
 * better-auth session cookie as before. Scripts (the local admin MCP server in
 * `mcp/loteria-admin/`) send `Authorization: Bearer $ADMIN_API_TOKEN` and act
 * as the admin account. Token auth is off unless ADMIN_API_TOKEN is set.
 */
export async function getRequestSession(): Promise<RequestSession | null> {
  const requestHeaders = await headers();

  if (bearerTokenMatches(requestHeaders.get('authorization'), process.env.ADMIN_API_TOKEN)) {
    const admin = await db.query.user.findFirst({ where: eq(user.email, ADMIN_EMAIL) });
    return admin ? { user: { id: admin.id, email: admin.email } } : null;
  }

  const session = await auth.api.getSession({ headers: requestHeaders });
  return session?.user ? { user: { id: session.user.id, email: session.user.email } } : null;
}
