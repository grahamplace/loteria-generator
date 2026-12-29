import { NextRequest, NextResponse } from 'next/server';
import { getAdminSession } from '@/lib/admin';
import { db, cards } from '@/db';
import { eq } from 'drizzle-orm';
import { getPrivateBlob } from '@/lib/blob';
import { serveStoredThumbnail } from '@/lib/card-thumbnail';
import sharp from 'sharp';
import { cropExtractRegion } from '@/lib/crop-math';
import {
  parseResizeWidth,
  streamToBuffer,
  derivedImageEtag,
  DERIVED_IMAGE_CACHE_CONTROL,
} from '@/lib/image-proxy';

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ cardId: string; type: string }> }
) {
  try {
    if (!(await getAdminSession())) {
      return new NextResponse('Not found', { status: 404 });
    }

    const { cardId, type } = await params;

    if (type !== 'original' && type !== 'illustration') {
      return new NextResponse('Not found', { status: 404 });
    }

    const card = await db.query.cards.findFirst({
      where: eq(cards.id, cardId),
    });

    if (!card) {
      return new NextResponse('Not found', { status: 404 });
    }

    const imageUrl = type === 'original' ? card.originalImageUrl : card.illustrationUrl;

    if (!imageUrl) {
      return new NextResponse('Not found', { status: 404 });
    }

    const isPrivateBlob = imageUrl.includes('.private.blob.vercel-storage.com');

    if (isPrivateBlob) {
      const resizeWidth = parseResizeWidth(request.nextUrl.searchParams.get('w'));
      const cropRect =
        type === 'illustration' && card.preserveOriginal && card.cropData ? card.cropData : null;

      if (resizeWidth) {
        const stored = await serveStoredThumbnail({
          sourceUrl: imageUrl,
          crop: cropRect,
          width: resizeWidth,
          ifNoneMatch: request.headers.get('if-none-match'),
        });
        if (stored) return stored;
      }

      const result = await getPrivateBlob(imageUrl);

      if (result?.statusCode !== 200) {
        return new NextResponse('Not found', { status: 404 });
      }

      if (resizeWidth || cropRect) {
        const etag = derivedImageEtag(result.blob.etag, cropRect, resizeWidth);
        if (request.headers.get('if-none-match') === etag) {
          return new NextResponse(null, {
            status: 304,
            headers: { ETag: etag, 'Cache-Control': DERIVED_IMAGE_CACHE_CONTROL },
          });
        }
        if (!result.stream) {
          return new NextResponse('Not found', { status: 404 });
        }
        const source = await streamToBuffer(result.stream);
        let pipeline = sharp(source).rotate();
        if (cropRect) {
          const meta = await sharp(source).metadata();
          const region = cropExtractRegion(cropRect, meta.width ?? 0, meta.height ?? 0);
          if (region) pipeline = pipeline.extract(region);
        }
        if (resizeWidth) {
          pipeline = pipeline.resize({ width: resizeWidth, withoutEnlargement: true });
        }
        // Always re-encode so the Content-Type below is accurate even on the
        // degenerate-crop fallback (stored originals may be JPEG).
        const out = resizeWidth
          ? await pipeline.webp({ quality: 75 }).toBuffer()
          : await pipeline.png().toBuffer();
        return new NextResponse(new Uint8Array(out), {
          headers: {
            'Content-Type': resizeWidth ? 'image/webp' : 'image/png',
            'X-Content-Type-Options': 'nosniff',
            'Cache-Control': DERIVED_IMAGE_CACHE_CONTROL,
            ETag: etag,
          },
        });
      }

      return new NextResponse(result.stream, {
        headers: {
          'Content-Type': result.blob.contentType,
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': 'private, no-cache',
          ETag: result.blob.etag,
        },
      });
    }

    // Legacy public blob — fetch directly
    const imageResponse = await fetch(imageUrl);

    if (!imageResponse.ok) {
      return new NextResponse('Not found', { status: 404 });
    }

    return new NextResponse(imageResponse.body, {
      headers: {
        'Content-Type': imageResponse.headers.get('content-type') || 'image/png',
        'Cache-Control': 'private, no-cache',
      },
    });
  } catch (error) {
    console.error('Admin image proxy error:', error);
    return new NextResponse('Not found', { status: 404 });
  }
}
