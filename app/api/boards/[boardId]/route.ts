import { mergeBoardStyles } from '@/lib/themes/presets';
import { invalidateBoardPreview } from '@/lib/invalidate-board-preview';
import { NextRequest, NextResponse } from 'next/server';
import { getRequestSession } from '@/lib/api-session';
import { db, boards, getGenerationLimit, getReillustrationLimit } from '@/db';
import { eq, and, isNull } from 'drizzle-orm';
import { updateBoardSchema } from '@/lib/validations';
import { isAdminEmail } from '@/lib/admin';
import { readableBoardWhere } from '@/lib/boards/readable-board';

/**
 * GET /api/boards/[boardId] - Get a single board with its cards
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ boardId: string }> }
) {
  try {
    const session = await getRequestSession();

    if (!session?.user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { boardId } = await params;

    const board = await db.query.boards.findFirst({
      where: readableBoardWhere(boardId, session.user),
      with: {
        cards: {
          orderBy: (cards, { asc }) => [asc(cards.number)],
        },
      },
    });

    if (!board) {
      return NextResponse.json({ error: 'Board not found' }, { status: 404 });
    }

    // Include generation limit info
    const generationLimit = getGenerationLimit(board);
    const generationsRemaining = Math.max(0, generationLimit - board.imageGenerationsUsed);
    const reillustrationsRemaining = Math.max(
      0,
      getReillustrationLimit(board) - board.imageGenerationsUsed
    );
    // The admin's own boards skip these limits, so there is nothing to count down.
    const isUnlimited = board.userId === session.user.id && isAdminEmail(session.user.email);

    return NextResponse.json({
      board: { ...board, viewingAsAdmin: board.userId !== session.user.id },
      generationLimit,
      generationsRemaining: isUnlimited ? null : generationsRemaining,
      reillustrationsRemaining: isUnlimited ? null : reillustrationsRemaining,
    });
  } catch (error) {
    console.error('Error fetching board:', error);
    return NextResponse.json({ error: 'Failed to fetch board' }, { status: 500 });
  }
}

/**
 * PATCH /api/boards/[boardId] - Update a board
 */
export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ boardId: string }> }
) {
  try {
    const session = await getRequestSession();

    if (!session?.user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { boardId } = await params;
    const body = await request.json();
    const parsed = updateBoardSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Invalid request', details: parsed.error.flatten() },
        { status: 400 }
      );
    }
    const { name, styleOptions, photoMode } = parsed.data;

    // Verify ownership
    const existingBoard = await db.query.boards.findFirst({
      where: and(
        eq(boards.id, boardId),
        eq(boards.userId, session.user.id),
        isNull(boards.deletedAt)
      ),
    });

    if (!existingBoard) {
      return NextResponse.json({ error: 'Board not found' }, { status: 404 });
    }

    // Build update object
    const updateData: Partial<typeof boards.$inferInsert> = {
      updatedAt: new Date(),
    };

    if (name !== undefined) {
      updateData.name = name;
    }

    if (styleOptions !== undefined) {
      updateData.styleOptions = mergeBoardStyles(existingBoard.styleOptions, styleOptions);
    }

    if (photoMode !== undefined) updateData.photoMode = photoMode;
    if (styleOptions !== undefined || name !== undefined)
      await invalidateBoardPreview(boardId, session.user.id);

    const [updatedBoard] = await db
      .update(boards)
      .set(updateData)
      .where(eq(boards.id, boardId))
      .returning();

    return NextResponse.json({ board: updatedBoard });
  } catch (error) {
    console.error('Error updating board:', error);
    return NextResponse.json({ error: 'Failed to update board' }, { status: 500 });
  }
}

/**
 * DELETE /api/boards/[boardId] - Delete a board and all its cards
 */
export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ boardId: string }> }
) {
  try {
    const session = await getRequestSession();

    if (!session?.user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { boardId } = await params;

    // Verify ownership
    const existingBoard = await db.query.boards.findFirst({
      where: and(
        eq(boards.id, boardId),
        eq(boards.userId, session.user.id),
        isNull(boards.deletedAt)
      ),
    });

    if (!existingBoard) {
      return NextResponse.json({ error: 'Board not found' }, { status: 404 });
    }

    // Soft delete: hide the board from its owner but keep the row, cards and
    // images so an admin can restore it.
    await db.update(boards).set({ deletedAt: new Date() }).where(eq(boards.id, boardId));

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Error deleting board:', error);
    return NextResponse.json({ error: 'Failed to delete board' }, { status: 500 });
  }
}
