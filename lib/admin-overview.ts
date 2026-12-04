import { db, user, boards, cards } from '@/db';
import { and, count, eq, desc, inArray, isNotNull, isNull, sql } from 'drizzle-orm';

/** Queries behind the /admin overview, shared with GET /api/admin/overview. */

const openError = and(eq(cards.status, 'error'), isNull(cards.errorDismissedAt));

export async function getAdminStats() {
  const [[userCount], [boardCount], [unlockedCount], [cardCount], [errorCount], [dismissedCount]] =
    await Promise.all([
      db.select({ count: count() }).from(user),
      db.select({ count: count() }).from(boards),
      db.select({ count: count() }).from(boards).where(eq(boards.isUnlocked, true)),
      db.select({ count: count() }).from(cards),
      db.select({ count: count() }).from(cards).where(openError),
      db
        .select({ count: count() })
        .from(cards)
        .where(and(eq(cards.status, 'error'), isNotNull(cards.errorDismissedAt))),
    ]);

  return {
    users: userCount.count,
    boards: boardCount.count,
    unlockedBoards: unlockedCount.count,
    cards: cardCount.count,
    errors: errorCount.count,
    dismissedErrors: dismissedCount.count,
  };
}

export async function getOpenCardErrors(limit = 10) {
  return db
    .select({
      cardId: cards.id,
      cardNumber: cards.number,
      errorMessage: cards.errorMessage,
      cardCreatedAt: cards.createdAt,
      boardId: boards.id,
      boardName: boards.name,
      userEmail: user.email,
    })
    .from(cards)
    .innerJoin(boards, eq(cards.boardId, boards.id))
    .innerJoin(user, eq(cards.userId, user.id))
    .where(openError)
    .orderBy(desc(cards.updatedAt))
    .limit(limit);
}

export async function getRecentSignups() {
  const signups = await db
    .select({ id: user.id, email: user.email, name: user.name, createdAt: user.createdAt })
    .from(user)
    .orderBy(desc(user.createdAt))
    .limit(10);
  if (signups.length === 0) return [];

  const userBoards = await db
    .select({
      id: boards.id,
      name: boards.name,
      userId: boards.userId,
      deletedAt: boards.deletedAt,
      paid: sql<boolean>`${boards.stripePaymentId} is not null`,
      cardCount: sql<number>`(select count(*) from cards where cards.board_id = "boards"."id")`,
    })
    .from(boards)
    .where(
      inArray(
        boards.userId,
        signups.map((u) => u.id)
      )
    )
    .orderBy(desc(boards.updatedAt));

  return signups.map((u) => {
    const owned = userBoards.filter((b) => b.userId === u.id);
    // Already newest-first; prefer a board the user hasn't deleted.
    const latest = owned.find((b) => !b.deletedAt) ?? owned[0];
    return {
      ...u,
      boardCount: owned.length,
      paid: owned.some((b) => b.paid),
      latestBoard: latest
        ? {
            id: latest.id,
            name: latest.name,
            cardCount: Number(latest.cardCount),
            deleted: !!latest.deletedAt,
          }
        : null,
    };
  });
}
