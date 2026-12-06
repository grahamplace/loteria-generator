import { and, desc, eq } from 'drizzle-orm';
import { db, boards } from '@/db';
import { FREE_BOARD_LIMIT } from '@/lib/constants';

export { BOARD_LIMIT_REACHED } from '@/lib/boards/board-limit-code';

/**
 * The user's free (locked) boards, deleted ones included, newest first.
 * See FREE_BOARD_LIMIT for why deleted boards count.
 */
export async function findFreeBoards(userId: string) {
  return db.query.boards.findMany({
    where: and(eq(boards.userId, userId), eq(boards.isUnlocked, false)),
    columns: { id: true, deletedAt: true },
    orderBy: [desc(boards.updatedAt), desc(boards.createdAt)],
  });
}

export function isAtFreeBoardLimit(freeBoards: unknown[]): boolean {
  return freeBoards.length >= FREE_BOARD_LIMIT;
}
