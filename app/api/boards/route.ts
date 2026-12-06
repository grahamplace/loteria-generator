import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/lib/auth';
import { headers } from 'next/headers';
import { db, boards, userProfiles } from '@/db';
import { and, eq, desc, isNull } from 'drizzle-orm';
import { createBoardSchema } from '@/lib/validations';
import { isAdminEmail } from '@/lib/admin';
import { DEFAULT_BOARD_NAME } from '@/lib/constants';
import {
  BOARD_LIMIT_REACHED,
  findFreeBoards,
  isAtFreeBoardLimit,
} from '@/lib/boards/free-board-limit';

/**
 * GET /api/boards - List all boards for the current user
 */
export async function GET() {
  try {
    const session = await auth.api.getSession({
      headers: await headers(),
    });

    if (!session?.user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const userBoards = await db.query.boards.findMany({
      where: and(eq(boards.userId, session.user.id), isNull(boards.deletedAt)),
      orderBy: [desc(boards.createdAt)],
      with: {
        cards: {
          columns: {
            id: true,
            number: true,
            status: true,
            illustrationUrl: true,
          },
        },
      },
    });

    const boardsWithCounts = userBoards.map((board) => {
      const sortedCards = [...board.cards].sort((a, b) => a.number - b.number);
      const previewCards = sortedCards
        .filter((c) => c.status === 'completed' && c.illustrationUrl)
        .slice(0, 16)
        .map((c) => ({ id: c.id, number: c.number }));

      return {
        id: board.id,
        name: board.name,
        styleOptions: board.styleOptions,
        isUnlocked: board.isUnlocked,
        createdAt: board.createdAt,
        updatedAt: board.updatedAt,
        cardCount: board.cards.length,
        completedCardCount: board.cards.filter((c) => c.status === 'completed').length,
        previewCards,
      };
    });

    return NextResponse.json({
      boards: boardsWithCounts,
    });
  } catch (error) {
    console.error('Error fetching boards:', error);
    return NextResponse.json({ error: 'Failed to fetch boards' }, { status: 500 });
  }
}

/**
 * POST /api/boards - Create a new board
 */
export async function POST(request: NextRequest) {
  try {
    const session = await auth.api.getSession({
      headers: await headers(),
    });

    if (!session?.user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const body = await request.json();
    const parsed = createBoardSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Invalid request', details: parsed.error.flatten() },
        { status: 400 }
      );
    }
    const { name, styleOptions, photoMode } = parsed.data;
    const isAdmin = isAdminEmail(session.user.email);

    // Cap free boards so a user can't farm free generations across many boards.
    // Two near-simultaneous requests can both pass this check; that overshoot
    // is small and not worth a lock.
    if (!isAdmin && isAtFreeBoardLimit(await findFreeBoards(session.user.id))) {
      return NextResponse.json(
        { error: 'Board limit reached', code: BOARD_LIMIT_REACHED },
        { status: 403 }
      );
    }

    // Ensure user profile exists
    const existingProfile = await db.query.userProfiles.findFirst({
      where: eq(userProfiles.id, session.user.id),
    });

    if (!existingProfile) {
      // Create user profile on first board creation
      await db.insert(userProfiles).values({
        id: session.user.id,
      });
    }

    // Create the board. Admin-created boards are unlocked so the bulk-upload
    // tool can add a full 54-card deck. This applies to ANY board the admin
    // creates via this route (including the normal dashboard flow) — acceptable
    // since the admin is a single trusted internal account.
    const [newBoard] = await db
      .insert(boards)
      .values({
        userId: session.user.id,
        name: name || DEFAULT_BOARD_NAME,
        styleOptions,
        photoMode,
        isUnlocked: isAdmin,
      })
      .returning();

    return NextResponse.json({ board: newBoard }, { status: 201 });
  } catch (error) {
    console.error('Error creating board:', error);
    return NextResponse.json({ error: 'Failed to create board' }, { status: 500 });
  }
}
