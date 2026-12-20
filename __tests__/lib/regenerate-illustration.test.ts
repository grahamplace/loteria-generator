import { describe, it, expect, beforeEach, vi } from 'vitest';
import { NonRetriableError } from 'inngest';
import { CONTENT_BLOCKED_PREFIX } from '@/lib/generation-error';

const { captured, updateSetSpy, cardsFindFirst, chatCreate, imagesEdit } = vi.hoisted(() => ({
  captured: {} as { handler?: (arg: unknown) => Promise<unknown> },
  updateSetSpy: vi.fn(),
  cardsFindFirst: vi.fn(),
  chatCreate: vi.fn(),
  imagesEdit: vi.fn(),
}));

const { isOpenAIBlocked } = vi.hoisted(() => ({ isOpenAIBlocked: vi.fn() }));
vi.mock('@/lib/openai-blocked', () => ({ isOpenAIBlocked, markOpenAIBlocked: vi.fn() }));
const { isUserBanned } = vi.hoisted(() => ({ isUserBanned: vi.fn(async () => false) }));
vi.mock('@/lib/user-ban', () => ({ isUserBanned }));

const { extractCrop } = vi.hoisted(() => ({ extractCrop: vi.fn(async (b: Buffer) => b) }));
vi.mock('@/lib/crop-region', () => ({ extractCrop }));

const { resolveImageCategory } = vi.hoisted(() => ({
  resolveImageCategory: vi.fn(async (stored: string | null | undefined) => ({
    category: stored ?? null,
    classified: false,
  })),
}));
vi.mock('@/lib/image-category-ai', () => ({ resolveImageCategory }));

vi.mock('@/lib/inngest/client', () => ({
  inngest: {
    createFunction: (_config: unknown, handler: (arg: unknown) => Promise<unknown>) => {
      captured.handler = handler;
      return {};
    },
  },
}));

vi.mock('openai', () => ({
  default: vi.fn(() => ({
    chat: { completions: { create: chatCreate } },
    images: { edit: imagesEdit },
  })),
  toFile: vi.fn(async () => 'file'),
}));

vi.mock('@/db', () => ({
  db: {
    query: { cards: { findFirst: cardsFindFirst } },
    update: () => ({
      set: (v: unknown) => {
        updateSetSpy(v);
        return { where: () => Promise.resolve(undefined) };
      },
    }),
  },
  boards: { id: 'boards.id', imageGenerationsUsed: 'boards.imageGenerationsUsed' },
  cards: { id: 'cards.id', label: 'cards.label' },
}));

const { deleteReplacedIllustrations } = vi.hoisted(() => ({
  deleteReplacedIllustrations: vi.fn(),
}));
vi.mock('@/lib/blob', () => ({
  fetchBlob: vi.fn(async () => ({ buffer: Buffer.from('orig'), contentType: 'image/png' })),
  uploadIllustration: vi.fn(async () => 'https://blob/illustration.png'),
  deleteReplacedIllustrations,
}));
vi.mock('@/lib/image-normalize', () => ({
  normalizeImageForOpenAI: vi.fn(async () => Buffer.from('normalized')),
}));
vi.mock('@/lib/invalidate-board-preview', () => ({ invalidateBoardPreview: vi.fn() }));
vi.mock('@/lib/ai-tracing', () => ({
  withAITrace: (_name: string, _meta: unknown, fn: () => unknown) => fn(),
}));

// Imports generate-card-artwork too; regenerate's createFunction runs last,
// so captured.handler is the regenerate handler.
import '@/lib/inngest/functions/regenerate-illustration';
import { SHEET_CARD_OVERLAY } from '@/lib/sheet-split';

const CARD = '00000000-0000-0000-0000-000000000001';
const BOARD = '00000000-0000-0000-0000-000000000002';
const CROP = { x: 1, y: 2, width: 3, height: 4 };

function makeStep() {
  return {
    run: vi.fn(async (_name: string, fn: () => unknown) => fn()),
    realtime: { publish: vi.fn(async () => {}) },
  };
}

function persistCall() {
  return updateSetSpy.mock.calls
    .map((c) => c[0] as Record<string, unknown>)
    .find((v) => v.status === 'completed');
}

