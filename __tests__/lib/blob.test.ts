import { describe, it, expect, vi, beforeEach } from 'vitest';

const { putMock, delMock, listMock } = vi.hoisted(() => ({
  putMock: vi.fn(),
  delMock: vi.fn(),
  listMock: vi.fn(),
}));
vi.mock('@vercel/blob', () => ({
  put: (...args: unknown[]) => putMock(...args),
  del: (...args: unknown[]) => delMock(...args),
  list: (...args: unknown[]) => listMock(...args),
  get: vi.fn(),
}));

import {
  base64ToBuffer,
  getContentTypeFromDataUrl,
  uploadIllustration,
  deleteReplacedIllustrations,
  findCardIllustration,
} from '@/lib/blob';

const STORE = 'https://abc.private.blob.vercel-storage.com/users/u1/boards/b1/cards/c1';

describe('uploadIllustration', () => {
  beforeEach(() => {
    putMock.mockReset();
    putMock.mockResolvedValue({ url: 'https://blob/illustration.png' });
  });

  // Rewriting one fixed path left the blob CDN serving the old drawing for a
  // few seconds, which the image proxies then pinned in the browser for an
  // hour. Each upload must land on a path of its own.
  it('writes every upload to its own path', async () => {
    await uploadIllustration('u1', 'b1', 'c1', Buffer.from('png'));
    await uploadIllustration('u1', 'b1', 'c1', Buffer.from('png'));
    const [first, second] = putMock.mock.calls.map((c) => c[0] as string);
    expect(first).toMatch(/^users\/u1\/boards\/b1\/cards\/c1\/illustration-[\w-]+\.png$/);
    expect(second).not.toBe(first);
  });
});

describe('deleteReplacedIllustrations', () => {
  beforeEach(() => {
    delMock.mockReset();
    delMock.mockResolvedValue(undefined);
  });

  it('deletes the drawings the card no longer points at', async () => {
    await deleteReplacedIllustrations(
      [`${STORE}/illustration.png`, `${STORE}/illustration-old.png`],
      `${STORE}/illustration-new.png`
    );
    expect(delMock).toHaveBeenCalledTimes(1);
    expect(delMock.mock.calls[0][0]).toEqual([
      `${STORE}/illustration.png`,
      `${STORE}/illustration-old.png`,
    ]);
  });

  it('keeps the current drawing, the customer photo and anything unknown', async () => {
    await deleteReplacedIllustrations(
      [
        `${STORE}/illustration-new.png`,
        `${STORE}/original.png`,
        `${STORE}/sheet-crop.png`,
        '/default-cards/la-corona.webp',
        'https://elsewhere.example/illustration.png',
        null,
        undefined,
      ],
      `${STORE}/illustration-new.png`
    );
    expect(delMock).not.toHaveBeenCalled();
  });

  it('does not throw when the delete fails', async () => {
    delMock.mockRejectedValue(new Error('blob down'));
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(
      deleteReplacedIllustrations([`${STORE}/illustration.png`], `${STORE}/illustration-new.png`)
    ).resolves.toBeUndefined();
    error.mockRestore();
  });
});

describe('findCardIllustration', () => {
  it('returns the newest drawing, whichever path scheme wrote it', async () => {
    const dir = 'users/u1/boards/b1/cards/c1';
    listMock.mockResolvedValue({
      blobs: [
        { pathname: `${dir}/illustration.png`, url: 'old', uploadedAt: '2026-01-01T00:00:00Z' },
        { pathname: `${dir}/illustration-b.png`, url: 'new', uploadedAt: '2026-03-01T00:00:00Z' },
        { pathname: `${dir}/illustration-a.png`, url: 'mid', uploadedAt: '2026-02-01T00:00:00Z' },
      ],
    });
    expect(await findCardIllustration('u1', 'b1', 'c1')).toBe('new');
  });

  it('returns null when the card has no drawing', async () => {
    listMock.mockResolvedValue({ blobs: [] });
    expect(await findCardIllustration('u1', 'b1', 'c1')).toBeNull();
  });
});

describe('blob utilities', () => {
  describe('base64ToBuffer', () => {
    it('should convert base64 data URL to buffer', () => {
      const dataUrl = 'data:image/png;base64,iVBORw0KGgo=';
      const buffer = base64ToBuffer(dataUrl);
      expect(buffer).toBeInstanceOf(Buffer);
      expect(buffer.length).toBeGreaterThan(0);
    });

    it('should handle raw base64 string without prefix', () => {
      const base64 = 'iVBORw0KGgo=';
      const buffer = base64ToBuffer(base64);
      expect(buffer).toBeInstanceOf(Buffer);
    });

    it('should handle different image types', () => {
      const jpegDataUrl = 'data:image/jpeg;base64,/9j/4AAQSk=';
      const buffer = base64ToBuffer(jpegDataUrl);
      expect(buffer).toBeInstanceOf(Buffer);
    });
  });

  describe('getContentTypeFromDataUrl', () => {
    it('should extract PNG content type', () => {
      const dataUrl = 'data:image/png;base64,iVBORw0KGgo=';
      const contentType = getContentTypeFromDataUrl(dataUrl);
      expect(contentType).toBe('image/png');
    });

    it('should extract JPEG content type', () => {
      const dataUrl = 'data:image/jpeg;base64,/9j/4AAQSk=';
      const contentType = getContentTypeFromDataUrl(dataUrl);
      expect(contentType).toBe('image/jpeg');
    });

    it('should extract WebP content type', () => {
      const dataUrl = 'data:image/webp;base64,UklGR=';
      const contentType = getContentTypeFromDataUrl(dataUrl);
      expect(contentType).toBe('image/webp');
    });

    it('should return default PNG for invalid data URL', () => {
      const invalidUrl = 'not-a-data-url';
      const contentType = getContentTypeFromDataUrl(invalidUrl);
      expect(contentType).toBe('image/png');
    });
  });
});
