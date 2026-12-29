import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('@/lib/auth', () => ({ auth: { api: { getSession: vi.fn() } } }));
vi.mock('next/headers', () => ({ headers: vi.fn().mockResolvedValue(new Headers()) }));

const { boardsFindFirst, cardsFindMany, insertValuesSpy, sendMock } = vi.hoisted(() => ({
  boardsFindFirst: vi.fn(),
  cardsFindMany: vi.fn(),
  insertValuesSpy: vi.fn(),
  sendMock: vi.fn(),
}));

vi.mock('@/db', () => ({
  db: {
    query: {
      boards: { findFirst: (...a: unknown[]) => boardsFindFirst(...a) },
      cards: { findMany: (...a: unknown[]) => cardsFindMany(...a) },
    },
    insert: () => ({
      values: (v: Record<string, unknown>) => {
        insertValuesSpy(v);
        return {
          returning: () => Promise.resolve([{ id: 'new-card', label: v.label, status: v.status }]),
        };
      },
    }),
    update: () => ({ set: () => ({ where: () => Promise.resolve(undefined) }) }),
  },
  boards: {},
  cards: { number: 'cards.number', boardId: 'cards.boardId', id: 'cards.id' },
  IMAGE_GENERATION_LIMIT_FREE: 4,
  IMAGE_GENERATION_LIMIT_PAID: 100,
  getGenerationLimit: (b: { isUnlocked: boolean; generationLimitOverride: number | null }) =>
    b.generationLimitOverride ?? (b.isUnlocked ? 100 : 4),
}));

vi.mock('@/lib/boards/add-cards', () => ({
  insertCardsWithinLimit: async (
    _board: string,
    _user: string,
    inputs: Record<string, unknown>[]
  ) =>
    inputs.map((v) => {
      insertValuesSpy(v);
      return { id: 'new-card', ...v };
    }),
}));

vi.mock('@/lib/inngest/client', () => ({ inngest: { send: (...a: unknown[]) => sendMock(...a) } }));
vi.mock('@/lib/blob', () => ({
  uploadOriginalImage: vi.fn(async () => 'https://blob/original.png'),
  uploadIllustration: vi.fn(),
  deleteReplacedIllustrations: vi.fn(),
  deleteCardImages: vi.fn(),
  base64ToBuffer: vi.fn(() => Buffer.from('x')),
  getContentTypeFromDataUrl: vi.fn(() => 'image/png'),
}));
vi.mock('@/lib/invalidate-board-preview', () => ({ invalidateBoardPreview: vi.fn() }));
vi.mock('@/lib/posthog-server', () => ({ getPostHogClient: () => null }));

import { auth } from '@/lib/auth';
import { POST } from '@/app/api/boards/[boardId]/cards/route';

const ADMIN = { user: { email: 'graham@stonecutterlabs.com', id: 'admin-1' } };
const USER = { user: { email: 'user@example.com', id: 'user-1' } };
const IMG = 'data:image/png;base64,AAAA';
const params = Promise.resolve({ boardId: 'board-1' });

function makeReq(body: unknown) {
  return new Request('http://localhost/api/boards/board-1/cards', {
    method: 'POST',
    body: JSON.stringify(body),
  }) as unknown as import('next/server').NextRequest;
}

beforeEach(() => {
  vi.clearAllMocks();
  cardsFindMany.mockResolvedValue([]);
  // Ensure the production inngest path is taken (not the E2E skip-AI shortcut)
  vi.stubEnv('NEXT_PUBLIC_SKIP_AI_PROCESSING', 'false');
});

