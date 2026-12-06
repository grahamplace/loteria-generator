// Admin bans. A banned user is locked out three ways:
//   1. setUserBanned deletes their sessions, so the next uncached session
//      check signs them out (better-auth's cookie cache can keep a session
//      alive for up to 5 minutes; see lib/auth.ts).
//   2. The session.create hook in lib/auth.ts refuses new sign-ins.
//   3. Generation jobs check isUserBanned first, so no AI spend in that window.
import { eq } from 'drizzle-orm';
import { db, session, userProfiles } from '@/db';

export async function isUserBanned(userId: string): Promise<boolean> {
  const row = await db.query.userProfiles.findFirst({
    where: eq(userProfiles.id, userId),
    columns: { bannedAt: true },
  });
  return row?.bannedAt != null;
}

/** Bans or unbans. Works without a profile row. Banning ends every session. */
export async function setUserBanned(userId: string, banned: boolean): Promise<Date | null> {
  const bannedAt = banned ? new Date() : null;
  await db
    .insert(userProfiles)
    .values({ id: userId, bannedAt })
    .onConflictDoUpdate({ target: userProfiles.id, set: { bannedAt, updatedAt: new Date() } });
  if (banned) await db.delete(session).where(eq(session.userId, userId));
  return bannedAt;
}
