import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, extname, join } from 'node:path';
import sharp from 'sharp';
import { MAX_UPLOAD_BYTES } from '../../lib/upload-limits';

/** Same longest-side / quality ladder the browser uploader uses (lib/convert-upload-image.ts). */
const ENCODE_STEPS = [
  [3000, 88],
  [2400, 85],
  [2000, 80],
  [1600, 75],
] as const;

/**
 * Card label from a file name: drops the extension, and skips files still
 * marked for review by the label-loteria-images skill ("TODO(...) - ...").
 */
export function labelFromFilename(path: string): string | null {
  const stem = basename(path, extname(path)).trim();
  if (/^TODO\(/i.test(stem)) return null;
  return stem.normalize('NFC');
}

/** Decodes with sharp, falling back to macOS `sips` for HEIC (sharp's prebuilt libvips has no HEVC decoder). */
async function readDecodable(path: string): Promise<Buffer> {
  const raw = readFileSync(path);
  try {
    await sharp(raw).toBuffer();
    return raw;
  } catch {
    const tmp = mkdtempSync(join(tmpdir(), 'loteria-mcp-'));
    try {
      const out = join(tmp, 'converted.jpg');
      execFileSync('sips', ['-s', 'format', 'jpeg', path, '--out', out], { stdio: 'ignore' });
      return readFileSync(out);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }
}

export interface PreparedImage {
  dataUrl: string;
  bytes: number;
  width: number;
  height: number;
  /** Uploaded width ÷ the source photo's (EXIF-rotated) width. */
  scale: number;
}

export interface CropRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Maps a crop given in the source photo's pixels onto the shrunk upload, the
 * way the admin bulk uploader does, clamped to the uploaded image.
 */
export function scaleCrop(
  crop: CropRect,
  image: Pick<PreparedImage, 'scale' | 'width' | 'height'>
): CropRect {
  const x = Math.min(Math.max(0, Math.round(crop.x * image.scale)), image.width - 1);
  const y = Math.min(Math.max(0, Math.round(crop.y * image.scale)), image.height - 1);
  return {
    x,
    y,
    width: Math.max(1, Math.min(Math.round(crop.width * image.scale), image.width - x)),
    height: Math.max(1, Math.min(Math.round(crop.height * image.scale), image.height - y)),
  };
}

/**
 * A local photo as the `data:image/jpeg;base64,...` string POST
 * /api/boards/[id]/cards expects: EXIF-rotated, HEIC converted, and shrunk
 * until it fits the server's upload cap.
 */
export async function prepareImage(path: string): Promise<PreparedImage> {
  const input = await readDecodable(path);
  const meta = await sharp(input).metadata();
  // Width as displayed (EXIF orientations 5-8 are rotated 90°), the frame crop coordinates use.
  const sourceWidth = (meta.orientation ?? 1) >= 5 ? meta.height! : meta.width!;
  for (const [maxSide, quality] of ENCODE_STEPS) {
    const { data, info } = await sharp(input)
      .rotate()
      .resize(maxSide, maxSide, { fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#ffffff' })
      .jpeg({ quality, mozjpeg: true })
      .toBuffer({ resolveWithObject: true });
    if (data.length <= MAX_UPLOAD_BYTES) {
      return {
        dataUrl: `data:image/jpeg;base64,${data.toString('base64')}`,
        bytes: data.length,
        width: info.width,
        height: info.height,
        scale: info.width / sourceWidth,
      };
    }
  }
  throw new Error(`${basename(path)} is still over ${MAX_UPLOAD_BYTES} bytes at the smallest size`);
}
