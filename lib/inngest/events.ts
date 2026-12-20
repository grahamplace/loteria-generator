import { eventType } from 'inngest';
import { z } from 'zod';

export const cardGenerateRequested = eventType('card/generate.requested', {
  schema: z.object({
    cardId: z.string().uuid(),
    boardId: z.string().uuid(),
    userId: z.string(),
    originalImageUrl: z.string().url(),
    skipLabeling: z.boolean().optional(),
    skipIllustration: z.boolean().optional(),
    fromSheet: z.boolean().optional(),
    /** Re-dispatches (e.g. photo-mode toggle) never re-run sheet detection. */
    skipSheetDetection: z.boolean().optional(),
    /** Edit this existing illustration with the card's notes instead of redrawing from the photo. */
    editIllustrationUrl: z.string().url().optional(),
    cropData: z
      .object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() })
      .optional(),
  }),
});

export const illustrationRegenerateRequested = eventType('card/illustration.regenerate', {
  schema: z.object({
    cardId: z.string().uuid(),
    boardId: z.string().uuid(),
    userId: z.string(),
    originalImageUrl: z.string().url(),
    promptOverlay: z.string().optional(),
    /** Edit this existing illustration with promptOverlay instead of redrawing from the photo. */
    editIllustrationUrl: z.string().url().optional(),
  }),
});

export const campaignEmailRequested = eventType('admin/campaign-email.requested', {
  schema: z.object({
    templateKey: z.string(),
    userIds: z.array(z.string()).min(1),
  }),
});
