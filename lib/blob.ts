import { randomUUID } from 'node:crypto';
import { put, del, list, get } from '@vercel/blob';

const PRIVATE_BLOB_TOKEN = process.env.PRIVATE_READ_WRITE_TOKEN;

/**
 * Upload an image to Vercel Blob with private access
 * Images are stored with user/board scoping for security
 */
export async function uploadImage(
  file: Buffer | Blob | File,
  path: string,
  contentType: string = 'image/png'
): Promise<string> {
  const blob = await put(path, file, {
    access: 'private',
    contentType,
    addRandomSuffix: false, // Use exact path for predictable URLs
    allowOverwrite: true,
    token: PRIVATE_BLOB_TOKEN,
  });

  return blob.url;
}

/**
 * Get a private blob by URL, streaming its contents server-side.
 *
 * Reads go through the blob CDN, which keeps serving the old bytes for several
 * seconds after a path is overwritten or deleted. Pass `fresh` for a path that
 * is rewritten in place and read straight afterwards.
 */
export async function getPrivateBlob(url: string, { fresh = false } = {}) {
  return get(url, {
    access: 'private',
    token: PRIVATE_BLOB_TOKEN,
    ...(fresh ? { useCache: false } : {}),
  });
}

/**
 * Fetch a private blob's bytes as a Buffer.
 */
export async function fetchBlobBuffer(url: string): Promise<Buffer> {
  const { buffer } = await fetchBlob(url);
  return buffer;
}

/**
 * Fetch a private blob with its content type. Use when downstream consumers
 * (e.g. OpenAI's image endpoints) require an accurate MIME label for the bytes.
 */
export async function fetchBlob(url: string): Promise<{ buffer: Buffer; contentType: string }> {
  const result = await getPrivateBlob(url);
  if (!result || result.statusCode !== 200 || !result.stream) {
    throw new Error(`Failed to fetch blob at ${url}`);
  }
  const reader = result.stream.getReader();
  const chunks: Uint8Array[] = [];
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) chunks.push(value);
  }
  return {
    buffer: Buffer.concat(chunks),
    contentType: result.blob?.contentType || 'image/png',
  };
}

/** Read a stored card thumbnail, or null if it has not been made yet. */
export async function readThumbnail(path: string): Promise<Buffer | null> {
  try {
    const result = await get(path, { access: 'private', token: PRIVATE_BLOB_TOKEN });
    if (result?.statusCode !== 200) return null;
    return Buffer.from(await new Response(result.stream).arrayBuffer());
  } catch (e) {
    console.error('Failed to read card thumbnail:', e);
    return null;
  }
}

export async function uploadThumbnail(path: string, file: Buffer): Promise<void> {
  await uploadImage(file, path, 'image/webp');
}

/**
 * Upload original user photo
 */
export async function uploadOriginalImage(
  userId: string,
  boardId: string,
  cardId: string,
  file: Buffer | Blob | File,
  contentType: string = 'image/png'
): Promise<string> {
  const path = `users/${userId}/boards/${boardId}/cards/${cardId}/original.png`;
  return uploadImage(file, path, contentType);
}

/**
 * Upload crop #1 of a split sheet next to the card. It gets its own path, not
 * original.png: blob reads go through a CDN cache, so overwriting original.png
 * in place made later reads (label, illustration) see the stale full sheet.
 * original.png keeps the full sheet for admin debugging and split retries.
 */
export async function uploadSheetCropImage(
  userId: string,
  boardId: string,
  cardId: string,
  file: Buffer
): Promise<string> {
  const path = `users/${userId}/boards/${boardId}/cards/${cardId}/sheet-crop.png`;
  return uploadImage(file, path, 'image/png');
}

/**
 * Upload a card's illustration (AI-generated or admin-supplied).
 *
 * Every upload gets its own path. Writing a fixed illustration.png in place
 * left the blob CDN serving the previous drawing for several seconds; the
 * image proxies read it in that window and told the browser to keep it for an
 * hour, so a regenerated card kept its old drawing until a hard reload. A new
 * path also changes the URL stored on the card, so nothing can mistake the new
 * drawing for the old one. Remove the drawing it replaces with
 * deleteReplacedIllustrations once the card points at the new URL.
 */
export async function uploadIllustration(
  userId: string,
  boardId: string,
  cardId: string,
  file: Buffer | Blob | File
): Promise<string> {
  const path = `users/${userId}/boards/${boardId}/cards/${cardId}/illustration-${randomUUID()}.png`;
  return uploadImage(file, path, 'image/png');
}

