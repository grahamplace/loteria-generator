import { NextRequest, NextResponse } from 'next/server';
import { getAdminSession } from '@/lib/admin';
import { db, cards, boards } from '@/db';
import { eq } from 'drizzle-orm';
import { inngest } from '@/lib/inngest/client';
import { isImageCategory, type ImageCategory } from '@/lib/image-category';
import { editableIllustrationUrl } from '@/lib/editable-illustration';

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ cardId: string }> }
) {
  if (!(await getAdminSession())) {
    return new NextResponse('Not found', { status: 404 });
  }

  const { cardId } = await params;

  let overlay: string | null = null;
  // undefined: keep the stored category. null ('auto'): clear it so the job
  // classifies the image again.
  let imageCategory: ImageCategory | null | undefined;
  // 'edit' changes the current drawing per the overlay; the default redraws
  // from the original photo.
  let edit = false;
  try {
    const body = (await request.json()) as {
      promptOverlay?: string;
      imageCategory?: unknown;
      mode?: unknown;
    };
    edit = body.mode === 'edit';
    overlay = body.promptOverlay?.trim() || null;
    if (body.imageCategory === 'auto') imageCategory = null;
    else if (isImageCategory(body.imageCategory)) imageCategory = body.imageCategory;
  } catch {
    // No/invalid body — treat as no overlay.
  }

  const card = await db.query.cards.findFirst({
    where: eq(cards.id, cardId),
  });

  if (!card || !card.originalImageUrl) {
    return NextResponse.json({ error: 'Card not found or has no original image' }, { status: 404 });
  }

  const editIllustrationUrl = edit ? editableIllustrationUrl(card) : null;
  if (edit && !overlay) {
    return NextResponse.json({ error: 'Editing needs instructions' }, { status: 400 });
  }
  if (edit && !editIllustrationUrl) {
    return NextResponse.json({ error: 'Card has no illustration to edit' }, { status: 400 });
  }

  const board = await db.query.boards.findFirst({
    where: eq(boards.id, card.boardId),
  });

  if (!board) {
    return NextResponse.json({ error: 'Board not found' }, { status: 404 });
  }

  await db
    .update(cards)
    .set({
      promptOverlay: overlay,
      ...(imageCategory !== undefined && { imageCategory }),
      updatedAt: new Date(),
    })
    .where(eq(cards.id, card.id));

  await inngest.send({
    name: 'card/illustration.regenerate',
    data: {
      cardId: card.id,
      boardId: card.boardId,
      userId: card.userId,
      originalImageUrl: card.originalImageUrl,
      promptOverlay: overlay ?? undefined,
      ...(editIllustrationUrl && { editIllustrationUrl }),
    },
  });

  return NextResponse.json({ success: true });
}
