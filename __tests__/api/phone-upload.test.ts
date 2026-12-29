import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const BOARD_ID = '3f2b8c1e-9a4d-4e6f-8b7a-0c1d2e3f4a5b';
const OTHER_BOARD_ID = '11111111-2222-4333-8444-555555555555';
const OWNER = { id: 'user-1', email: 'user@example.com' };
const IMG = 'data:image/jpeg;base64,AAAA';

const mocks = vi.hoisted(() => ({
  cookie: undefined as string | undefined,
  boardsFindFirst: vi.fn(),
  userFindFirst: vi.fn(),
  isUserBanned: vi.fn(),
  createCardForBoard: vi.fn(),
  deleteCardAndRenumber: vi.fn(),
  getRequestSession: vi.fn(),
}));

vi.mock('next/headers', () => ({
  cookies: async () => ({ get: () => (mocks.cookie ? { value: mocks.cookie } : undefined) }),
}));
vi.mock('@/db', () => ({
  db: {
    query: {
      boards: { findFirst: mocks.boardsFindFirst },
      user: { findFirst: mocks.userFindFirst },
    },
    select: () => ({ from: () => ({ where: async () => [{ value: 2 }] }) }),
  },
  boards: {},
  cards: {},
  user: {},
}));
vi.mock('@/lib/user-ban', () => ({ isUserBanned: mocks.isUserBanned }));
vi.mock('@/lib/boards/create-card', () => ({ createCardForBoard: mocks.createCardForBoard }));
vi.mock('@/lib/boards/delete-card', () => ({
  deleteCardAndRenumber: mocks.deleteCardAndRenumber,
}));
vi.mock('@/lib/api-session', () => ({ getRequestSession: mocks.getRequestSession }));

import { GET, POST } from '@/app/api/phone-upload/route';
import { POST as createLink } from '@/app/api/boards/[boardId]/phone-link/route';
import { GET as openLink } from '@/app/p/[token]/route';
import { createPhoneLinkToken, verifyPhoneLinkToken } from '@/lib/phone-upload/token';

const upload = (body: unknown) =>
  POST(
    new NextRequest('http://localhost/api/phone-upload', {
      method: 'POST',
      body: JSON.stringify(body),
    })
  );

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('BETTER_AUTH_SECRET', 'test-secret');
  mocks.cookie = createPhoneLinkToken(BOARD_ID).token;
  mocks.boardsFindFirst.mockResolvedValue({ id: BOARD_ID, userId: OWNER.id, isUnlocked: false });
  mocks.userFindFirst.mockResolvedValue(OWNER);
  mocks.isUserBanned.mockResolvedValue(false);
  mocks.createCardForBoard.mockResolvedValue({
    ok: true,
    card: { id: 'c1', status: 'processing' },
  });
});

describe('POST /api/boards/[boardId]/phone-link', () => {
  const call = () =>
    createLink(new NextRequest('http://localhost', { method: 'POST' }), {
      params: Promise.resolve({ boardId: BOARD_ID }),
    });

  it('should sign a link to the owner’s board', async () => {
    mocks.getRequestSession.mockResolvedValue({ user: OWNER });
    const { path } = await (await call()).json();
    expect(verifyPhoneLinkToken(path.replace('/p/', ''))?.boardId).toBe(BOARD_ID);
  });

  it('should refuse signed-out callers and boards the caller does not own', async () => {
    mocks.getRequestSession.mockResolvedValue(null);
    expect((await call()).status).toBe(401);
    mocks.getRequestSession.mockResolvedValue({ user: OWNER });
    mocks.boardsFindFirst.mockResolvedValue(undefined);
    expect((await call()).status).toBe(404);
  });
});

describe('GET /p/[token]', () => {
  const open = (token: string, query = '') =>
    openLink(new NextRequest(`http://localhost/p/${token}${query}`), {
      params: Promise.resolve({ token }),
    });

  it('should store the token in an httpOnly cookie and redirect to a URL without it', async () => {
    const response = await open(mocks.cookie!);
    expect(response.headers.get('location')).toBe('http://localhost/add-photos');
    expect(response.headers.get('set-cookie')).toMatch(/^phone_upload=[\w-]{48};.*HttpOnly/i);
  });

  it('should keep the desktop’s language', async () => {
    const response = await open(mocks.cookie!, '?lang=es');
    expect(response.headers.get('location')).toBe('http://localhost/es/add-photos');
  });

  it('should clear an earlier cookie when the token is invalid', async () => {
    const response = await open('forged');
    expect(response.headers.get('set-cookie')).toMatch(/^phone_upload=;/);
  });
});

describe('/api/phone-upload', () => {
  it('should add a photo as the board owner', async () => {
    const response = await upload({ boardId: BOARD_ID, originalImageBase64: IMG });
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ ok: true });
    expect(mocks.createCardForBoard).toHaveBeenCalledWith(
      expect.objectContaining({ owner: OWNER, source: 'phone' })
    );
  });

  it('should drop admin-only options a phone might send', async () => {
    await upload({
      boardId: BOARD_ID,
      originalImageBase64: IMG,
      originalFilename: 'Tia Rosa.jpg',
      skipIllustration: true,
      skipLabeling: true,
    });
    const { input } = mocks.createCardForBoard.mock.calls[0][0];
    expect(Object.keys(input).sort()).toEqual(['label', 'originalFilename', 'originalImageBase64']);
  });

  it.each([
    ['no cookie', () => (mocks.cookie = undefined)],
    ['a forged cookie', () => (mocks.cookie = 'forged')],
    ['an expired link', () => (mocks.cookie = createPhoneLinkToken(BOARD_ID, 0).token)],
    ['a deleted board', () => mocks.boardsFindFirst.mockResolvedValue(undefined)],
    ['a banned owner', () => mocks.isUserBanned.mockResolvedValue(true)],
  ])('should refuse %s', async (_name, arrange) => {
    arrange();
    expect((await GET()).status).toBe(401);
    expect((await upload({ boardId: BOARD_ID, originalImageBase64: IMG })).status).toBe(401);
    expect(mocks.createCardForBoard).not.toHaveBeenCalled();
  });

  it('should refuse a page left open from another board', async () => {
    const response = await upload({ boardId: OTHER_BOARD_ID, originalImageBase64: IMG });
    expect(response.status).toBe(401);
    expect(mocks.createCardForBoard).not.toHaveBeenCalled();
  });

  it('should pass on the limit code', async () => {
    mocks.createCardForBoard.mockResolvedValue({ ok: false, body: { code: 'CARD_LIMIT_REACHED' } });
    const response = await upload({ boardId: BOARD_ID, originalImageBase64: IMG });
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ code: 'CARD_LIMIT_REACHED' });
  });

  it('should free the slot when the photo could not be stored', async () => {
    mocks.createCardForBoard.mockResolvedValue({ ok: true, card: { id: 'c1', status: 'error' } });
    const response = await upload({ boardId: BOARD_ID, originalImageBase64: IMG });
    expect(response.status).toBe(502);
    expect(mocks.deleteCardAndRenumber).toHaveBeenCalledWith(BOARD_ID, 'c1', OWNER.id, {
      isDefault: false,
    });
  });

  it('should reject a body without an image', async () => {
    expect((await upload({ boardId: BOARD_ID, originalImageBase64: 'hello' })).status).toBe(400);
  });
});