describe('POST /api/boards/[boardId]/cards admin skipLabeling', () => {
  it('admin: stores filename label and sends event with skipLabeling true', async () => {
    vi.mocked(auth.api.getSession).mockResolvedValue(ADMIN as never);
    boardsFindFirst.mockResolvedValue({
      id: 'board-1',
      userId: 'admin-1',
      isUnlocked: true,
      imageGenerationsUsed: 0,
    });

    const res = await POST(
      makeReq({ originalImageBase64: IMG, label: 'El Perro', skipLabeling: true }),
      { params }
    );
    expect(res.status).toBe(201);
    expect(insertValuesSpy.mock.calls[0][0]).toMatchObject({
      label: 'El Perro',
      status: 'processing',
    });
    expect(sendMock).toHaveBeenCalledOnce();
    expect(sendMock.mock.calls[0][0]).toMatchObject({
      name: 'card/generate.requested',
      data: { skipLabeling: true, cardId: 'new-card', boardId: 'board-1' },
    });
  });

  it.each([
    ['keeps their own label', 'El Perro', true],
    ['falls back to an AI label when theirs is blank', '  ', false],
  ])('non-admin: %s', async (_name, label, skipLabeling) => {
    vi.mocked(auth.api.getSession).mockResolvedValue(USER as never);
    boardsFindFirst.mockResolvedValue({
      id: 'board-1',
      userId: 'user-1',
      isUnlocked: false,
      imageGenerationsUsed: 0,
    });

    const res = await POST(makeReq({ originalImageBase64: IMG, label, skipLabeling: true }), {
      params,
    });
    expect(res.status).toBe(201);
    expect(sendMock.mock.calls[0][0].data.skipLabeling).toBe(skipLabeling);
  });

  it.each([
    ['joins accents macOS stores apart', 'Ti\u0301a Rosa.jpg', 'T\u00eda Rosa.jpg'],
    ['shortens an overlong name instead of refusing the photo', 'a'.repeat(300), 'a'.repeat(255)],
    ['stores nothing for a blank name', '  ', null],
    ['accepts an upload without a name', undefined, null],
  ])('original file name: %s', async (_name, originalFilename, stored) => {
    vi.mocked(auth.api.getSession).mockResolvedValue(USER as never);
    boardsFindFirst.mockResolvedValue({
      id: 'board-1',
      userId: 'user-1',
      isUnlocked: false,
      imageGenerationsUsed: 0,
    });

    const res = await POST(makeReq({ originalImageBase64: IMG, label: '', originalFilename }), {
      params,
    });
    expect(res.status).toBe(201);
    expect(insertValuesSpy.mock.calls[0][0]).toMatchObject({
      label: '',
      originalFilename: stored,
    });
  });

  it('paid board: new photos still stop at 100, before the redo allowance', async () => {
    vi.mocked(auth.api.getSession).mockResolvedValue(USER as never);
    boardsFindFirst.mockResolvedValue({
      id: 'board-1',
      userId: 'user-1',
      isUnlocked: true,
      imageGenerationsUsed: 100,
    });

    const res = await POST(makeReq({ originalImageBase64: IMG }), { params });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: 'GENERATION_LIMIT_REACHED', limit: 100 });
    expect(sendMock).not.toHaveBeenCalled();
  });

  it('admin respects the maximum card limit', async () => {
    vi.mocked(auth.api.getSession).mockResolvedValue(ADMIN as never);
    boardsFindFirst.mockResolvedValue({
      id: 'board-1',
      userId: 'admin-1',
      isUnlocked: true,
      imageGenerationsUsed: 0,
    });
    cardsFindMany.mockResolvedValue(new Array(60).fill({}));

    const res = await POST(makeReq({ originalImageBase64: IMG, label: 'X', skipLabeling: true }), {
      params,
    });
    expect(res.status).toBe(403);
  });

  it('non-admin still hits the card limit', async () => {
    vi.mocked(auth.api.getSession).mockResolvedValue(USER as never);
    boardsFindFirst.mockResolvedValue({
      id: 'board-1',
      userId: 'user-1',
      isUnlocked: false,
      imageGenerationsUsed: 0,
    });
    cardsFindMany.mockResolvedValue(new Array(4).fill({}));

    const res = await POST(makeReq({ originalImageBase64: IMG, label: 'X' }), { params });
    expect(res.status).toBe(403);
    expect(sendMock).not.toHaveBeenCalled();
  });
});

describe('POST /api/boards/[boardId]/cards admin skipIllustration', () => {
  it('admin: sends event with skipIllustration true', async () => {
    vi.mocked(auth.api.getSession).mockResolvedValue(ADMIN as never);
    boardsFindFirst.mockResolvedValue({
      id: 'board-1',
      userId: 'admin-1',
      isUnlocked: true,
      imageGenerationsUsed: 0,
    });

    const res = await POST(
      makeReq({ originalImageBase64: IMG, label: 'El Perro', skipIllustration: true }),
      { params }
    );
    expect(res.status).toBe(201);
    expect(sendMock.mock.calls[0][0].data.skipIllustration).toBe(true);
  });

  it('non-admin: skipIllustration is ignored in the emitted event', async () => {
    vi.mocked(auth.api.getSession).mockResolvedValue(USER as never);
    boardsFindFirst.mockResolvedValue({
      id: 'board-1',
      userId: 'user-1',
      isUnlocked: false,
      imageGenerationsUsed: 0,
    });

    const res = await POST(
      makeReq({ originalImageBase64: IMG, label: 'El Perro', skipIllustration: true }),
      { params }
    );
    expect(res.status).toBe(201);
    expect(sendMock.mock.calls[0][0].data.skipIllustration).toBeFalsy();
  });
});

