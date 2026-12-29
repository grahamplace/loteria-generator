import type { Card } from '@/db/schema';
import type { PixelRect } from '@/lib/crop-image';
import { scaleRect } from '@/lib/crop-math';
import { downscaleToDataUrl } from '@/lib/downscale-image';
import { fetchWithRetry } from '@/lib/fetch-with-retry';
import { describeUploadFailure, requestBodyLimitError } from '@/lib/upload-limits';

/**
 * Shrinks a photo and posts it to a card-creation endpoint. Shared by the
 * admin's bulk create and add-card forms. Throws with a message worth showing.
 */
export async function uploadAdminCard(
  url: string,
  {
    file,
    label,
    keepPhoto,
    crop,
  }: {
    file: File;
    /** Used as-is; an empty label asks AI for one. */
    label: string;
    /** Print the photo itself instead of an AI drawing of it. */
    keepPhoto: boolean;
    /** In the source file's pixels. */
    crop?: PixelRect;
  }
): Promise<Card> {
  const { dataUrl, scale } = await downscaleToDataUrl(file, 2048);
  const body = JSON.stringify({
    originalImageBase64: dataUrl,
    originalFilename: file.name,
    label,
    skipLabeling: label.length > 0,
    skipIllustration: keepPhoto,
    cropData: crop ? scaleRect(crop, scale) : undefined,
  });
  // Vercel answers an oversized body with a bare 413 before our handler
  // runs. Check first so the failure names the size instead.
  const sizeError = requestBodyLimitError(new Blob([body]).size);
  if (sizeError) throw new Error(sizeError);
  // A long batch is likely to hit a Wi-Fi blip somewhere; retry dropped
  // connections so one blip doesn't lose the card.
  const res = await fetchWithRetry(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body,
  });
  const resBody = await res.json().catch(() => null);
  if (!res.ok) throw new Error(describeUploadFailure(res.status, resBody));
  return resBody?.card;
}
