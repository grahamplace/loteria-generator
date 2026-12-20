import OpenAI, { toFile } from 'openai';
import { NonRetriableError } from 'inngest';
import { eq } from 'drizzle-orm';
import { db, cards } from '@/db';
import { uploadIllustration, deleteReplacedIllustrations, fetchBlob } from '@/lib/blob';
import { normalizeImageForOpenAI } from '@/lib/image-normalize';
import { extractCrop } from '@/lib/crop-region';
import { inngest } from '../client';
import { illustrationRegenerateRequested } from '../events';
import { cardChannel, boardChannel } from '../channels';
import { isSupportedUploadMime } from '@/lib/image-formats';
import { buildIllustrationPrompt, ILLUSTRATION_MODEL } from '@/lib/illustration-prompt';
import { resolveImageCategory } from '@/lib/image-category-ai';
import { invalidateBoardPreview } from '@/lib/invalidate-board-preview';
import { withAITrace } from '@/lib/ai-tracing';
import { illustrationEditInput } from '@/lib/illustration-edit';
import { safetyIdentifier } from '@/lib/openai-safety';
import { stopIfContentBlocked } from '@/lib/inngest/content-blocked';
import { IDENTIFIER_BLOCKED_PREFIX } from '@/lib/generation-error';
import { isOpenAIBlocked, markOpenAIBlocked } from '@/lib/openai-blocked';
import { isUserBanned } from '@/lib/user-ban';
import { withSheetOverlay } from '@/lib/sheet-split';

const openai = new OpenAI({
  apiKey: process.env.OPENAI_API_KEY,
});

export const regenerateIllustration = inngest.createFunction(
  {
    id: 'regenerate-illustration',
    triggers: [illustrationRegenerateRequested],
    concurrency: { key: 'event.data.userId', limit: 1 },
    retries: 2,
    onFailure: async ({ event, error, step }) => {
      const { cardId, boardId, userId } = event.data.event.data as {
        cardId: string;
        boardId: string;
        userId: string;
      };
      const message = error.message || 'Failed to regenerate illustration';

      if (message.startsWith(IDENTIFIER_BLOCKED_PREFIX)) {
        await step.run('mark-openai-blocked', async () => {
          console.error('OpenAI blocked a user safety_identifier', { userId, cardId });
          await markOpenAIBlocked(userId);
        });
      }

      await step.run('persist-error', async () => {
        await db
          .update(cards)
          .set({
            status: 'error',
            errorMessage: message,
            errorDismissedAt: null,
            updatedAt: new Date(),
          })
          .where(eq(cards.id, cardId));
      });

      const ch = cardChannel({ cardId });
      await step.realtime.publish('error', ch.error, { message });
      await step.realtime.publish('publish-board-error', boardChannel({ boardId }).cardUpdated, {
        cardId,
        status: 'error',
        errorMessage: message,
      });
    },
  },
  async ({ event, step }) => {
    const { cardId, boardId, userId, originalImageUrl, promptOverlay, editIllustrationUrl } =
      event.data;
    const ch = cardChannel({ cardId });

    // Admin-banned users get no jobs at all (lib/user-ban.ts).
    if (await step.run('check-banned', () => isUserBanned(userId))) {
      throw new NonRetriableError('user is banned');
    }

    if (await step.run('check-openai-blocked', () => isOpenAIBlocked(userId))) {
      throw new NonRetriableError(`${IDENTIFIER_BLOCKED_PREFIX}user is blocked by OpenAI`);
    }

    await step.run('set-processing', async () => {
      await db
        .update(cards)
        .set({ status: 'processing', errorMessage: null, updatedAt: new Date() })
        .where(eq(cards.id, cardId));
    });

    await step.realtime.publish('publish-board-processing', boardChannel({ boardId }).cardUpdated, {
      cardId,
      status: 'processing',
    });

    // Read from the row rather than the event so every sender (admin
    // regenerate, retry-failed) gets the same crop.
    const cropData = await step.run('load-crop', async () => {
      const card = await db.query.cards.findFirst({ where: eq(cards.id, cardId) });
      return card?.cropData ?? null;
    });

    const illustrationUrl = await step.run('generate-and-upload-illustration', async () => {
      const card = await db.query.cards.findFirst({
        where: eq(cards.id, cardId),
        columns: { fromSheet: true, imageCategory: true },
      });
      const { buffer, contentType } = await fetchBlob(originalImageUrl);
      if (!isSupportedUploadMime(contentType)) {
        throw new Error(
          `Unsupported image format "${contentType}". Please upload PNG, JPEG, WebP, GIF, or AVIF.`
        );
      }
      // Crop before AI, as generate-card-artwork does. The AI drawing is then
      // served as-is, so it must not stay marked preserveOriginal (below).
      const sourceBuffer = cropData ? await extractCrop(buffer, cropData) : buffer;
      const notes = promptOverlay?.trim();
      const input =
        editIllustrationUrl && notes
          ? await illustrationEditInput(editIllustrationUrl, sourceBuffer, notes)
          : await (async () => {
              const { category, classified } = await resolveImageCategory(
                card?.imageCategory,
                sourceBuffer,
                { userId, boardId, cardId }
              );
              if (classified) {
                await db.update(cards).set({ imageCategory: category }).where(eq(cards.id, cardId));
              }
              const normalized = await normalizeImageForOpenAI(sourceBuffer);
              return {
                image: await toFile(normalized, 'image.png', { type: 'image/png' }),
                prompt: buildIllustrationPrompt(
                  withSheetOverlay(card?.fromSheet === true, promptOverlay),
                  undefined,
                  category
                ),
              };
            })();
      const illustrationModel = ILLUSTRATION_MODEL;
      const result = await withAITrace(
        'regenerate-illustration',
        { userId, boardId, cardId, model: illustrationModel },
        () =>
          openai.images.edit({
            model: illustrationModel,
            ...input,
            size: '1024x1536',
            ...safetyIdentifier(userId),
          })
      ).catch(stopIfContentBlocked);
      const b64 = result.data?.[0]?.b64_json;
      if (!b64) throw new Error('Failed to generate illustration');
      const illustrationBuffer = Buffer.from(b64, 'base64');
      return uploadIllustration(userId, boardId, cardId, illustrationBuffer);
    });

    await step.run('persist-illustration', async () => {
      const previous = await db.query.cards.findFirst({
        where: eq(cards.id, cardId),
        columns: { illustrationUrl: true, savedIllustrationUrl: true },
      });
      await db
        .update(cards)
        .set({
          illustrationUrl,
          savedIllustrationUrl: illustrationUrl,
          status: 'completed',
          errorMessage: null,
          // cropData is kept so "Use original photo" can restore the same crop.
          preserveOriginal: false,
          updatedAt: new Date(),
        })
        .where(eq(cards.id, cardId));
      await deleteReplacedIllustrations(
        [previous?.illustrationUrl, previous?.savedIllustrationUrl],
        illustrationUrl
      );
    });

    await step.run('invalidate-preview', async () => {
      await invalidateBoardPreview(boardId, userId);
    });

    await step.realtime.publish('publish-illustration', ch.illustration, { illustrationUrl });
    await step.realtime.publish('publish-board-completed', boardChannel({ boardId }).cardUpdated, {
      cardId,
      status: 'completed',
      illustrationUrl,
    });

    return { cardId, illustrationUrl };
  }
);
