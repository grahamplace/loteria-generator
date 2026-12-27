import {
  resolveBoardStyle,
  loadPrintFonts,
  drawThemeFrame,
  printColor,
  strokeBorder,
  type ResolvedBoardStyle,
} from './themes/render-style';
import type { BoardStyleOptions } from './themes/presets';
export type { BoardStyleOptions } from './themes/presets';
import { jsPDF } from 'jspdf';
import {
  shouldIncludeCallerSheet,
  buildCallerSheetEntries,
  addCallerSheetPages,
  type CallerSheetLabels,
} from './caller-sheet';
import { fitRiddle } from './riddle-layout';
import {
  DEFAULT_EXPORT_BOARD_COUNT,
  MIN_EXPORT_BOARD_COUNT,
  MAX_EXPORT_BOARD_COUNT,
  PRINT_SAFE_MARGIN_PX,
} from '@/lib/constants';
import {
  computeBoardLayout,
  fitBoardTitle,
  BOARD_TITLE_BAND_PX,
  BOARD_TITLE_MAX_FONT_PX,
  BOARD_TITLE_MIN_FONT_PX,
} from './board-layout';
import { createJpegPageEncoder, PDF_PAGE_JPEG_QUALITY } from './pdf-page-budget';

/**
 * Bytes held back from a size budget: PDF structure, plus the caller sheet,
 * which is vector text and lands after the budgeted image pages.
 */
const PDF_BUDGET_OVERHEAD_BYTES = 1_000_000;

export interface LotteriaCard {
  id: string;
  label: string;
  illustration: string;
  number: number;
  riddle?: string | null;
  isProcessing?: boolean;
  error?: string;
}

/**
 * Shuffles an array using Fisher-Yates algorithm
 */
function shuffleArray<T>(array: T[]): T[] {
  const shuffled = [...array];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  return shuffled;
}

/**
 * Creates a unique signature for a board arrangement based on card IDs in order
 */
function getBoardSignature(board: LotteriaCard[]): string {
  return board.map((card) => card.id).join(',');
}

/**
 * Normalizes a requested board count into the supported range. This is the single
 * place that decides what an out-of-range request becomes, so the generator never
 * has to trust its caller.
 */
export function clampBoardCount(value: number): number {
  if (!Number.isFinite(value)) {
    return DEFAULT_EXPORT_BOARD_COUNT;
  }
  return Math.min(MAX_EXPORT_BOARD_COUNT, Math.max(MIN_EXPORT_BOARD_COUNT, Math.floor(value)));
}

/**
 * Generates the requested number of different boards, each with 16 randomly
 * selected cards.
 * Ensures no two boards have the same arrangement to prevent multiple winners.
 */
export function generateBoards(
  cards: LotteriaCard[],
  count: number = DEFAULT_EXPORT_BOARD_COUNT
): LotteriaCard[][] {
  const boardCount = clampBoardCount(count);
  const processedCards = cards.filter((c) => !c.isProcessing && !c.error);

  if (processedCards.length < 16) {
    throw new Error('Need at least 16 processed cards to generate boards');
  }

  const boards: LotteriaCard[][] = [];
  const usedSignatures = new Set<string>();
  const maxAttempts = 100;

  for (let i = 0; i < boardCount; i++) {
    let attempts = 0;
    let board: LotteriaCard[];
    let signature: string;

    do {
      const shuffled = shuffleArray(processedCards);
      board = shuffled.slice(0, 16);
      signature = getBoardSignature(board);
      attempts++;

      if (attempts >= maxAttempts) {
        break;
      }
    } while (usedSignatures.has(signature));

    usedSignatures.add(signature);
    boards.push(board);
  }

  return boards;
}

/**
 * Draws a wobbly/hand-drawn rectangle on the canvas
 */
function drawHandDrawnRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  jitter: number = 3
) {
  const segments = 12;
  const corners = [
    [x, y],
    [x + w, y],
    [x + w, y + h],
    [x, y + h],
  ];

  ctx.beginPath();
  for (let side = 0; side < 4; side++) {
    const [sx, sy] = corners[side];
    const [ex, ey] = corners[(side + 1) % 4];
    for (let i = 0; i <= segments; i++) {
      const t = i / segments;
      const px =
        sx + (ex - sx) * t + (i > 0 && i < segments ? (Math.random() - 0.5) * jitter * 2 : 0);
      const py =
        sy + (ey - sy) * t + (i > 0 && i < segments ? (Math.random() - 0.5) * jitter * 2 : 0);
      if (side === 0 && i === 0) {
        ctx.moveTo(px, py);
      } else {
        ctx.lineTo(px, py);
      }
    }
  }
  ctx.closePath();
  ctx.stroke();
}

function loadImage(
  src: string,
  cache?: Map<string, Promise<HTMLImageElement>>
): Promise<HTMLImageElement> {
  const cached = cache?.get(src);
  if (cached) return cached;
  const loading = new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
  cache?.set(src, loading);
  void loading.catch(() => {
    if (cache?.get(src) === loading) cache.delete(src);
  });
  return loading;
}

/** Whether a six-digit hex color reads as light (perceived brightness over half). */
export function isLightColor(hex: string): boolean {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return r * 0.299 + g * 0.587 + b * 0.114 > 140;
}

/** Line weights shared by the card border and the art that sits inside it. */
const CARD_BORDER = { line: 4, gap: 8 };
/** Height kept clear at the bottom of a card for its label. */
const LABEL_BAND_PX = 58;

/**
 * Source rectangle for "object-fit: cover". `anchorY` picks which part survives
 * a vertical crop: 0 keeps the top, 0.5 the center.
 */
export function coverCrop(
  img: Pick<HTMLImageElement, 'naturalWidth' | 'naturalHeight'>,
  targetAspect: number,
  anchorY = 0.5
) {
  const { naturalWidth, naturalHeight } = img;
  if (naturalWidth / naturalHeight > targetAspect) {
    // Source is wider: crop the sides.
    const sw = naturalHeight * targetAspect;
    return { sx: (naturalWidth - sw) / 2, sy: 0, sw, sh: naturalHeight };
  }
  // Source is taller: crop the top and bottom.
  const sh = naturalWidth / targetAspect;
  return { sx: 0, sy: (naturalHeight - sh) * anchorY, sw: naturalWidth, sh };
}

/** Fills the card with art up to its border, leaving only the label band. */
function drawFullArt(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  x: number,
  y: number,
  cardWidth: number,
  cardHeight: number,
  border: ResolvedBoardStyle['cardBorderStyle']
) {
  // Two-line borders keep their inner line, so the art starts inside it.
  const inset =
    border === 'double'
      ? CARD_BORDER.gap
      : border === 'thick-thin'
        ? CARD_BORDER.gap + CARD_BORDER.line * 1.4
        : 0;
  const width = cardWidth - inset * 2;
  const height = cardHeight - inset - LABEL_BAND_PX;
  // Faces sit in the upper half, so take most of any vertical crop off the bottom.
  const { sx, sy, sw, sh } = coverCrop(img, width / height, 0.25);
  ctx.drawImage(img, sx, sy, sw, sh, x + inset, y + inset, width, height);
}

