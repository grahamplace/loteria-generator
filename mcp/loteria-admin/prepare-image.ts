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

/**
 * A local photo as the `data:image/jpeg;base64,...` string POST
 * /api/boards/[id]/cards expects: EXIF-rotated, HEIC converted, and shrunk
 * until it fits the server's upload cap.
 */
export async function prepareImage(path: string): Promise<{ dataUrl: string; bytes: number }> {
  const input = await readDecodable(path);
  for (const [maxSide, quality] of ENCODE_STEPS) {
    const jpeg = await sharp(input)
      .rotate()
      .resize(maxSide, maxSide, { fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#ffffff' })
      .jpeg({ quality, mozjpeg: true })
      .toBuffer();
    if (jpeg.length <= MAX_UPLOAD_BYTES) {
      return { dataUrl: `data:image/jpeg;base64,${jpeg.toString('base64')}`, bytes: jpeg.length };
    }
  }
  throw new Error(`${basename(path)} is still over ${MAX_UPLOAD_BYTES} bytes at the smallest size`);
}
