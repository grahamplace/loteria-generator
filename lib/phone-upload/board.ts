import { cookies } from 'next/headers';
import { and, eq, isNull } from 'drizzle-orm';
import { db, boards, user } from '@/db';
import { isUserBanned } from '@/lib/user-ban';
import { verifyPhoneLinkToken } from '@/lib/phone-upload/token';

/** Holds the token after a scan. Set by app/p/[token]/route.ts. */
export const PHONE_UPLOAD_COOKIE = 'phone_upload';

/**
 * The board this phone may add photos to, and its owner. Null once the link
 * expires, the board is deleted, or the owner is banned. This grants adding
 * photos only; every other board route still needs a real session.
 */
export async function getPhoneUploadBoard() {
  const grant = verifyPhoneLinkToken((await cookies()).get(PHONE_UPLOAD_COOKIE)?.value);
  if (!grant) return null;

  const board = await db.query.boards.findFirst({
    where: and(eq(boards.id, grant.boardId), isNull(boards.deletedAt)),
  });
  if (!board) return null;

  const [owner, banned] = await Promise.all([
    db.query.user.findFirst({
      where: eq(user.id, board.userId),
      columns: { id: true, email: true },
    }),
    isUserBanned(board.userId),
  ]);
  if (!owner || banned) return null;
  return { board, owner };
}