/** Draws the art centered in the card with its edges faded into the card color. */
function drawFadedArt(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  x: number,
  y: number,
  cardWidth: number,
  cardHeight: number
) {
  // Draw card illustration (portrait orientation, centered with padding)
  const imagePadding = 5;
  const badgeSpace = 30;
  const labelSpace = 40;

  const availableImageWidth = cardWidth - imagePadding * 2;
  const availableImageHeight = cardHeight - imagePadding * 2 - badgeSpace - labelSpace;

  const imageAspectRatio = 2 / 3;
  let imageWidth: number;
  let imageHeight: number;

  if (availableImageWidth / availableImageHeight < imageAspectRatio) {
    imageWidth = availableImageWidth;
    imageHeight = imageWidth / imageAspectRatio;
  } else {
    imageHeight = availableImageHeight;
    imageWidth = imageHeight * imageAspectRatio;
  }

  const imageX = x + (cardWidth - imageWidth) / 2;
  const imageY = y + badgeSpace + (availableImageHeight - imageHeight) / 2 + imagePadding;

  // Draw image with feathered edges using an offscreen canvas + alpha mask
  const feather = 35;
  // Match temporary bitmaps to the target resolution for live previews.
  // Print rendering keeps its original full-resolution path.
  const rasterScale = Math.min(1, Math.abs(ctx.getTransform().a));

  const maskCanvas = document.createElement('canvas');
  maskCanvas.width = imageWidth * rasterScale;
  maskCanvas.height = imageHeight * rasterScale;
  const maskCtx = maskCanvas.getContext('2d')!;
  if (rasterScale !== 1) maskCtx.scale(rasterScale, rasterScale);

  maskCtx.fillStyle = '#fff';
  maskCtx.fillRect(0, 0, imageWidth, imageHeight);

  maskCtx.globalCompositeOperation = 'destination-out';

  const gradL = maskCtx.createLinearGradient(0, 0, feather, 0);
  gradL.addColorStop(0, 'rgba(0,0,0,1)');
  gradL.addColorStop(1, 'rgba(0,0,0,0)');
  maskCtx.fillStyle = gradL;
  maskCtx.fillRect(0, 0, feather, imageHeight);

  const gradR = maskCtx.createLinearGradient(imageWidth, 0, imageWidth - feather, 0);
  gradR.addColorStop(0, 'rgba(0,0,0,1)');
  gradR.addColorStop(1, 'rgba(0,0,0,0)');
  maskCtx.fillStyle = gradR;
  maskCtx.fillRect(imageWidth - feather, 0, feather, imageHeight);

  const gradT = maskCtx.createLinearGradient(0, 0, 0, feather);
  gradT.addColorStop(0, 'rgba(0,0,0,1)');
  gradT.addColorStop(1, 'rgba(0,0,0,0)');
  maskCtx.fillStyle = gradT;
  maskCtx.fillRect(0, 0, imageWidth, feather);

  const gradB = maskCtx.createLinearGradient(0, imageHeight, 0, imageHeight - feather);
  gradB.addColorStop(0, 'rgba(0,0,0,1)');
  gradB.addColorStop(1, 'rgba(0,0,0,0)');
  maskCtx.fillStyle = gradB;
  maskCtx.fillRect(0, imageHeight - feather, imageWidth, feather);

  const offscreen = document.createElement('canvas');
  offscreen.width = imageWidth * rasterScale;
  offscreen.height = imageHeight * rasterScale;
  const offCtx = offscreen.getContext('2d')!;
  if (rasterScale !== 1) offCtx.scale(rasterScale, rasterScale);

  const { sx, sy, sw, sh } = coverCrop(img, imageWidth / imageHeight);
  offCtx.drawImage(img, sx, sy, sw, sh, 0, 0, imageWidth, imageHeight);

  offCtx.globalCompositeOperation = 'destination-in';
  if (rasterScale === 1) {
    offCtx.drawImage(maskCanvas, 0, 0);
    ctx.drawImage(offscreen, imageX, imageY);
  } else {
    offCtx.drawImage(maskCanvas, 0, 0, imageWidth, imageHeight);
    ctx.drawImage(offscreen, imageX, imageY, imageWidth, imageHeight);
  }
}

/**
 * Draws a single card on the canvas at the specified position and size.
 * Includes border, art, number, and label.
 */