describe('POST /api/boards/[boardId]/cards persists preserveOriginal + cropData', () => {
  it('admin: inserts preserveOriginal from skipIllustration and cropData, and sends cropData', async () => {
    vi.mocked(auth.api.getSession).mockResolvedValue(ADMIN as never);
    boardsFindFirst.mockResolvedValue({
      id: 'board-1',
      userId: 'admin-1',
      isUnlocked: true,
      imageGenerationsUsed: 0,
    });
    const crop = { x: 1, y: 2, width: 3, height: 4 };
    const res = await POST(
      makeReq({ originalImageBase64: IMG, label: 'X', skipIllustration: true, cropData: crop }),
      { params }
    );
    expect(res.status).toBe(201);
    expect(insertValuesSpy.mock.calls[0][0]).toMatchObject({
      preserveOriginal: true,
      cropData: crop,
    });
    expect(sendMock.mock.calls[0][0].data.cropData).toEqual(crop);
  });

  it('non-admin: preserveOriginal false and cropData not persisted', async () => {
    vi.mocked(auth.api.getSession).mockResolvedValue(USER as never);
    boardsFindFirst.mockResolvedValue({
      id: 'board-1',
      userId: 'user-1',
      isUnlocked: false,
      imageGenerationsUsed: 0,
    });
    const res = await POST(
      makeReq({
        originalImageBase64: IMG,
        label: 'X',
        skipIllustration: true,
        cropData: { x: 1, y: 2, width: 3, height: 4 },
      }),
      { params }
    );
    expect(res.status).toBe(201);
    expect(insertValuesSpy.mock.calls[0][0]).toMatchObject({ preserveOriginal: false });
    expect(insertValuesSpy.mock.calls[0][0].cropData ?? null).toBeNull();
  });
});

describe('POST /api/boards/[boardId]/cards finalizes no-AI preserve cards synchronously', () => {
  it('admin: skipIllustration + skipLabeling completes the card without Inngest', async () => {
    vi.mocked(auth.api.getSession).mockResolvedValue(ADMIN as never);
    boardsFindFirst.mockResolvedValue({
      id: 'board-1',
      userId: 'admin-1',
      isUnlocked: true,
      imageGenerationsUsed: 0,
    });
    const res = await POST(
      makeReq({
        originalImageBase64: IMG,
        label: 'El Perro',
        skipIllustration: true,
        skipLabeling: true,
      }),
      { params }
    );
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.card.status).toBe('completed');
    expect(body.card.illustrationUrl).toBe('https://blob/original.png');
    expect(sendMock).not.toHaveBeenCalled();
  });

  it('admin: skipIllustration with AI labeling still uses Inngest', async () => {
    vi.mocked(auth.api.getSession).mockResolvedValue(ADMIN as never);
    boardsFindFirst.mockResolvedValue({
      id: 'board-1',
      userId: 'admin-1',
      isUnlocked: true,
      imageGenerationsUsed: 0,
    });
    const res = await POST(
      makeReq({ originalImageBase64: IMG, label: '', skipIllustration: true, skipLabeling: false }),
      { params }
    );
    expect(res.status).toBe(201);
    expect(sendMock).toHaveBeenCalledOnce();
  });
});

describe('original photo mode', () => {
  it('completes an original photo without any AI event for a consumer', async () => {
    vi.mocked(auth.api.getSession).mockResolvedValue(USER as never);
    boardsFindFirst.mockResolvedValue({
      id: 'board-1',
      userId: 'user-1',
      isUnlocked: false,
      photoMode: 'original',
      imageGenerationsUsed: 999,
    });
    const res = await POST(makeReq({ originalImageBase64: IMG, label: 'Mi Familia' }), { params });
    expect(res.status).toBe(201);
    expect(insertValuesSpy).toHaveBeenCalledWith(
      expect.objectContaining({ label: 'Mi Familia', preserveOriginal: true })
    );
    expect(sendMock).not.toHaveBeenCalled();
    expect((await res.json()).card.status).toBe('completed');
  });
  it('enforces the generation limit for illustrated uploads', async () => {
    vi.mocked(auth.api.getSession).mockResolvedValue(USER as never);
    boardsFindFirst.mockResolvedValue({
      id: 'board-1',
      userId: 'user-1',
      isUnlocked: false,
      photoMode: 'illustrated',
      imageGenerationsUsed: 999,
      generationLimitOverride: null,
    });
    const res = await POST(makeReq({ originalImageBase64: IMG }), { params });
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe('GENERATION_LIMIT_REACHED');
    expect(sendMock).not.toHaveBeenCalled();
  });
});
