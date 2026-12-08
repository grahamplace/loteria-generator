import { headers } from 'next/headers';
import { eq } from 'drizzle-orm';
import { auth } from '@/lib/auth';
import { db, user } from '@/db';
import { ADMIN_EMAIL } from '@/lib/admin';
import { bearerTokenMatches } from '@/lib/admin-token';

type RequestSession = { user: { id: string; email: string } };

/**
 * The signed-in user for an API route. Browsers authenticate with the
 * better-auth session cookie as before. Scripts (the local admin MCP server in
 * `mcp/loteria-admin/`) send `Authorization: Bearer $ADMIN_API_TOKEN` and act
 * as the admin account. Token auth is off unless ADMIN_API_TOKEN is set.
 */
export async function getRequestSession(): Promise<RequestSession | null> {
  const requestHeaders = await headers();

  if (bearerTokenMatches(requestHeaders.get('authorization'))) {
    const admin = await db.query.user.findFirst({ where: eq(user.email, ADMIN_EMAIL) });
    return admin ? { user: { id: admin.id, email: admin.email } } : null;
  }

  const session = await auth.api.getSession({ headers: requestHeaders });
  return session?.user ? { user: { id: session.user.id, email: session.user.email } } : null;
}
