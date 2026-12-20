type EditableCard = {
  illustrationUrl: string | null;
  savedIllustrationUrl: string | null;
  originalImageUrl: string | null;
  preserveOriginal: boolean;
};

/**
 * The AI drawing an edit would start from, or null when the card has none.
 * In "original photo" mode illustrationUrl is the customer's upload, so only
 * the saved drawing counts there.
 */
export function editableIllustrationUrl(card: EditableCard): string | null {
  if (card.savedIllustrationUrl) return card.savedIllustrationUrl;
  if (card.preserveOriginal || card.illustrationUrl === card.originalImageUrl) return null;
  return card.illustrationUrl;
}
