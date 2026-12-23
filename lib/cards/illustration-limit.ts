import { getGenerationLimit, getReillustrationLimit, type Board, type Card } from '@/db/schema';

/**
 * Whether the board is out of illustrations for this card. A photo that was
 * never drawn counts as a new photo, however its drawing is requested;
 * everything else is a redo.
 */
export function isIllustrationLimitReached(
  card: Pick<Card, 'preserveOriginal' | 'savedIllustrationUrl'>,
  board: Pick<Board, 'isUnlocked' | 'generationLimitOverride' | 'imageGenerationsUsed'>
): boolean {
  const neverDrawn = card.preserveOriginal && !card.savedIllustrationUrl;
  const limit = neverDrawn ? getGenerationLimit(board) : getReillustrationLimit(board);
  return board.imageGenerationsUsed >= limit;
}
