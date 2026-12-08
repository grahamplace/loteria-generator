import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterAll, describe, expect, it } from 'vitest';
import { MAX_UPLOAD_BYTES } from '../../lib/upload-limits';
import { labelFromFilename, prepareImage, scaleCrop } from './prepare-image';

describe('labelFromFilename', () => {
  it('uses the file name without extension', () => {
    expect(labelFromFilename('/x/El corazón de pollo.heic')).toBe('El corazón de pollo');
  });

  it('normalizes macOS decomposed accents to NFC', () => {
    expect(labelFromFilename('/x/El árbol.png')).toBe('El árbol');
  });

  it('skips files still marked TODO', () => {
    expect(labelFromFilename('/x/TODO(extra) - chrysanthemum tea.jpg')).toBeNull();
  });
});

describe('prepareImage', () => {
  const dir = mkdtempSync(join(tmpdir(), 'prepare-image-test-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('shrinks a large noisy photo under the upload cap as a JPEG data URL', async () => {
    const size = 4000;
    const noise = Buffer.alloc(size * size * 3);
    for (let i = 0; i < noise.length; i++) noise[i] = (i * 2654435761) >>> 24;
    const path = join(dir, 'big.png');
    writeFileSync(
      path,
      await sharp(noise, { raw: { width: size, height: size, channels: 3 } })
        .png()
        .toBuffer()
    );

    const { dataUrl, bytes } = await prepareImage(path);
    expect(dataUrl.startsWith('data:image/jpeg;base64,')).toBe(true);
    expect(bytes).toBeLessThanOrEqual(MAX_UPLOAD_BYTES);
    const meta = await sharp(Buffer.from(dataUrl.split(',')[1], 'base64')).metadata();
    expect(Math.max(meta.width!, meta.height!)).toBeLessThanOrEqual(3000);
  }, 30_000); // encodes a 4000px image up to 4 times; slow on CI runners
});

describe('scaleCrop', () => {
  it('scales source-pixel crops onto the shrunk upload', () => {
    expect(
      scaleCrop(
        { x: 1000, y: 400, width: 2000, height: 3000 },
        { scale: 0.5, width: 2000, height: 1500 }
      )
    ).toEqual({ x: 500, y: 200, width: 1000, height: 1300 });
  });

  it('clamps to the image bounds', () => {
    expect(
      scaleCrop({ x: -10, y: 0, width: 9999, height: 10 }, { scale: 1, width: 100, height: 100 })
    ).toEqual({ x: 0, y: 0, width: 100, height: 10 });
  });
});