export function drawCard(
  ctx: CanvasRenderingContext2D,
  card: LotteriaCard,
  img: HTMLImageElement,
  x: number,
  y: number,
  cardWidth: number,
  cardHeight: number,
  styleOptions: Pick<ResolvedBoardStyle, 'badgeColor' | 'labelColor'> & Partial<ResolvedBoardStyle>,
  renderRiddle = false,
  badgeSize = 70
) {
  const { badgeColor, labelColor } = styleOptions;

  // Caller-deck cards reserve a fixed footer band for the riddle (capped at
  // 500 chars). Player boards pass renderRiddle=false and are unaffected.
  const riddleText = renderRiddle && typeof card.riddle === 'string' ? card.riddle.trim() : '';
  const hasRiddle = riddleText.length > 0;
  const riddleBandHeight = hasRiddle ? Math.round(cardHeight * 0.28) : 0;

  const cardColor = styleOptions.cardColor ?? (styleOptions.themed && styleOptions.backgroundColor);
  const cardTextColor = styleOptions.cardTextColor ?? labelColor;
  if (cardColor) {
    ctx.fillStyle = cardColor;
    ctx.fillRect(x, y, cardWidth, cardHeight);
  }
  const cardBorder = styleOptions.cardBorderStyle ?? 'hand-drawn';
  const drawBorder = () => {
    ctx.strokeStyle = styleOptions.borderColor ?? printColor('--loteria-classic-ink');
    ctx.lineWidth = 3;
    if (cardBorder === 'hand-drawn') {
      drawHandDrawnRect(ctx, x, y, cardWidth, cardHeight, 1);
    } else if (cardBorder !== 'none') {
      strokeBorder(ctx, x, y, cardWidth, cardHeight, cardBorder, CARD_BORDER);
    }
  };
  const fadeEdges = styleOptions.fadeEdges ?? true;
  if (fadeEdges) {
    drawBorder();
    drawFadedArt(ctx, img, x, y, cardWidth, cardHeight - riddleBandHeight);
  } else {
    // The border goes on top so no gap shows between it and the art.
    drawFullArt(ctx, img, x, y, cardWidth, cardHeight - riddleBandHeight, cardBorder);
    drawBorder();
  }

  // Draw number badge (top-left corner). badgeSize is caller-controlled so
  // boards and the larger deck cards can use proportionally bigger numbers.
  const badgeX = x + 10;
  const badgeY = y + 10;

  const numberBadge = styleOptions.numberBadge ?? true;
  if (numberBadge) {
    ctx.fillStyle = badgeColor;
    ctx.beginPath();
    ctx.arc(badgeX + badgeSize / 2, badgeY + badgeSize / 2, badgeSize / 2, 0, Math.PI * 2);
    ctx.fill();
  }

  const numberColor = styleOptions.numberColor ?? printColor('--loteria-number-ink');
  // Glyph fills ~60% of the circle; keep the ratio as the badge scales.
  const numberFont = styleOptions.numberFont ?? 'Caveat';
  ctx.font = `bold ${Math.round(badgeSize * 0.6)}px '${numberFont}', sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  // Nudge left: Caveat digits sit slightly right of the glyph box, so centering
  // on the circle's center looks off without this correction (scales with size).
  const badgeNudge = numberFont === 'Caveat' ? (badgeSize * 3) / 70 : 0;
  const numberText = card.number.toString();
  const numberX = badgeX + badgeSize / 2 - badgeNudge;
  const numberY = badgeY + badgeSize / 2;
  if (!numberBadge) {
    // Without the circle the number sits on the art, so outline it to stay legible.
    ctx.save();
    ctx.strokeStyle = printColor(
      isLightColor(numberColor) ? '--loteria-classic-ink' : '--loteria-number-ink'
    );
    ctx.lineWidth = badgeSize * 0.09;
    ctx.lineJoin = 'round';
    ctx.strokeText(numberText, numberX, numberY);
    ctx.restore();
  }
  ctx.fillStyle = numberColor;
  ctx.fillText(numberText, numberX, numberY);

  // Draw label text (bottom of card)
  ctx.fillStyle = cardTextColor;

  const labelText = card.label.toUpperCase();
  const baseFontSize = 40;
  const labelFont = styleOptions.labelFont ?? 'Jost';
  ctx.font = `normal ${baseFontSize}px '${labelFont}', Arial, Helvetica, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';

  const labelY2 = y + cardHeight - riddleBandHeight - 15;
  const maxLabelWidth = cardWidth - 20;

  let fontSize = baseFontSize;
  let metrics = ctx.measureText(labelText);

  while (metrics.width > maxLabelWidth && fontSize > 22) {
    fontSize -= 1;
    ctx.font = `normal ${fontSize}px '${labelFont}', Arial, Helvetica, sans-serif`;
    metrics = ctx.measureText(labelText);
  }

  ctx.fillText(labelText, x + cardWidth / 2, labelY2);

  // Riddle footer band (caller deck only): hairline + auto-shrinking verse
  if (hasRiddle) {
    const bandTop = y + cardHeight - riddleBandHeight;
    const bandPadX = 28;
    const sepY = bandTop + 8;

    ctx.strokeStyle = printColor(
      styleOptions.legacy ? '--loteria-legacy-cut-guide' : '--loteria-cut-guide'
    );
    ctx.lineWidth = 2;
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.moveTo(x + bandPadX, sepY);
    ctx.lineTo(x + cardWidth - bandPadX, sepY);
    ctx.stroke();

    const textTop = sepY + 22;
    const textBottom = y + cardHeight - 22;
    const maxRiddleWidth = cardWidth - bandPadX * 2;
    const maxRiddleHeight = textBottom - textTop;
    const lineHeightRatio = 1.18;

    const fit = fitRiddle({
      text: riddleText,
      maxWidth: maxRiddleWidth,
      maxHeight: maxRiddleHeight,
      maxFontPx: 46,
      minFontPx: 22,
      lineHeightRatio,
      measureAtFont: (fontPx, s) => {
        ctx.font = `italic ${fontPx}px Arial, Helvetica, sans-serif`;
        return ctx.measureText(s).width;
      },
    });

    ctx.fillStyle = cardTextColor;
    ctx.font = `italic ${fit.fontPx}px Arial, Helvetica, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';

    const lineAdvance = fit.fontPx * lineHeightRatio;
    const blockHeight = fit.lines.length * lineAdvance;
    // Vertically center the verse block within the band's text area
    let lineY = textTop + fit.fontPx + Math.max(0, (maxRiddleHeight - blockHeight) / 2);
    for (const line of fit.lines) {
      ctx.fillText(line, x + cardWidth / 2, lineY);
      lineY += lineAdvance;
    }
  }
}

/**
 * Renders a single board onto a canvas.
 * Board dimensions: 8.5" × 11" (US Letter) at 300 DPI = 2550 × 3300 pixels.
 * A non-blank title is drawn in a band above the grid; the cards shrink to
 * make room so the page margins are unchanged.
 * Optional scale reduces bitmap resolution for previews without changing layout.
 */
export async function renderBoardToCanvas(
  board: LotteriaCard[],
  styleOptions: BoardStyleOptions = {},
  title?: string,
  options: { scale?: number; imageCache?: Map<string, Promise<HTMLImageElement>> } = {}
): Promise<HTMLCanvasElement> {
  const scale = options.scale ?? 1;
  if (!Number.isFinite(scale) || scale <= 0 || scale > 1) {
    throw new Error('Board render scale must be greater than 0 and at most 1');
  }
  const resolved = resolveBoardStyle(styleOptions);
  const { backgroundColor, labelColor } = resolved;

  const width = 2550;
  const height = 3300;
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const ctx = canvas.getContext('2d');

  if (!ctx) {
    throw new Error('Could not get canvas context');
  }
  if (scale !== 1) ctx.scale(scale, scale);

  ctx.fillStyle = backgroundColor;
  ctx.fillRect(0, 0, width, height);

  drawThemeFrame(ctx, width, height, resolved);
  await loadPrintFonts(resolved.font);

  const hasTitle = (title ?? '').trim() !== '';
  const layout = computeBoardLayout({
    width,
    height,
    titleBandHeight: hasTitle ? BOARD_TITLE_BAND_PX : 0,
    hasFrame: resolved.framed,
  });
  const { cardWidth, cardHeight, cardSpacing, offsetX, offsetY, titleBand } = layout;

  if (titleBand) {
    const titleFont = (fontPx: number) =>
      `normal ${fontPx}px '${resolved.font}', Arial, Helvetica, sans-serif`;
    const fit = fitBoardTitle({
      text: title ?? '',
      maxWidth: layout.gridWidth,
      maxFontPx: BOARD_TITLE_MAX_FONT_PX,
      minFontPx: BOARD_TITLE_MIN_FONT_PX,
      measureAtFont: (fontPx, s) => {
        ctx.font = titleFont(fontPx);
        return ctx.measureText(s).width;
      },
    });
    if (fit) {
      // Matches the card labels: Jost, uppercase, label colour.
      ctx.fillStyle = labelColor;
      ctx.font = titleFont(fit.fontPx);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(fit.text, width / 2, titleBand.top + titleBand.height / 2);
    }
  }

  const cardImages = await Promise.all(
    board.map((card) => loadImage(card.illustration, options.imageCache))
  );

  const rows = 4;
  const cols = 4;
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const cardIndex = row * cols + col;
      const card = board[cardIndex];
      const img = cardImages[cardIndex];

      // A partial board (fewer than 16 cards) leaves trailing grid cells empty.
      if (!card || !img) continue;

      const x = offsetX + col * (cardWidth + cardSpacing);
      const y = offsetY + row * (cardHeight + cardSpacing);

      drawCard(ctx, card, img, x, y, cardWidth, cardHeight, resolved, false, 88);
    }
  }

  return canvas;
}

/**
 * Renders a deck page with cards in a 2×2 grid onto a canvas.
 * Page dimensions: 8.5" × 11" (US Letter) at 300 DPI = 2550 × 3300 pixels.
 * Each card prints at exactly 3" × 5" (standard index card); only four
 * 3×5 cards fit per Letter sheet.
 */
export async function renderDeckPageToCanvas(
  cards: LotteriaCard[],
  styleOptions: BoardStyleOptions = {},
  cutInstruction = 'Cut along lines to make individual cards'
): Promise<HTMLCanvasElement> {
  const resolved = resolveBoardStyle(styleOptions);
  const { backgroundColor, labelColor } = resolved;

  const width = 2550;
  const height = 3300;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');

  if (!ctx) {
    throw new Error('Could not get canvas context');
  }

  ctx.fillStyle = backgroundColor;
  ctx.fillRect(0, 0, width, height);

  const rows = 2;
  const cols = 2;
  const cardSpacing = 40;
  // Deck cards are a fixed 3"×5", so margin can't come out of the card size the
  // way it does on a board page. Instead the grid is anchored to the bottom
  // margin and the header rides above it.
  const bottomMargin = 100 + PRINT_SAFE_MARGIN_PX;

  // Cards print at exactly 3" × 5" (standard index card). The full canvas is
  // placed 1:1 onto the 8.5"×11" page (see addImage at 0,0,8.5,11), and the
  // canvas is 300 DPI, so 3" = 900px and 5" = 1500px. At this size only a 2×2
  // grid fits per sheet: 2×3"=6" wide and 2×5"=10" tall, both within Letter.
  const cardWidth = 900; // 3" at 300 DPI
  const cardHeight = 1500; // 5" at 300 DPI

  const gridWidth = cardWidth * cols + cardSpacing * (cols - 1);
  const gridHeight = cardHeight * rows + cardSpacing * (rows - 1);
  const offsetX = (width - gridWidth) / 2;
  const offsetY = height - bottomMargin - gridHeight;

  await loadPrintFonts(resolved.font);

  // Draw header label, sitting a fixed gap above the grid rather than centred in
  // a top band, so it moves down (away from the paper edge) with the grid.
  ctx.fillStyle = resolved.legacy ? printColor('--loteria-legacy-caption') : labelColor;
  ctx.font = resolved.legacy
    ? '500 48px Arial, Helvetica, sans-serif'
    : '500 48px Jost, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(resolved.legacy ? `✂  ${cutInstruction}` : cutInstruction, width / 2, offsetY - 44);

  await loadPrintFonts(resolved.font);

  const cardImages = await Promise.all(cards.map((card) => loadImage(card.illustration)));

  for (let i = 0; i < cards.length; i++) {
    const row = Math.floor(i / cols);
    const col = i % cols;
    const card = cards[i];
    const img = cardImages[i];

    const x = offsetX + col * (cardWidth + cardSpacing);
    const y = offsetY + row * (cardHeight + cardSpacing);

    drawCard(ctx, card, img, x, y, cardWidth, cardHeight, resolved, true, 140);
  }

  // Draw dashed cut lines between cards
  ctx.strokeStyle = printColor(
    resolved.legacy ? '--loteria-legacy-cut-guide' : '--loteria-cut-guide'
  );
  ctx.lineWidth = 2;
  ctx.setLineDash([16, 12]);

  // Vertical cut lines between columns
  for (let col = 1; col < cols; col++) {
    const lineX = offsetX + col * (cardWidth + cardSpacing) - cardSpacing / 2;
    ctx.beginPath();
    ctx.moveTo(lineX, offsetY - 10);
    ctx.lineTo(lineX, offsetY + gridHeight + 10);
    ctx.stroke();
  }

  // Horizontal cut lines between rows
  for (let row = 1; row < rows; row++) {
    const lineY = offsetY + row * (cardHeight + cardSpacing) - cardSpacing / 2;
    ctx.beginPath();
    ctx.moveTo(offsetX - 10, lineY);
    ctx.lineTo(offsetX + gridWidth + 10, lineY);
    ctx.stroke();
  }

  ctx.setLineDash([]);

  return canvas;
}

export interface LoteriaSetPdfOptions {
  /** Printed at the top of every player board page when non-blank. */
  boardTitle?: string;
  sampleLabel?: string;
  cutInstruction?: string;
  /**
   * Keep the whole PDF under this many bytes by lowering page JPEG quality
   * only as far as needed. Omit for the default quality on every page.
   */
  maxBytes?: number;
}

/**
 * Generates a complete Loteria set (the requested number of boards + deck pages)
 * as a single multi-page PDF
 */
export async function generateLoteriaSetPdf(
  cards: LotteriaCard[],
  styleOptions: BoardStyleOptions = {},
  onProgress?: (message: string) => void,
  callerSheetLabels: CallerSheetLabels = { title: 'Caller Sheet' },
  boardCount: number = DEFAULT_EXPORT_BOARD_COUNT,
  options: LoteriaSetPdfOptions = {}
): Promise<Blob> {
  const completed = cards.filter((card) => !card.isProcessing && !card.error);
  if (completed.length === 0) throw new Error('Add at least one completed card to export');
  const isSample = completed.length < 16;
  const boards = isSample
    ? [[...completed].sort((a, b) => a.number - b.number)]
    : generateBoards(completed, clampBoardCount(boardCount));
  const pdf = new jsPDF({ orientation: 'portrait', unit: 'in', format: 'letter' });

  // Deck pages: 4 cards per page — 2×2 grid of 3"×5" cards — ordered by card number.
  const processedCards = [...completed].sort((a, b) => a.number - b.number);
  const cardsPerPage = 4;
  const totalPages = Math.ceil(processedCards.length / cardsPerPage);

  const encodePage = createJpegPageEncoder({
    maxBytes:
      options.maxBytes === undefined
        ? undefined
        : options.maxBytes * 0.97 - PDF_BUDGET_OVERHEAD_BYTES,
    pageCount: boards.length + totalPages,
  });

  // Generate the board pages
  for (let i = 0; i < boards.length; i++) {
    onProgress?.(`Generating board ${i + 1} of ${boards.length}…`);
    if (i > 0) pdf.addPage('letter', 'portrait');
    const canvas = await renderBoardToCanvas(
      boards[i],
      styleOptions,
      isSample
        ? [options.sampleLabel ?? 'Sample', options.boardTitle].filter(Boolean).join(' · ')
        : options.boardTitle
    );
    const imgData = encodePage((quality) => canvas.toDataURL('image/jpeg', quality));
    pdf.addImage(imgData, 'JPEG', 0, 0, 8.5, 11);
  }

  // Generate deck pages
  for (let i = 0; i < totalPages; i++) {
    onProgress?.(`Generating deck page ${i + 1} of ${totalPages}…`);
    pdf.addPage('letter', 'portrait');
    const pageCards = processedCards.slice(i * cardsPerPage, (i + 1) * cardsPerPage);
    const canvas = await renderDeckPageToCanvas(pageCards, styleOptions, options.cutInstruction);
    const imgData = encodePage((quality) => canvas.toDataURL('image/jpeg', quality));
    pdf.addImage(imgData, 'JPEG', 0, 0, 8.5, 11);
  }

  // Caller sheet (only when at least one card has a riddle)
  if (shouldIncludeCallerSheet(cards)) {
    onProgress?.('Generating caller sheet…');
    addCallerSheetPages(pdf, buildCallerSheetEntries(cards), callerSheetLabels);
  }

  onProgress?.('Creating PDF…');
  const pdfBlob = pdf.output('blob');
  return pdfBlob;
}

/**
 * Generates a "preview boards" PDF: every card laid out in order (by card
 * number) into the actual 4×4 board layout, 16 cards per page. The final page
 * may contain fewer than 16 cards — remaining grid cells are left empty.
 *
 * Unlike generateLoteriaSetPdf, this does not randomize/dedupe boards or add
 * deck/caller-sheet pages. It is a sequential preview of the full card set.
 */
export async function generatePreviewBoardsPdf(
  cards: LotteriaCard[],
  styleOptions: BoardStyleOptions = {},
  onProgress?: (message: string) => void,
  options: LoteriaSetPdfOptions = {}
): Promise<Blob> {
  const orderedCards = cards
    .filter((c) => !c.isProcessing && !c.error)
    .sort((a, b) => a.number - b.number);

  if (orderedCards.length === 0) {
    throw new Error('No completed cards to preview');
  }

  const pdf = new jsPDF({ orientation: 'portrait', unit: 'in', format: 'letter' });

  const cardsPerBoard = 16;
  const totalPages = Math.ceil(orderedCards.length / cardsPerBoard);

  for (let i = 0; i < totalPages; i++) {
    onProgress?.(`Generating preview board ${i + 1} of ${totalPages}…`);
    if (i > 0) pdf.addPage('letter', 'portrait');
    const pageCards = orderedCards.slice(i * cardsPerBoard, (i + 1) * cardsPerBoard);
    const canvas = await renderBoardToCanvas(
      pageCards,
      styleOptions,
      orderedCards.length < 16
        ? [options.sampleLabel ?? 'Sample', options.boardTitle].filter(Boolean).join(' · ')
        : options.boardTitle
    );
    const imgData = canvas.toDataURL('image/jpeg', PDF_PAGE_JPEG_QUALITY);
    pdf.addImage(imgData, 'JPEG', 0, 0, 8.5, 11);
  }

  onProgress?.('Creating PDF…');
  return pdf.output('blob');
}
