import { readableBoardWhere } from '@/lib/boards/readable-board';
import { createCardForBoard } from '@/lib/boards/create-card';
import { deleteCardAndRenumber } from '@/lib/boards/delete-card';
import { NextRequest, NextResponse } from 'next/server';
import { getRequestSession } from '@/lib/api-session';
import { db, boards, cards } from '@/db';
import { eq, and, isNull } from 'drizzle-orm';
import { uploadIllustration, deleteReplacedIllustrations, base64ToBuffer } from '@/lib/blob';
import { createCardSchema, updateCardSchema } from '@/lib/validations';
import { invalidateBoardPreview } from '@/lib/invalidate-board-preview';
import { isAdminEmail } from '@/lib/admin';

/**
 * GET /api/boards/[boardId]/cards - List all cards for a board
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

    // Owner, or the admin viewing as customer
    const board = await db.query.boards.findFirst({
      where: readableBoardWhere(boardId, session.user),
    });

    if (!board) {
      return NextResponse.json({ error: 'Board not found' }, { status: 404 });
    }

    const boardCards = await db.query.cards.findMany({
      where: eq(cards.boardId, boardId),
      orderBy: (cards, { asc }) => [asc(cards.number)],
    });

    return NextResponse.json({ cards: boardCards });
  } catch (error) {
    console.error('Error fetching cards:', error);
    return NextResponse.json({ error: 'Failed to fetch cards' }, { status: 500 });
  }
}

/**
 * POST /api/boards/[boardId]/cards - Create a new card
 */
export async function POST(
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
    const parsed = createCardSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Invalid request', details: parsed.error.flatten() },
        { status: 400 }
      );
    }

    // Verify board ownership
    const board = await db.query.boards.findFirst({
      where: and(
        eq(boards.id, boardId),
        eq(boards.userId, session.user.id),
        isNull(boards.deletedAt)
      ),
    });

    if (!board) {
      return NextResponse.json({ error: 'Board not found' }, { status: 404 });
    }

    const result = await createCardForBoard({
      board,
      owner: session.user,
      input: parsed.data,
      locale: request.cookies?.get('LOCALE')?.value === 'es-MX' ? 'es-MX' : 'en',
      source: 'web',
    });
    if (!result.ok) return NextResponse.json(result.body, { status: 403 });

    return NextResponse.json({ card: result.card }, { status: 201 });
  } catch (error) {
    console.error('Error creating card:', error);
    return NextResponse.json({ error: 'Failed to create card' }, { status: 500 });
  }
}

/**
 * PATCH /api/boards/[boardId]/cards - Update a card
 * Body: { cardId, label?, illustrationBase64?, status? }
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

    const isAdmin = isAdminEmail(session.user.email);

    const { boardId } = await params;
    const body = await request.json();
    const parsed = updateCardSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Invalid request', details: parsed.error.flatten() },
        { status: 400 }
      );
    }
    const { cardId, label, riddle, illustrationBase64, status, errorMessage, cropData } =
      parsed.data;

    // Verify ownership
    const card = await db.query.cards.findFirst({
      where: and(
        eq(cards.id, cardId),
        eq(cards.boardId, boardId),
        eq(cards.userId, session.user.id)
      ),
    });

    if (!card) {
      return NextResponse.json({ error: 'Card not found' }, { status: 404 });
    }

    // Build update object
    const updateData: Partial<typeof cards.$inferInsert> = {
      updatedAt: new Date(),
    };

    if (label !== undefined) {
      updateData.label = label;
    }

    if (riddle !== undefined) {
      updateData.riddle = riddle;
    }

    if (status !== undefined) {
      updateData.status = status;
    }

    if (errorMessage !== undefined) {
      updateData.errorMessage = errorMessage;
    }

    if ((isAdmin || card.preserveOriginal) && cropData !== undefined) {
      updateData.cropData = cropData;
    }

    // Upload illustration if provided
    if (illustrationBase64) {
      try {
        const buffer = base64ToBuffer(illustrationBase64);
        const illustrationUrl = await uploadIllustration(session.user.id, boardId, cardId, buffer);
        updateData.illustrationUrl = illustrationUrl;
        updateData.savedIllustrationUrl = illustrationUrl;
      } catch (uploadError) {
        console.error('Error uploading illustration:', uploadError);
        updateData.status = 'error';
        updateData.errorMessage = 'Failed to upload illustration';
      }
    }

    const [updatedCard] = await db
      .update(cards)
      .set(updateData)
      .where(eq(cards.id, cardId))
      .returning();

    if (updateData.illustrationUrl) {
      await deleteReplacedIllustrations(
        [card.illustrationUrl, card.savedIllustrationUrl],
        updateData.illustrationUrl
      );
    }
    await invalidateBoardPreview(boardId, session.user.id);

    return NextResponse.json({ card: updatedCard });
  } catch (error) {
    console.error('Error updating card:', error);
    return NextResponse.json({ error: 'Failed to update card' }, { status: 500 });
  }
}

/**
 * DELETE /api/boards/[boardId]/cards - Delete a card
 * Query param: cardId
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
    const { searchParams } = new URL(request.url);
    const cardId = searchParams.get('cardId');

    if (!cardId) {
      return NextResponse.json({ error: 'Card ID required' }, { status: 400 });
    }

    // Verify ownership
    const card = await db.query.cards.findFirst({
      where: and(
        eq(cards.id, cardId),
        eq(cards.boardId, boardId),
        eq(cards.userId, session.user.id)
      ),
    });

    if (!card) {
      return NextResponse.json({ error: 'Card not found' }, { status: 404 });
    }

    await deleteCardAndRenumber(boardId, cardId, session.user.id, { isDefault: card.isDefault });

    await invalidateBoardPreview(boardId, session.user.id);

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Error deleting card:', error);
    return NextResponse.json({ error: 'Failed to delete card' }, { status: 500 });
  }
}
