import { createHash } from 'node:crypto';
import { NextResponse } from 'next/server';
import sharp from 'sharp';
import type { CropData } from '@/db/schema';
import { fetchBlobBuffer, readThumbnail, uploadThumbnail } from '@/lib/blob';
import { CARD_DETAIL_THUMB_WIDTH, CARD_GRID_THUMB_WIDTH } from '@/lib/card-image';
import { cropExtractRegion } from '@/lib/crop-math';
import { DERIVED_IMAGE_CACHE_CONTROL } from '@/lib/image-proxy';

/** Only the widths the app asks for, so a caller cannot fill the store with odd sizes. */
const STORED_WIDTHS = [CARD_GRID_THUMB_WIDTH, CARD_DETAIL_THUMB_WIDTH];

/**
 * Card images whose bytes never change once a card points at them, so a stored
 * thumbnail cannot go stale. `sheet-crop.png` is left out: a retried sheet split
 * rewrites it in place.
 */
const STABLE_SOURCE = /^(.+)\/((?:illustration(?:-[\w-]+)?|original)\.png)$/;

/**
 * Where a thumbnail is stored: next to its source, so deleting the card's folder
 * removes it too. Null when this image or width should not be stored.
 */
export function thumbnailPath(
  sourceUrl: string,
  crop: CropData | null,
  width: number
): string | null {
  if (!STORED_WIDTHS.includes(width)) return null;
  const match = STABLE_SOURCE.exec(new URL(sourceUrl).pathname.slice(1));
  if (!match) return null;
  const [, folder, file] = match;
  const cropKey = crop
    ? `-crop${createHash('sha256')
        .update([crop.x, crop.y, crop.width, crop.height].join(','))
        .digest('hex')
        .slice(0, 12)}`
    : '';
  return `${folder}/thumbs/${file.replace('.png', '')}${cropKey}-w${width}.webp`;
}

async function renderThumbnail(sourceUrl: string, crop: CropData | null, width: number) {
  const source = await fetchBlobBuffer(sourceUrl);
  let pipeline = sharp(source).rotate();
  if (crop) {
    const meta = await sharp(source).metadata();
    const region = cropExtractRegion(crop, meta.width ?? 0, meta.height ?? 0);
    if (region) pipeline = pipeline.extract(region);
  }
  return pipeline.resize({ width, withoutEnlargement: true }).webp({ quality: 75 }).toBuffer();
}

/**
 * Serve a card thumbnail from the stored copy, making that copy on first view.
 * Reading the 2-4MB source on every view was most of the image traffic.
 *
 * The caller must already have checked that this request may see the card.
 * Returns null when the image is not one we store; serve it the usual way.
 */
export async function serveStoredThumbnail({
  sourceUrl,
  crop,
  width,
  ifNoneMatch,
}: {
  sourceUrl: string;
  crop: CropData | null;
  width: number;
  ifNoneMatch: string | null;
}): Promise<NextResponse | null> {
  const path = thumbnailPath(sourceUrl, crop, width);
  if (!path) return null;

  const etag = `"${createHash('sha256').update(path).digest('hex').slice(0, 32)}"`;
  const cacheHeaders = { ETag: etag, 'Cache-Control': DERIVED_IMAGE_CACHE_CONTROL };
  if (ifNoneMatch === etag) {
    return new NextResponse(null, { status: 304, headers: cacheHeaders });
  }

  let thumbnail = await readThumbnail(path);
  if (!thumbnail) {
    thumbnail = await renderThumbnail(sourceUrl, crop, width);
    try {
      await uploadThumbnail(path, thumbnail);
    } catch (e) {
      console.error('Failed to store card thumbnail:', e);
    }
  }

  return new NextResponse(new Uint8Array(thumbnail), {
    headers: {
      ...cacheHeaders,
      'Content-Type': 'image/webp',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
