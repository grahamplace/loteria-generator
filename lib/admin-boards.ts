import { db, boards, user } from '@/db';
import { desc, eq, gt, sql } from 'drizzle-orm';

/** Every board with at least one card, across all users, newest activity first. Backs /admin/boards and GET /api/admin/boards. */
export async function getAdminBoardList() {
  const cardCount =
    sql<number>`(select count(*) from cards where cards.board_id = "boards"."id")`.as('card_count');

  const result = await db
    .select({
      id: boards.id,
      name: boards.name,
      styleOptions: boards.styleOptions,
      isUnlocked: boards.isUnlocked,
      paid: sql<boolean>`${boards.stripePaymentId} is not null`,
      deletedAt: boards.deletedAt,
      imageGenerationsUsed: boards.imageGenerationsUsed,
      generationLimitOverride: boards.generationLimitOverride,
      updatedAt: boards.updatedAt,
      ownerEmail: user.email,
      ownerId: user.id,
      cardCount,
      exportCount: sql<number>`(select count(*) from board_exports e where e.board_id = "boards"."id" and e.source <> 'admin')`,
    })
    .from(boards)
    .innerJoin(user, eq(boards.userId, user.id))
    .where(gt(sql<number>`(select count(*) from cards where cards.board_id = "boards"."id")`, 0))
    .orderBy(desc(boards.updatedAt));

  return result.map((b) => ({
    id: b.id,
    name: b.name,
    styleOptions: b.styleOptions,
    isUnlocked: b.isUnlocked,
    paid: b.paid,
    deleted: b.deletedAt !== null,
    imageGenerationsUsed: b.imageGenerationsUsed,
    generationLimitOverride: b.generationLimitOverride,
    ownerEmail: b.ownerEmail,
    ownerId: b.ownerId,
    cardCount: Number(b.cardCount),
    exportCount: Number(b.exportCount),
    updatedAt: b.updatedAt.toISOString(),
  }));
}
