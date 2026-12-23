/** Start counting down once a paid board has fewer than this many left. */
export const LOW_ILLUSTRATIONS_THRESHOLD = 20;

export interface IllustrationsRemaining {
  /** For new photos. */
  newPhotos: number;
  /** For redrawing cards already on the board. */
  redos: number;
}

/**
 * What the board page should count down, or null while there are plenty. Once no
 * new photo can be added (none left, or the board is full), only redos matter.
 */
export function illustrationsLeftNotice(
  { newPhotos, redos }: IllustrationsRemaining,
  isBoardFull: boolean
): { kind: 'newPhotos' | 'redos'; count: number } | null {
  if (newPhotos <= 0) return { kind: 'redos', count: redos };
  const kind = isBoardFull ? 'redos' : 'newPhotos';
  const count = isBoardFull ? redos : newPhotos;
  return count < LOW_ILLUSTRATIONS_THRESHOLD ? { kind, count } : null;
}
