import { NextRequest, NextResponse } from 'next/server';
import { and, eq, isNull } from 'drizzle-orm';
import { getAdminSession } from '@/lib/admin';
import { db, boards, user } from '@/db';
import { createCardForBoard } from '@/lib/boards/create-card';
import { createCardSchema } from '@/lib/validations';

/**
 * POST /api/admin/boards/[id]/cards - Admin adds a card to any user's board.
 * The card belongs to the board's owner, like every other card on it.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!(await getAdminSession())) {
    return new NextResponse('Not found', { status: 404 });
  }

  try {
    const { id } = await params;
    const parsed = createCardSchema
      .required({ originalImageBase64: true })
      .safeParse(await req.json());
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Invalid request', details: parsed.error.flatten() },
        { status: 400 }
      );
    }

    const [row] = await db
      .select({ board: boards, owner: { id: user.id, email: user.email } })
      .from(boards)
      .innerJoin(user, eq(boards.userId, user.id))
      .where(and(eq(boards.id, id), isNull(boards.deletedAt)))
      .limit(1);
    if (!row) {
      return NextResponse.json({ error: 'Board not found' }, { status: 404 });
    }

    const result = await createCardForBoard({
      board: row.board,
      owner: row.owner,
      input: parsed.data,
      locale: 'en',
      source: 'admin',
    });
    if (!result.ok) return NextResponse.json(result.body, { status: 403 });

    return NextResponse.json({ card: result.card }, { status: 201 });
  } catch (error) {
    console.error('Error creating card (admin):', error);
    return NextResponse.json({ error: 'Failed to create card' }, { status: 500 });
  }
}
