import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { delMock, listMock } = vi.hoisted(() => ({ delMock: vi.fn(), listMock: vi.fn() }));
vi.mock('@vercel/blob', () => ({
  put: vi.fn(),
  get: vi.fn(),
  del: (...args: unknown[]) => delMock(...args),
  list: (...args: unknown[]) => listMock(...args),
}));

const PREFIX = 'users/u1/boards/b1/cards/c1/';

async function loadBlob(env: string) {
  vi.resetModules();
  vi.stubEnv('PRIVATE_READ_WRITE_TOKEN', 'private-token');
  vi.stubEnv('VERCEL_ENV', env);
  return import('@/lib/blob');
}

describe('deleteCardImages', () => {
  beforeEach(() => {
    delMock.mockReset().mockResolvedValue(undefined);
    listMock.mockReset().mockImplementation(async ({ token }: { token?: string }) => ({
      blobs: token ? [{ url: 'private/original.png' }] : [],
      hasMore: false,
    }));
  });
  afterEach(() => vi.unstubAllEnvs());

  it('deletes the customer photo from the private store in production', async () => {
    const { deleteCardImages } = await loadBlob('production');
    await deleteCardImages('u1', 'b1', 'c1');
    expect(listMock).toHaveBeenCalledWith({
      prefix: PREFIX,
      cursor: undefined,
      token: 'private-token',
    });
    expect(delMock).toHaveBeenCalledTimes(1);
    expect(delMock).toHaveBeenCalledWith(['private/original.png'], { token: 'private-token' });
  });

  it('follows every page of results', async () => {
    listMock.mockImplementation(async ({ token, cursor }: { token?: string; cursor?: string }) => {
      if (!token) return { blobs: [], hasMore: false };
      return cursor
        ? { blobs: [{ url: 'b' }], hasMore: false }
        : { blobs: [{ url: 'a' }], hasMore: true, cursor: 'next' };
    });
    const { deleteCardImages } = await loadBlob('production');
    await deleteCardImages('u1', 'b1', 'c1');
    expect(delMock).toHaveBeenCalledWith(['a', 'b'], { token: 'private-token' });
  });

  it('never touches the shared private store from a preview deploy', async () => {
    const { deleteCardImages } = await loadBlob('preview');
    await deleteCardImages('u1', 'b1', 'c1');
    expect(listMock.mock.calls.every(([opts]) => opts.token === undefined)).toBe(true);
    expect(delMock).not.toHaveBeenCalled();
  });
});
