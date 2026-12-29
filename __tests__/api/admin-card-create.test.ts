import { describe, it, expect, beforeEach, vi } from 'vitest';

const { getAdminSession, limit, insertCards, send, capture } = vi.hoisted(() => ({
  getAdminSession: vi.fn(),
  limit: vi.fn(),
  insertCards: vi.fn(),
  send: vi.fn(),
  capture: vi.fn(),
}));

vi.mock('@/lib/admin', async () => ({
  getAdminSession,
  isAdminEmail: (email: string) => email === 'admin@example.com',
}));
vi.mock('@/db', () => ({
  db: {
    select: () => ({ from: () => ({ innerJoin: () => ({ where: () => ({ limit }) }) }) }),
    query: { cards: { findMany: vi.fn(async () => []) } },
    update: () => ({ set: () => ({ where: () => Promise.resolve() }) }),
  },
  boards: {},
  cards: {},
  user: {},
  IMAGE_GENERATION_LIMIT_PAID: 100,
  getGenerationLimit: () => 4,
}));
vi.mock('@/lib/boards/add-cards', () => ({ insertCardsWithinLimit: insertCards }));
vi.mock('@/lib/inngest/client', () => ({ inngest: { send } }));
vi.mock('@/lib/blob', () => ({
  uploadOriginalImage: vi.fn(async () => 'https://blob/original.png'),
  base64ToBuffer: vi.fn(() => Buffer.from('x')),
  getContentTypeFromDataUrl: vi.fn(() => 'image/png'),
}));
vi.mock('@/lib/invalidate-board-preview', () => ({ invalidateBoardPreview: vi.fn() }));
vi.mock('@/lib/posthog-server', () => ({
  getPostHogClient: () => ({ capture, shutdown: vi.fn() }),
}));

import { POST } from '@/app/api/admin/boards/[id]/cards/route';

const IMG = 'data:image/png;base64,AAAA';
const customerBoard = {
  id: 'board-1',
  isUnlocked: false,
  photoMode: 'illustrated',
  imageGenerationsUsed: 999,
};

function post(body: unknown) {
  return POST(
    new Request('http://localhost', {
      method: 'POST',
      body: JSON.stringify(body),
    }) as unknown as import('next/server').NextRequest,
    { params: Promise.resolve({ id: 'board-1' }) }
  );
}

function mockBoard(board: object) {
  limit.mockResolvedValue([{ board, owner: { id: 'customer-1', email: 'c@example.com' } }]);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('NEXT_PUBLIC_SKIP_AI_PROCESSING', 'false');
  getAdminSession.mockResolvedValue({ user: { email: 'admin@example.com' } });
  mockBoard(customerBoard);
  insertCards.mockImplementation(async (_b: string, _u: string, inputs: object[]) =>
    inputs.map((c) => ({ id: 'new-card', number: 5, ...c }))
  );
});

describe('POST /api/admin/boards/[id]/cards', () => {
  it('404s for anyone but the admin', async () => {
    getAdminSession.mockResolvedValue(null);
    expect((await post({ originalImageBase64: IMG })).status).toBe(404);
    expect(insertCards).not.toHaveBeenCalled();
  });

  it('404s for a missing or deleted board', async () => {
    limit.mockResolvedValue([]);
    expect((await post({ originalImageBase64: IMG })).status).toBe(404);
  });

  it('requires a photo', async () => {
    expect((await post({ label: 'X' })).status).toBe(400);
  });

  it('honors photo, label and crop on a customer’s board, filed under the customer', async () => {
    const crop = { x: 1, y: 2, width: 3, height: 4 };
    const res = await post({
      originalImageBase64: IMG,
      label: 'El Perro',
      skipLabeling: true,
      skipIllustration: true,
      cropData: crop,
    });
    expect(res.status).toBe(201);
    expect((await res.json()).card.status).toBe('completed');
    expect(insertCards).toHaveBeenCalledWith('board-1', 'customer-1', [
      expect.objectContaining({ label: 'El Perro', preserveOriginal: true, cropData: crop }),
    ]);
    expect(send).not.toHaveBeenCalled();
    expect(capture).not.toHaveBeenCalled();
  });

  it('illustrates past the customer’s limit, even on a photo-only board', async () => {
    mockBoard({ ...customerBoard, photoMode: 'original' });
    const res = await post({ originalImageBase64: IMG, skipIllustration: false });
    expect(res.status).toBe(201);
    expect(send.mock.calls[0][0].data).toMatchObject({
      userId: 'customer-1',
      skipIllustration: false,
      skipLabeling: false,
    });
  });
});
