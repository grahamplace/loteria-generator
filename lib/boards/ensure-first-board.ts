import { and, eq, desc, isNull } from 'drizzle-orm';
import { db, boards, userProfiles } from '@/db';
import { isAdminEmail } from '@/lib/admin';
import { DEFAULT_BOARD_NAME } from '@/lib/constants';
import { findFreeBoards, isAtFreeBoardLimit } from '@/lib/boards/free-board-limit';

export interface EnsureFirstBoardResult {
  boardId: string;
  /** True when a board was just created, false when the user already had one. */
  created: boolean;
  /**
   * How many boards the user has *after* this call. `created: true` always
   * implies `boardCount: 1`.
   */
  boardCount: number;
}

/**
 * Find-or-create the user's first board.
 *
 * Called from two places:
 * - `lib/auth.ts` `databaseHooks.user.create.after` — the invariant. A board
 *   exists the instant the user row does, whatever redirect or provider follows.
 * - the `/start` landing route — the idempotent repair, which also covers users
 *   who signed up before the hook existed.
 *
 * Idempotent: if the user already has boards it returns their most recent one
 * and creates nothing, so it is safe to hit on any post-auth redirect. If they
 * have none left but are at FREE_BOARD_LIMIT, it restores their latest deleted
 * free board instead of creating one.
 */
export async function ensureFirstBoard(
  user: { id: string; email?: string | null },
  preferredBoardId?: string
): Promise<EnsureFirstBoardResult> {
  const existing = await db.query.boards.findMany({
    where: and(eq(boards.userId, user.id), isNull(boards.deletedAt)),
    orderBy: [desc(boards.updatedAt), desc(boards.createdAt)],
  });

  if (existing.length > 0) {
    // Never trust a cookie as authorization: only choose from this user's boards.
    const preferred = existing.find((board) => board.id === preferredBoardId);
    return {
      boardId: preferred?.id ?? existing[0].id,
      created: false,
      boardCount: existing.length,
    };
  }

  // A user who deleted every board after using up their free boards gets their
  // most recent one back instead of a new one, so delete-all can't reset the cap.
  if (!isAdminEmail(user.email)) {
    const freeBoards = await findFreeBoards(user.id);
    if (isAtFreeBoardLimit(freeBoards)) {
      const [restore] = freeBoards;
      await db.update(boards).set({ deletedAt: null }).where(eq(boards.id, restore.id));
      return { boardId: restore.id, created: false, boardCount: 1 };
    }
  }

  // Ensure the user profile row exists (mirrors POST /api/boards).
  // onConflictDoNothing because /start can render more than once for the same
  // signup (redirect + RSC prefetch), and a bare insert loses that race with a
  // duplicate-key 500 on the brand-new user's very first page.
  await db.insert(userProfiles).values({ id: user.id }).onConflictDoNothing();

  const [board] = await db
    .insert(boards)
    .values({
      userId: user.id,
      name: DEFAULT_BOARD_NAME,
      isUnlocked: isAdminEmail(user.email),
    })
    .returning();

  return { boardId: board.id, created: true, boardCount: 1 };
}
