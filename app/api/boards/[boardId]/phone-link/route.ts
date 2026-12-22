import { NextRequest, NextResponse } from 'next/server';
import { and, eq, isNull } from 'drizzle-orm';
import { db, boards } from '@/db';
import { getRequestSession } from '@/lib/api-session';
import { createPhoneLinkToken } from '@/lib/phone-upload/token';

/** POST /api/boards/[boardId]/phone-link - Sign a link that lets a phone add photos without signing in */
export async function POST(
  _request: NextRequest,
  { params }: { params: Promise<{ boardId: string }> }
) {
  try {
    const session = await getRequestSession();
    if (!session?.user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { boardId } = await params;
    const board = await db.query.boards.findFirst({
      where: and(
        eq(boards.id, boardId),
        eq(boards.userId, session.user.id),
        isNull(boards.deletedAt)
      ),
      columns: { id: true },
    });
    if (!board) {
      return NextResponse.json({ error: 'Board not found' }, { status: 404 });
    }

    const { token, expiresAt } = createPhoneLinkToken(board.id);
    return NextResponse.json(
      { path: `/p/${token}`, expiresAt: expiresAt.toISOString() },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (error) {
    console.error('Error creating phone link:', error);
    return NextResponse.json({ error: 'Failed to create phone link' }, { status: 500 });
  }
}
