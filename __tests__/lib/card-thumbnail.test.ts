import { describe, it, expect, vi, beforeEach } from 'vitest';
import sharp from 'sharp';

const { fetchSource, readThumbnail, uploadThumbnail } = vi.hoisted(() => ({
  fetchSource: vi.fn(),
  readThumbnail: vi.fn(),
  uploadThumbnail: vi.fn(),
}));
vi.mock('@/lib/blob', () => ({ fetchBlobBuffer: fetchSource, readThumbnail, uploadThumbnail }));

import { serveStoredThumbnail, thumbnailPath } from '@/lib/card-thumbnail';

const FOLDER = 'users/u1/boards/b1/cards/c1';
const STORE = `https://abc.private.blob.vercel-storage.com/${FOLDER}`;
const CROP = { x: 0, y: 0, width: 500, height: 750 };
const request = {
  sourceUrl: `${STORE}/illustration-new.png`,
  crop: null,
  width: 400,
  ifNoneMatch: null,
};

describe('thumbnailPath', () => {
  it('stores beside the source so deleting the card removes it', () => {
    expect(thumbnailPath(`${STORE}/original.png`, null, 400)).toBe(
      `${FOLDER}/thumbs/original-w400.webp`
    );
  });

  it('changes with the drawing, the crop and the width', () => {
    const paths = [
      thumbnailPath(`${STORE}/illustration-a.png`, null, 400),
      thumbnailPath(`${STORE}/illustration-b.png`, null, 400),
      thumbnailPath(`${STORE}/illustration-a.png`, null, 800),
      thumbnailPath(`${STORE}/illustration-a.png`, CROP, 400),
      thumbnailPath(`${STORE}/illustration-a.png`, { ...CROP, x: 5 }, 400),
    ];
    expect(new Set(paths).size).toBe(paths.length);
  });

  it('skips images rewritten in place and widths the app never asks for', () => {
    expect(thumbnailPath(`${STORE}/sheet-crop.png`, null, 400)).toBeNull();
    expect(thumbnailPath(`${STORE}/original.png`, null, 401)).toBeNull();
  });
});

describe('serveStoredThumbnail', () => {
  beforeEach(async () => {
    const source = await sharp({
      create: { width: 1024, height: 1536, channels: 3, background: '#c83c28' },
    })
      .png()
      .toBuffer();
    fetchSource.mockReset().mockResolvedValue(source);
    readThumbnail.mockReset().mockResolvedValue(null);
    uploadThumbnail.mockReset().mockResolvedValue(undefined);
  });

  it('makes and stores the thumbnail on first view', async () => {
    const res = (await serveStoredThumbnail(request))!;
    const body = Buffer.from(await res.arrayBuffer());
    expect(await sharp(body).metadata()).toMatchObject({ format: 'webp', width: 400 });
    expect(uploadThumbnail).toHaveBeenCalledWith(
      `${FOLDER}/thumbs/illustration-new-w400.webp`,
      expect.any(Buffer)
    );
  });

  it('never reads the full-size image once a thumbnail is stored', async () => {
    readThumbnail.mockResolvedValue(Buffer.from('stored'));
    const res = (await serveStoredThumbnail(request))!;
    expect(await res.text()).toBe('stored');
    expect(fetchSource).not.toHaveBeenCalled();
    expect(uploadThumbnail).not.toHaveBeenCalled();
  });

  it('answers a matching If-None-Match without reading storage', async () => {
    const etag = (await serveStoredThumbnail(request))!.headers.get('ETag');
    readThumbnail.mockClear();
    fetchSource.mockClear();
    const res = (await serveStoredThumbnail({ ...request, ifNoneMatch: etag }))!;
    expect(res.status).toBe(304);
    expect(readThumbnail).not.toHaveBeenCalled();
    expect(fetchSource).not.toHaveBeenCalled();
  });

  it('applies the crop', async () => {
    const res = (await serveStoredThumbnail({
      ...request,
      crop: { x: 0, y: 0, width: 800, height: 800 },
    }))!;
    const meta = await sharp(Buffer.from(await res.arrayBuffer())).metadata();
    expect([meta.width, meta.height]).toEqual([400, 400]);
  });

  it('still serves the image when storing it fails', async () => {
    uploadThumbnail.mockRejectedValue(new Error('blob down'));
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect((await serveStoredThumbnail(request))!.status).toBe(200);
    error.mockRestore();
  });

  it('is never cacheable by a shared cache', async () => {
    const res = (await serveStoredThumbnail(request))!;
    expect(res.headers.get('Cache-Control')).toContain('private');
  });
});
