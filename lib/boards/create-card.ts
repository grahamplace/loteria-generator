import { eq } from 'drizzle-orm';
import { db, cards, IMAGE_GENERATION_LIMIT_PAID, getGenerationLimit, type Board } from '@/db';
import type { Card, CropData } from '@/db/schema';
import { insertCardsWithinLimit } from '@/lib/boards/add-cards';
import { FREE_CARD_LIMIT, TOTAL_CARD_COUNT } from '@/lib/constants';
import { uploadOriginalImage, base64ToBuffer, getContentTypeFromDataUrl } from '@/lib/blob';
import { inngest } from '@/lib/inngest/client';
import { cardGenerateRequested } from '@/lib/inngest/events';
import { invalidateBoardPreview } from '@/lib/invalidate-board-preview';
import { getPostHogClient } from '@/lib/posthog-server';
import { isAdminEmail } from '@/lib/admin';

type CreateCardResult =
  | { ok: true; card: Card }
  | {
      ok: false;
      body: {
        error: string;
        message: string;
        code: 'CARD_LIMIT_REACHED' | 'GENERATION_LIMIT_REACHED';
        limit?: number;
        used?: number;
      };
    };

/**
 * Adds one card to a board: enforces the card and generation limits, stores the
 * photo and queues the illustration. The caller must already have checked that
 * the request may write to `board`, either as its signed-in owner (`web`) or
 * through a scanned link (`phone`), or that the caller is the admin adding to
 * anyone's board (`admin`). `skipIllustration` and `cropData` only apply to
 * `admin` and to the admin's own boards, as does `skipLabeling` without a label.
 */