function runRegenerate() {
  return captured.handler!({
    event: {
      data: { cardId: CARD, boardId: BOARD, userId: 'u1', originalImageUrl: 'https://blob/o.png' },
    },
    step: makeStep(),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  imagesEdit.mockResolvedValue({ data: [{ b64_json: Buffer.from('img').toString('base64') }] });
  isOpenAIBlocked.mockResolvedValue(false);
});

describe('regenerate-illustration', () => {
  it('crops the original before AI when the card has cropData', async () => {
    cardsFindFirst.mockResolvedValue({ cropData: CROP, preserveOriginal: true });
    await runRegenerate();
    expect(extractCrop).toHaveBeenCalledWith(expect.any(Buffer), CROP);
    expect(imagesEdit).toHaveBeenCalled();
  });

  it('tags the image call with the user so OpenAI scopes enforcement to them', async () => {
    cardsFindFirst.mockResolvedValue({ cropData: null, preserveOriginal: false });
    await runRegenerate();
    expect(imagesEdit.mock.calls[0][0]).toMatchObject({ safety_identifier: 'u1' });
  });

  it('makes no AI call for a banned user', async () => {
    isUserBanned.mockResolvedValueOnce(true);
    await expect(runRegenerate()).rejects.toBeInstanceOf(NonRetriableError);
    expect(imagesEdit).not.toHaveBeenCalled();
  });

  it('makes no AI call for an OpenAI-blocked user', async () => {
    isOpenAIBlocked.mockResolvedValue(true);
    await expect(runRegenerate()).rejects.toBeInstanceOf(NonRetriableError);
    expect(imagesEdit).not.toHaveBeenCalled();
  });

  it('does not crop when the card has no cropData', async () => {
    cardsFindFirst.mockResolvedValue({ cropData: null, preserveOriginal: false });
    await runRegenerate();
    expect(extractCrop).not.toHaveBeenCalled();
  });

  it('clears preserveOriginal so the proxies stop cropping the AI drawing', async () => {
    cardsFindFirst.mockResolvedValue({ cropData: CROP, preserveOriginal: true });
    await runRegenerate();
    const persisted = persistCall();
    expect(persisted!.illustrationUrl).toBe('https://blob/illustration.png');
    expect(persisted!.preserveOriginal).toBe(false);
    // Kept so "Use original photo" can restore the same crop later.
    expect(persisted).not.toHaveProperty('cropData');
  });

  it('removes the drawing it replaced once the card points at the new one', async () => {
    cardsFindFirst.mockResolvedValue({
      cropData: null,
      illustrationUrl: 'https://blob/original.png',
      savedIllustrationUrl: 'https://blob/illustration-old.png',
    });
    await runRegenerate();
    expect(deleteReplacedIllustrations).toHaveBeenCalledWith(
      ['https://blob/original.png', 'https://blob/illustration-old.png'],
      'https://blob/illustration.png'
    );
  });

  it('fromSheet card gets overlay', async () => {
    cardsFindFirst.mockResolvedValue({ cropData: null, preserveOriginal: false, fromSheet: true });
    await runRegenerate();
    const prompt = (imagesEdit.mock.calls[0][0] as { prompt: string }).prompt;
    expect(prompt).toContain(SHEET_CARD_OVERLAY);
  });

  it('normal card has no sheet overlay', async () => {
    cardsFindFirst.mockResolvedValue({ cropData: null, preserveOriginal: false, fromSheet: false });
    await runRegenerate();
    const prompt = (imagesEdit.mock.calls[0][0] as { prompt: string }).prompt;
    expect(prompt).not.toContain(SHEET_CARD_OVERLAY);
  });

  it("uses the card's stored image category for the prompt", async () => {
    cardsFindFirst.mockResolvedValue({ cropData: null, fromSheet: false, imageCategory: 'scene' });
    await runRegenerate();
    expect(resolveImageCategory.mock.calls[0][0]).toBe('scene');
    const prompt = (imagesEdit.mock.calls[0][0] as { prompt: string }).prompt;
    expect(prompt).toContain('This card keeps its setting.');
    expect(updateSetSpy).not.toHaveBeenCalledWith({ imageCategory: 'scene' });
  });

  it('saves a freshly classified category on the card', async () => {
    cardsFindFirst.mockResolvedValue({ cropData: null, fromSheet: false, imageCategory: null });
    resolveImageCategory.mockResolvedValueOnce({ category: 'object', classified: true });
    await runRegenerate();
    expect(updateSetSpy).toHaveBeenCalledWith({ imageCategory: 'object' });
    const prompt = (imagesEdit.mock.calls[0][0] as { prompt: string }).prompt;
    expect(prompt).toContain('This card is an object card.');
  });
});

describe('regenerate-illustration edit mode', () => {
  const runEdit = (data: Record<string, unknown>) =>
    captured.handler!({
      event: {
        data: {
          cardId: CARD,
          boardId: BOARD,
          userId: 'u1',
          originalImageUrl: 'https://blob/o.png',
          ...data,
        },
      },
      step: makeStep(),
    });

  it('sends the current drawing plus the photo with an edit prompt', async () => {
    cardsFindFirst.mockResolvedValue({ cropData: null, fromSheet: false, imageCategory: null });
    await runEdit({
      editIllustrationUrl: 'https://blob/illustration-old.png',
      promptOverlay: 'Make the background yellow',
    });
    const call = imagesEdit.mock.calls[0][0] as { image: unknown; prompt: string };
    expect(call.image).toHaveLength(2);
    expect(call.prompt).toContain('## Requested change');
    expect(call.prompt).toContain('Make the background yellow');
    expect(call.prompt).not.toContain('Negative prompt');
    expect(resolveImageCategory).not.toHaveBeenCalled();
  });

  it('redraws from the photo when there are no instructions to apply', async () => {
    cardsFindFirst.mockResolvedValue({ cropData: null, fromSheet: false, imageCategory: null });
    await runEdit({ editIllustrationUrl: 'https://blob/illustration-old.png' });
    const call = imagesEdit.mock.calls[0][0] as { image: unknown; prompt: string };
    expect(call.image).toBe('file');
    expect(call.prompt).toContain('Negative prompt');
  });
});

describe('regenerate-illustration safety refusals', () => {
  it('stops without retrying and tags the error when OpenAI blocks the image', async () => {
    imagesEdit.mockRejectedValue(
      Object.assign(new Error('400 Your request was rejected by the safety system.'), {
        status: 400,
        code: 'moderation_blocked',
      })
    );

    const run = runRegenerate();

    await expect(run).rejects.toBeInstanceOf(NonRetriableError);
    await expect(run).rejects.toThrow(CONTENT_BLOCKED_PREFIX);
  });
});
