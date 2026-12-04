import sharp from 'sharp';

export interface SheetTile {
  number: number;
  label: string;
  status: string;
  /** Image bytes, or null when the card has no image yet (processing / error). */
  image: Buffer | null;
}

const TILE_W = 240;
const IMAGE_H = 360; // cards are 2:3 portrait
const CAPTION_H = 44;
const GAP = 8;

function escapeXml(text: string): string {
  return text.replace(/[<>&'"]/g, (c) => `&#${c.charCodeAt(0)};`);
}

function captionSvg(tile: SheetTile): Buffer {
  const flag = tile.status === 'completed' ? '' : ` · ${tile.status.toUpperCase()}`;
  const color =
    tile.status === 'error' ? '#b42318' : tile.status === 'completed' ? '#222' : '#8a6d00';
  const text = escapeXml(`#${tile.number} ${tile.label}${flag}`);
  return Buffer.from(
    `<svg width="${TILE_W}" height="${CAPTION_H}" xmlns="http://www.w3.org/2000/svg">
      <rect width="100%" height="100%" fill="#ffffff"/>
      <text x="6" y="28" font-family="Helvetica, Arial, sans-serif" font-size="17" fill="${color}"
        ${text.length > 22 ? `textLength="${TILE_W - 12}" lengthAdjust="spacingAndGlyphs"` : ''}>${text}</text>
    </svg>`
  );
}

async function placeholder(status: string): Promise<Buffer> {
  return sharp({
    create: { width: TILE_W, height: IMAGE_H, channels: 3, background: '#e8e4dc' },
  })
    .composite([
      {
        input: Buffer.from(
          `<svg width="${TILE_W}" height="${IMAGE_H}" xmlns="http://www.w3.org/2000/svg"><text x="50%" y="50%" text-anchor="middle" font-family="Helvetica" font-size="20" fill="#777">${escapeXml(status)}</text></svg>`
        ),
      },
    ])
    .png()
    .toBuffer();
}

/** One JPEG grid of every card, numbered and labeled, for reviewing a whole board at a glance. */
export async function buildContactSheet(tiles: SheetTile[], columns = 6): Promise<Buffer> {
  const cols = Math.max(1, Math.min(columns, tiles.length));
  const rows = Math.ceil(tiles.length / cols);
  const cellH = IMAGE_H + CAPTION_H;
  const composites = await Promise.all(
    tiles.map(async (tile, i) => {
      const left = GAP + (i % cols) * (TILE_W + GAP);
      const top = GAP + Math.floor(i / cols) * (cellH + GAP);
      let face: Buffer;
      try {
        face = tile.image
          ? await sharp(tile.image)
              .resize(TILE_W, IMAGE_H, { fit: 'contain', background: '#f4efe6' })
              .png()
              .toBuffer()
          : await placeholder(tile.status);
      } catch {
        face = await placeholder('unreadable image');
      }
      return [
        { input: face, left, top },
        { input: captionSvg(tile), left, top: top + IMAGE_H },
      ];
    })
  );
  return sharp({
    create: {
      width: GAP + cols * (TILE_W + GAP),
      height: GAP + rows * (cellH + GAP),
      channels: 3,
      background: '#d9d4ca',
    },
  })
    .composite(composites.flat())
    .jpeg({ quality: 82 })
    .toBuffer();
}