/** `illustration.png` (before per-upload paths) or `illustration-<id>.png`. */
const ILLUSTRATION_PATH = /\/illustration(-[\w-]+)?\.png$/;

function isIllustrationBlobUrl(url: string): boolean {
  try {
    const { hostname, pathname } = new URL(url);
    return (
      hostname.endsWith('.private.blob.vercel-storage.com') && ILLUSTRATION_PATH.test(pathname)
    );
  } catch {
    return false;
  }
}

/**
 * Delete the illustration blobs a card stopped pointing at. Pass the card's
 * illustrationUrl and savedIllustrationUrl from before the update, and the URL
 * it uses now. Anything that is not an illustration blob is left alone: in
 * "original photo" mode illustrationUrl is the customer's upload.
 * Never throws; a leftover blob goes when the card is deleted.
 */
export async function deleteReplacedIllustrations(
  previousUrls: Array<string | null | undefined>,
  currentUrl: string
): Promise<void> {
  const stale = [
    ...new Set(
      previousUrls.filter(
        (url): url is string => !!url && url !== currentUrl && isIllustrationBlobUrl(url)
      )
    ),
  ];
  if (stale.length === 0) return;
  try {
    await del(stale, { token: PRIVATE_BLOB_TOKEN });
  } catch (e) {
    console.error('Failed to delete replaced illustration blobs:', e);
  }
}

/** Recover drawings made before cards retained a separate illustration URL. */
export async function findCardIllustration(userId: string, boardId: string, cardId: string) {
  const prefix = `users/${userId}/boards/${boardId}/cards/${cardId}/illustration`;
  const result = await list({ prefix, limit: 100, token: PRIVATE_BLOB_TOKEN });
  const newest = result.blobs
    .filter((blob) => ILLUSTRATION_PATH.test(`/${blob.pathname}`))
    .sort((a, b) => new Date(b.uploadedAt).getTime() - new Date(a.uploadedAt).getTime())[0];
  return newest?.url ?? null;
}

/**
 * Delete every blob under a prefix, in both stores: the private one that holds
 * customer images, and the older public one some images still live in.
 *
 * Only production deletes from the private store. Preview and local deploys
 * share it, and a preview database is a copy of production with the same ids,
 * so a delete there would remove a real customer's images.
 */
async function deleteBlobsUnder(prefix: string): Promise<void> {
  const tokens: Array<string | undefined> = [undefined]; // undefined = BLOB_READ_WRITE_TOKEN
  if (PRIVATE_BLOB_TOKEN && process.env.VERCEL_ENV === 'production') {
    // First, so a problem with the older store cannot leave these behind.
    tokens.unshift(PRIVATE_BLOB_TOKEN);
  }

  for (const token of tokens) {
    let cursor: string | undefined;
    const urls: string[] = [];
    do {
      const result = await list({ prefix, cursor, token });
      urls.push(...result.blobs.map((blob) => blob.url));
      cursor = result.hasMore ? result.cursor : undefined;
    } while (cursor);
    if (urls.length > 0) await del(urls, { token });
  }
}

/**
 * Delete all images for a card
 */
export async function deleteCardImages(
  userId: string,
  boardId: string,
  cardId: string
): Promise<void> {
  await deleteBlobsUnder(`users/${userId}/boards/${boardId}/cards/${cardId}/`);
}

/**
 * Delete all images for a board
 */
export async function deleteBoardImages(userId: string, boardId: string): Promise<void> {
  await deleteBlobsUnder(`users/${userId}/boards/${boardId}/`);
}

/**
 * Upload a board preview composite image
 */
export async function uploadBoardPreview(
  userId: string,
  boardId: string,
  file: Buffer
): Promise<string> {
  const path = `users/${userId}/boards/${boardId}/preview.png`;
  return uploadImage(file, path, 'image/png');
}

/**
 * Delete the cached board preview image
 */
export async function deleteBoardPreview(userId: string, boardId: string): Promise<void> {
  await deleteBlobsUnder(`users/${userId}/boards/${boardId}/preview.png`);
}

/**
 * Convert base64 data URL to Buffer
 */
export function base64ToBuffer(base64DataUrl: string): Buffer {
  // Remove data URL prefix if present
  const base64Data = base64DataUrl.replace(/^data:image\/\w+;base64,/, '');
  return Buffer.from(base64Data, 'base64');
}

/**
 * Get content type from base64 data URL
 */
export function getContentTypeFromDataUrl(dataUrl: string): string {
  const match = dataUrl.match(/^data:(image\/\w+);base64,/);
  return match ? match[1] : 'image/png';
}