export async function createCardForBoard({
  board,
  owner,
  input,
  locale,
  source,
}: {
  board: Board;
  owner: { id: string; email: string };
  input: {
    originalImageBase64?: string;
    label?: string;
    originalFilename?: string;
    skipLabeling?: boolean;
    skipIllustration?: boolean;
    cropData?: CropData;
  };
  locale: 'en' | 'es-MX';
  source: 'web' | 'phone' | 'admin';
}): Promise<CreateCardResult> {
  const boardId = board.id;
  const { originalImageBase64, label } = input;
  const isAdmin = source === 'admin' || isAdminEmail(owner.email);
  let skipLabeling = input.skipLabeling === true && (isAdmin || Boolean(label?.trim()));
  let skipIllustration = isAdmin && input.skipIllustration === true;
  const cropData = isAdmin ? (input.cropData ?? null) : null;

  // Check card limit
  const existingCards = await db.query.cards.findMany({
    where: eq(cards.boardId, boardId),
  });

  const maxCards = board.isUnlocked ? TOTAL_CARD_COUNT : FREE_CARD_LIMIT;

  if (existingCards.length >= maxCards) {
    return {
      ok: false,
      body: {
        error: 'Card limit reached',
        message: board.isUnlocked
          ? `Maximum of ${TOTAL_CARD_COUNT} cards allowed`
          : `Unlock this board to add more than ${FREE_CARD_LIMIT} cards`,
        code: 'CARD_LIMIT_REACHED',
      },
    };
  }

  // The admin panel picks photo or drawing per card, whatever the board's mode.
  if (board.photoMode === 'original' && source !== 'admin') {
    skipIllustration = true;
    skipLabeling = true;
  }

  // Check AI generation limit before creating the card so over-limit uploads
  // are rejected up front (the Inngest job increments the counter on success).
  const skipAIProcessing = process.env.NEXT_PUBLIC_SKIP_AI_PROCESSING === 'true';
  if (originalImageBase64 && !skipAIProcessing && !isAdmin && !skipIllustration) {
    const generationLimit = getGenerationLimit(board);
    if (board.imageGenerationsUsed >= generationLimit) {
      return {
        ok: false,
        body: {
          error: 'Generation limit reached',
          message: board.isUnlocked
            ? `You've used all ${generationLimit} image generations for this board.`
            : `You've used all ${generationLimit} free image generations. Unlock this board for ${IMAGE_GENERATION_LIMIT_PAID} total generations.`,
          code: 'GENERATION_LIMIT_REACHED',
          limit: generationLimit,
          used: board.imageGenerationsUsed,
        },
      };
    }
  }
  const initialStatus = originalImageBase64 && !skipAIProcessing ? 'processing' : 'pending';
  const [newCard] = await insertCardsWithinLimit(boardId, owner.id, [
    {
      label: label || '',
      originalFilename: input.originalFilename || null,
      status: initialStatus,
      preserveOriginal: skipIllustration,
      cropData,
    },
  ]);
  if (!newCard)
    return {
      ok: false,
      body: {
        error: 'Card limit reached',
        code: 'CARD_LIMIT_REACHED',
        message: `This set allows ${maxCards} cards.`,
      },
    };

  // Upload original image to blob storage if provided
  if (originalImageBase64) {
    try {
      if (skipAIProcessing) {
        // Skip blob upload entirely — use the base64 data URL directly. This
        // mode is for E2E tests and avoids touching production blob storage.
        await db
          .update(cards)
          .set({
            originalImageUrl: originalImageBase64,
            illustrationUrl: originalImageBase64,
            status: 'completed',
            updatedAt: new Date(),
          })
          .where(eq(cards.id, newCard.id));
        newCard.originalImageUrl = originalImageBase64;
        newCard.illustrationUrl = originalImageBase64;
        newCard.status = 'completed';
      } else {
        const buffer = base64ToBuffer(originalImageBase64);
        const contentType = getContentTypeFromDataUrl(originalImageBase64);

        const originalUrl = await uploadOriginalImage(
          owner.id,
          boardId,
          newCard.id,
          buffer,
          contentType
        );
        newCard.originalImageUrl = originalUrl;

        if (skipIllustration && skipLabeling) {
          // No AI work is required: the uploaded photo is preserved as the
          // card face (cropped at serve time) with a filename label. Finalize
          // the card in-request so it never enters a background "processing"
          // state and never depends on the Inngest worker running. (Routing it
          // through Inngest would leave it stuck "processing" whenever the
          // worker is down, and make it eligible for AI retry/regenerate.)
          await db
            .update(cards)
            .set({
              originalImageUrl: originalUrl,
              illustrationUrl: originalUrl,
              status: 'completed',
              updatedAt: new Date(),
            })
            .where(eq(cards.id, newCard.id));
          newCard.illustrationUrl = originalUrl;
          newCard.status = 'completed';
        } else {
          // Update card with image URL
          await db
            .update(cards)
            .set({ originalImageUrl: originalUrl })
            .where(eq(cards.id, newCard.id));

          // Hand off AI generation (label and/or illustration) to Inngest.
          await inngest.send(
            cardGenerateRequested.create({
              cardId: newCard.id,
              boardId,
              userId: owner.id,
              originalImageUrl: originalUrl,
              skipLabeling,
              skipIllustration,
              cropData: cropData ?? undefined,
            })
          );
        }
      }
    } catch (uploadError) {
      console.error('Error uploading image:', uploadError);
      // Card was created, but image upload failed
      await db
        .update(cards)
        .set({ status: 'error', errorMessage: 'Failed to upload image' })
        .where(eq(cards.id, newCard.id));
      newCard.status = 'error';
    }
  }

  // Events are filed under the owner, who didn't do this if the admin did.
  const posthog = source === 'admin' ? null : getPostHogClient();
  if (posthog) {
    posthog.capture({
      distinctId: owner.id,
      event: 'card_upload_started',
      properties: {
        board_id: boardId,
        card_id: newCard.id,
        board_is_unlocked: board.isUnlocked,
        theme: board.styleOptions?.presetId ?? 'classic',
        photo_mode: board.photoMode,
        locale,
        source,
      },
    });
    await posthog.shutdown();
  }

  await invalidateBoardPreview(boardId, owner.id);

  return { ok: true, card: newCard };
}
