import { NextRequest, NextResponse } from 'next/server';
import { headers } from 'next/headers';
import { and, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { auth } from '@/lib/auth';
import { db, boards, cards } from '@/db';
import { isAdminEmail } from '@/lib/admin';
import { photoModeSchema } from '@/lib/validations';
import { CardPhotoModeError, changeCardPhotoMode } from '@/lib/cards/photo-mode';

const STATUS: Record<CardPhotoModeError['code'], number> = {
  NO_PHOTO: 400,
  GENERATION_LIMIT_REACHED: 403,
  BUSY: 409,
  CONFLICT: 409,
  QUEUE_FAILED: 503,
};

const settings = z.object({ photoMode: photoModeSchema });

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ boardId: string; cardId: string }> }
) {
  try {
    const session = await auth.api.getSession({ headers: await headers() });
    if (!session?.user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    const parsed = settings.safeParse(await request.json());
    if (!parsed.success) return NextResponse.json({ error: 'Invalid photo mode' }, { status: 400 });
    const { boardId, cardId } = await params;
    const board = await db.query.boards.findFirst({
      where: and(
        eq(boards.id, boardId),
        eq(boards.userId, session.user.id),
        isNull(boards.deletedAt)
      ),
    });
    if (!board) return NextResponse.json({ error: 'Board not found' }, { status: 404 });
    const card = await db.query.cards.findFirst({
      where: and(
        eq(cards.id, cardId),
        eq(cards.boardId, boardId),
        eq(cards.userId, session.user.id)
      ),
    });
    if (!card) return NextResponse.json({ error: 'Card not found' }, { status: 404 });
    const limitBoard = isAdminEmail(session.user.email) ? null : board;
    return NextResponse.json({
      card: await changeCardPhotoMode(card, parsed.data.photoMode, limitBoard),
    });
  } catch (error) {
    if (error instanceof CardPhotoModeError) {
      return NextResponse.json(
        { error: error.message, code: error.code },
        { status: STATUS[error.code] }
      );
    }
    console.error('Error changing card photo mode:', error);
    return NextResponse.json({ error: 'Failed to change photo mode' }, { status: 500 });
  }
}
