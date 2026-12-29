import { NextRequest, NextResponse } from 'next/server';
import { count, eq } from 'drizzle-orm';
import { db, cards } from '@/db';
import { createCardForBoard } from '@/lib/boards/create-card';
import { deleteCardAndRenumber } from '@/lib/boards/delete-card';
import { getPhoneUploadBoard } from '@/lib/phone-upload/board';
import { phoneUploadSchema } from '@/lib/validations';

function linkExpired() {
  return NextResponse.json({ error: 'Link expired', code: 'LINK_EXPIRED' }, { status: 401 });
}

/** GET /api/phone-upload - How full the board is, for a phone returning to the page */
export async function GET() {
  try {
    const access = await getPhoneUploadBoard();
    if (!access) return linkExpired();
    const [{ value }] = await db
      .select({ value: count() })
      .from(cards)
      .where(eq(cards.boardId, access.board.id));
    return NextResponse.json({
      boardId: access.board.id,
      cardCount: value,
      isUnlocked: access.board.isUnlocked,
    });
  } catch (error) {
    console.error('Error reading phone upload board:', error);
    return NextResponse.json({ error: 'Failed to load board' }, { status: 500 });
  }
}

/** POST /api/phone-upload - Add one photo to the board the scanned link names */
export async function POST(request: NextRequest) {
  try {
    const access = await getPhoneUploadBoard();
    if (!access) return linkExpired();

    const parsed = phoneUploadSchema.safeParse(await request.json());
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Invalid request', details: parsed.error.flatten() },
        { status: 400 }
      );
    }
    // The phone scanned another board's code since this page opened.
    if (parsed.data.boardId !== access.board.id) return linkExpired();

    const result = await createCardForBoard({
      board: access.board,
      owner: access.owner,
      input: {
        originalImageBase64: parsed.data.originalImageBase64,
        originalFilename: parsed.data.originalFilename,
        label: parsed.data.label,
      },
      locale: parsed.data.locale ?? 'en',
      source: 'phone',
    });
    // The phone only needs the outcome; card details stay behind the owner's session.
    if (!result.ok) return NextResponse.json({ code: result.body.code }, { status: 403 });
    if (result.card.status === 'error') {
      // The photo never reached storage. Free its slot so the phone's retry starts clean.
      await deleteCardAndRenumber(access.board.id, result.card.id, access.owner.id, {
        isDefault: false,
      });
      return NextResponse.json({ error: 'Failed to upload photo' }, { status: 502 });
    }
    return NextResponse.json({ ok: true }, { status: 201 });
  } catch (error) {
    console.error('Error adding photo from phone:', error);
    return NextResponse.json({ error: 'Failed to upload photo' }, { status: 500 });
  }
}
