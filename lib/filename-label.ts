/**
 * Derive a card label from an uploaded file's name by stripping the last
 * extension and trimming whitespace. Returns '' when nothing usable remains.
 * macOS stores accents as separate characters (e + ´); NFC joins them.
 */
export function filenameToLabel(filename: string): string {
  // Trim whitespace first
  const trimmed = filename.normalize('NFC').trim();

  // If nothing remains after trimming, return empty
  if (!trimmed) {
    return '';
  }

  // Find the last dot to identify the extension
  const lastDot = trimmed.lastIndexOf('.');

  // If there's a dot and content before it (lastDot > 0), strip the extension
  // If lastDot === 0, the filename starts with a dot (like ".png"), so there's no name
  if (lastDot > 0) {
    return trimmed.slice(0, lastDot).trim();
  }

  // If no dot or dot at start, return the trimmed name (or empty if it's just ".something")
  return lastDot === 0 ? '' : trimmed;
}

/**
 * Names cameras, phones and apps give files: IMG_4821, PXL_20260102_1234,
 * DSC01234, 20260102_123456, image0, Screenshot 2026-…, WhatsApp Image 2026-…,
 * FullSizeRender, and UUIDs. "(1)" and "copy" endings are ignored.
 */
const AUTO_NAMES = [
  /^(img|dsc|dscn|dscf|pxl|mvimg|vid|image|photo|foto|imagen|picture)?[\s_-]*(e?\d[\d\s_-]*)?$/i,
  /^(img|pxl|mvimg)[_-]\d/i,
  /^(screen ?shot|captura de pantalla|whatsapp image|fullsizerender)(?![a-z])/i,
  /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/i,
];

/** The file name as a card label, or '' when a device rather than a person named it. */
export function chosenFilenameLabel(filename: string | null | undefined): string {
  const label = filenameToLabel(filename ?? '').slice(0, 200);
  const base = label.replace(/(\s*\(\d+\)|\s+copy)+$/i, '');
  return AUTO_NAMES.some((pattern) => pattern.test(base)) ? '' : label;
}
