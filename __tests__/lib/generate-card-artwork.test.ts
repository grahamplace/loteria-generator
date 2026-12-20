import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const { captured, updateSetSpy, cardsFindFirst, chatCreate, imagesEdit } = vi.hoisted(() => ({
  captured: {} as {
    handler?: (arg: unknown) => Promise<unknown>;
    config?: { onFailure: (arg: unknown) => Promise<unknown> };
  },
  updateSetSpy: vi.fn(),
  cardsFindFirst: vi.fn(),
  chatCreate: vi.fn(),
  imagesEdit: vi.fn(),
}));

const {
  toSheetDataUrl,
  detectSheet,
  extractSheet,
  splitSheetCard,
  userFindFirst,
  boardsFindFirst,
  phCapture,
} = vi.hoisted(() => ({
  toSheetDataUrl: vi.fn(),
  detectSheet: vi.fn(),
  extractSheet: vi.fn(),
  splitSheetCard: vi.fn(),
  userFindFirst: vi.fn(),
  boardsFindFirst: vi.fn(),
  phCapture: vi.fn(),
}));
const { isOpenAIBlocked, markOpenAIBlocked } = vi.hoisted(() => ({
  isOpenAIBlocked: vi.fn(),
  markOpenAIBlocked: vi.fn(),
}));
vi.mock('@/lib/openai-blocked', () => ({ isOpenAIBlocked, markOpenAIBlocked }));
const { isUserBanned } = vi.hoisted(() => ({ isUserBanned: vi.fn(async () => false) }));
vi.mock('@/lib/user-ban', () => ({ isUserBanned }));
vi.mock('@/lib/sheet-split-ai', () => ({ toSheetDataUrl, detectSheet, extractSheet }));
vi.mock('@/lib/sheet-split-run', () => ({ splitSheetCard }));
vi.mock('@/lib/admin', () => ({
  isAdminEmail: (e: string | null | undefined) => e === 'admin@example.com',
}));
vi.mock('@/lib/posthog-server', () => ({
  getPostHogClient: () => ({ capture: phCapture, shutdown: vi.fn(async () => {}) }),
}));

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
    createFunction: (
      config: { onFailure: (arg: unknown) => Promise<unknown> },
      handler: (arg: unknown) => Promise<unknown>
    ) => {
      captured.config = config;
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
    query: {
      cards: { findFirst: cardsFindFirst },
      user: { findFirst: userFindFirst },
      boards: { findFirst: boardsFindFirst },
    },
    update: () => ({
      set: (v: unknown) => {
        updateSetSpy(v);
        return { where: () => Promise.resolve(undefined) };
      },
    }),
  },
  boards: { id: 'boards.id', imageGenerationsUsed: 'boards.imageGenerationsUsed' },
  cards: { id: 'cards.id', label: 'cards.label' },
  user: { id: 'user.id', email: 'user.email' },
}));

vi.mock('@/lib/blob', () => ({
  fetchBlob: vi.fn(async () => ({ buffer: Buffer.from('orig'), contentType: 'image/png' })),
  uploadIllustration: vi.fn(async () => 'https://blob/illustration.png'),
  deleteReplacedIllustrations: vi.fn(),
}));
vi.mock('@/lib/image-normalize', () => ({
  normalizeImageForOpenAI: vi.fn(async () => Buffer.from('normalized')),
  convertForOpenAIVision: vi.fn(async () => Buffer.from('vision-jpeg')),
}));
vi.mock('@/lib/invalidate-board-preview', () => ({ invalidateBoardPreview: vi.fn() }));
vi.mock('@/lib/ai-tracing', () => ({
  withAITrace: (_name: string, _meta: unknown, fn: () => unknown) => fn(),
}));

import '@/lib/inngest/functions/generate-card-artwork';
import { NonRetriableError } from 'inngest';
import { CONTENT_BLOCKED_PREFIX, IDENTIFIER_BLOCKED_PREFIX } from '@/lib/generation-error';
import { fetchBlob } from '@/lib/blob';
import { SHEET_CARD_OVERLAY } from '@/lib/sheet-split';

const CARD = '00000000-0000-0000-0000-000000000001';
const BOARD = '00000000-0000-0000-0000-000000000002';

function makeStep(failSteps: string[] = []) {
  const runNames: string[] = [];
  return {
    runNames,
    step: {
      run: vi.fn(async (name: string, fn: () => unknown) => {
        runNames.push(name);
        if (failSteps.includes(name)) throw new Error(`step ${name} killed`);
        return fn();
      }),
      realtime: { publish: vi.fn(async () => {}) },
      sendEvent: vi.fn(async () => ({ ids: [] })),
    },
  };
}

function persistCall() {
  return updateSetSpy.mock.calls
    .map((c) => c[0] as Record<string, unknown>)
    .find((v) => v.status === 'completed');
}

beforeEach(() => {
  vi.clearAllMocks();
  imagesEdit.mockResolvedValue({ data: [{ b64_json: Buffer.from('img').toString('base64') }] });
  toSheetDataUrl.mockResolvedValue('data:image/jpeg;base64,c2hlZXQ=');
  detectSheet.mockResolvedValue(false);
  extractSheet.mockResolvedValue(null);
  userFindFirst.mockResolvedValue({ email: 'someone@example.com' });
  boardsFindFirst.mockResolvedValue({ isUnlocked: true });
  phCapture.mockReset();
  isOpenAIBlocked.mockResolvedValue(false);
});

describe('generate-card-artwork skipLabeling', () => {
  it('skips the AI label step and preserves the existing label when skipLabeling is true', async () => {
    cardsFindFirst.mockResolvedValue({ label: 'El Sol' });
    const { runNames, step } = makeStep();

    await captured.handler!({
      event: {
        data: {
          cardId: CARD,
          boardId: BOARD,
          userId: 'u1',
          originalImageUrl: 'https://blob/o.png',
          skipLabeling: true,
        },
      },
      step,
    });

    expect(runNames).not.toContain('generate-label');
    expect(chatCreate).not.toHaveBeenCalled();
    const persisted = persistCall();
    expect(persisted).toBeDefined();
    expect(persisted).not.toHaveProperty('label');
    expect(persisted!.illustrationUrl).toBe('https://blob/illustration.png');
    expect(persisted!.savedIllustrationUrl).toBe('https://blob/illustration.png');
  });

  it('runs AI labeling and persists the AI label when skipLabeling is falsy', async () => {
    chatCreate.mockResolvedValue({ choices: [{ message: { content: '{"label":"La Luna"}' } }] });
    const { runNames, step } = makeStep();

    await captured.handler!({
      event: {
        data: {
          cardId: CARD,
          boardId: BOARD,
          userId: 'u1',
          originalImageUrl: 'https://blob/o.png',
        },
      },
      step,
    });

    expect(runNames).toContain('generate-label');
    expect(chatCreate).toHaveBeenCalledOnce();
    const persisted = persistCall();
    expect(persisted!.label).toBe('La Luna');
  });
});

describe('generate-card-artwork skipIllustration', () => {
  it('preserves the original image as the card face and skips AI illustration + counter', async () => {
    chatCreate.mockResolvedValue({ choices: [{ message: { content: '{"label":"La Luna"}' } }] });
    const { runNames, step } = makeStep();

    await captured.handler!({
      event: {
        data: {
          cardId: CARD,
          boardId: BOARD,
          userId: 'u1',
          originalImageUrl: 'https://blob/o.png',
          skipIllustration: true,
        },
      },
      step,
    });

    expect(imagesEdit).not.toHaveBeenCalled();
    expect(runNames).not.toContain('generate-and-upload-illustration');
    const persisted = persistCall();
    expect(persisted!.illustrationUrl).toBe('https://blob/o.png');
    const touchedCounter = updateSetSpy.mock.calls
      .map((c) => c[0] as Record<string, unknown>)
      .some((v) => 'imageGenerationsUsed' in v);
    expect(touchedCounter).toBe(false);
  });
});

describe('generate-card-artwork cropData (AI branch)', () => {
  it('crops the source before AI when cropData is present', async () => {
    chatCreate.mockResolvedValue({ choices: [{ message: { content: '{"label":"La Luna"}' } }] });
    const { step } = makeStep();
    await captured.handler!({
      event: {
        data: {
          cardId: CARD,
          boardId: BOARD,
          userId: 'u1',
          originalImageUrl: 'https://blob/o.png',
          cropData: { x: 1, y: 2, width: 3, height: 4 },
        },
      },
      step,
    });
    expect(extractCrop).toHaveBeenCalled();
    expect(imagesEdit).toHaveBeenCalled();
  });

  it('does not crop when cropData is absent', async () => {
    chatCreate.mockResolvedValue({ choices: [{ message: { content: '{"label":"La Luna"}' } }] });
    const { step } = makeStep();
    await captured.handler!({
      event: {
        data: {
          cardId: CARD,
          boardId: BOARD,
          userId: 'u1',
          originalImageUrl: 'https://blob/o.png',
        },
      },
      step,
    });
    expect(extractCrop).not.toHaveBeenCalled();
  });
});

describe('generate-card-artwork label validation', () => {
  const event = {
    data: { cardId: CARD, boardId: BOARD, userId: 'u1', originalImageUrl: 'https://blob/o.png' },
  };
  const reply = (content: string | null, finish_reason = 'stop') => ({
    choices: [{ message: { content }, finish_reason }],
  });

  it('tags both OpenAI calls with the user so enforcement is scoped to them', async () => {
    chatCreate.mockResolvedValue(reply('{"label":"La Luna"}'));
    const { step } = makeStep();
    await captured.handler!({ event, step });
    expect(chatCreate.mock.calls[0][0]).toMatchObject({ safety_identifier: 'u1' });
    expect(imagesEdit.mock.calls[0][0]).toMatchObject({ safety_identifier: 'u1' });
  });

  it('requests JSON-schema structured output', async () => {
    chatCreate.mockResolvedValue(reply('{"label":"La Luna"}'));
    const { step } = makeStep();
    await captured.handler!({ event, step });
    const body = chatCreate.mock.calls[0][0] as { response_format?: { type: string } };
    expect(body.response_format?.type).toBe('json_schema');
  });

  it('retries when the model returns rambling text, and keeps the first valid label', async () => {
    chatCreate
      .mockResolvedValueOnce(
        reply('{"label":"el.. wait, no I need a label in spanish. Maybe I should"}')
      )
      .mockResolvedValueOnce(reply('{"label":"El Corazón"}'));
    const { step } = makeStep();
    await captured.handler!({ event, step });
    expect(chatCreate).toHaveBeenCalledTimes(2);
    expect(persistCall()!.label).toBe('El Corazón');
  });

  it('falls back to an empty label after repeated invalid output instead of saving junk', async () => {
    chatCreate.mockResolvedValue(reply('not json at all'));
    const { step } = makeStep();
    await captured.handler!({ event, step });
    expect(chatCreate).toHaveBeenCalledTimes(3);
    expect(persistCall()!.label).toBe('');
  });

  it('treats a truncated response as invalid', async () => {
    chatCreate
      .mockResolvedValueOnce(reply('{"label":"La', 'length'))
      .mockResolvedValueOnce(reply('{"label":"La Luna"}'));
    const { step } = makeStep();
    await captured.handler!({ event, step });
    expect(persistCall()!.label).toBe('La Luna');
  });
});

describe('generate-card-artwork AVIF uploads', () => {
  const reply = (content: string) => ({
    choices: [{ message: { content }, finish_reason: 'stop' }],
  });
  const asOriginal = (contentType: string) =>
    vi.mocked(fetchBlob).mockResolvedValue({ buffer: Buffer.from('raw'), contentType });

  afterEach(() => asOriginal('image/png'));

  const event = {
    data: { cardId: CARD, boardId: BOARD, userId: 'u1', originalImageUrl: 'https://blob/o.png' },
  };

  function imageUrlSent() {
    const body = chatCreate.mock.calls[0][0] as {
      messages: { content: string | { type: string; image_url?: { url: string } }[] }[];
    };
    const parts = body.messages[1].content as { type: string; image_url?: { url: string } }[];
    return parts.find((p) => p.type === 'image_url')!.image_url!.url;
  }

  it('converts AVIF to JPEG for labeling, since OpenAI vision cannot read AVIF', async () => {
    asOriginal('image/avif');
    chatCreate.mockResolvedValue(reply('{"label":"La Luna"}'));
    const { step } = makeStep();

    await captured.handler!({ event, step });

    expect(imageUrlSent()).toBe(
      `data:image/jpeg;base64,${Buffer.from('vision-jpeg').toString('base64')}`
    );
  });

  it('generates an illustration from an AVIF original', async () => {
    asOriginal('image/avif');
    chatCreate.mockResolvedValue(reply('{"label":"La Luna"}'));
    const { step } = makeStep();

    await captured.handler!({ event, step });

    expect(imagesEdit).toHaveBeenCalledOnce();
    expect(persistCall()!.illustrationUrl).toBe('https://blob/illustration.png');
  });

  it('still rejects formats sharp or browsers cannot handle', async () => {
    asOriginal('image/heic');
    const { step } = makeStep();

    await expect(
      captured.handler!({ event: { data: { ...event.data, skipLabeling: true } }, step })
    ).rejects.toThrow('Unsupported image format "image/heic"');
  });
});

describe('generate-card-artwork sheet split', () => {
  const OTHER = '00000000-0000-0000-0000-000000000003';
  const OTHER2 = '00000000-0000-0000-0000-000000000004';
  const baseData = {
    cardId: CARD,
    boardId: BOARD,
    userId: 'u1',
    originalImageUrl: 'https://blob/o.png',
  };
  const extraction = {
    rows: 1,
    cols: 3,
    cards: [1, 2, 3].map((col) => ({
      row: 1,
      col,
      title: `T${col}`,
      complete: true,
      box: { x0: 0, y0: 0, x1: 0.3, y1: 1 },
    })),
  };
  const sheetPublishes = (publish: ReturnType<typeof vi.fn>) =>
    publish.mock.calls.filter((c) => String(c[0]).startsWith('publish-sheet')).map((c) => c[2]);
  const promptSent = () => (imagesEdit.mock.calls[0][0] as { prompt: string }).prompt;

  beforeEach(() => {
    chatCreate.mockResolvedValue({ choices: [{ message: { content: '{"label":"La Luna"}' } }] });
    cardsFindFirst.mockResolvedValue({ label: 'T1' });
  });

  it('skips detection when skipIllustration', async () => {
    const { runNames, step } = makeStep();
    await captured.handler!({ event: { data: { ...baseData, skipIllustration: true } }, step });
    expect(runNames).not.toContain('detect-sheet');
    expect(detectSheet).not.toHaveBeenCalled();
  });

  it('skips detection for fromSheet events and adds the sheet overlay to the prompt', async () => {
    const { runNames, step } = makeStep();
    await captured.handler!({ event: { data: { ...baseData, fromSheet: true } }, step });
    expect(runNames).not.toContain('detect-sheet');
    expect(detectSheet).not.toHaveBeenCalled();
    expect(promptSent()).toContain(SHEET_CARD_OVERLAY);
  });

  it('appends the card row promptOverlay to the illustration prompt', async () => {
    cardsFindFirst.mockResolvedValue({ label: 'T1', promptOverlay: 'Keep the glasses' });
    const { step } = makeStep();
    await captured.handler!({ event: { data: baseData }, step });
    expect(promptSent()).toContain('Keep the glasses');
  });

  it('uses no additional instructions when promptOverlay is null', async () => {
    cardsFindFirst.mockResolvedValue({ label: 'T1', promptOverlay: null });
    const { step } = makeStep();
    await captured.handler!({ event: { data: baseData }, step });
    expect(promptSent()).not.toContain('## Additional Instructions');
  });

  it('normal photo path unchanged', async () => {
    const { runNames, step } = makeStep();
    await captured.handler!({ event: { data: baseData }, step });
    expect(runNames).toContain('detect-sheet');
    expect(runNames).not.toContain('extract-sheet');
    expect(sheetPublishes(step.realtime.publish)).toEqual([]);
    expect(step.sendEvent).not.toHaveBeenCalled();
    expect(promptSent()).not.toContain(SHEET_CARD_OVERLAY);
    expect(imagesEdit).toHaveBeenCalledOnce();
  });

  it('treats a corrupt image as not a sheet', async () => {
    toSheetDataUrl.mockRejectedValue(new Error('bad image'));
    const { runNames, step } = makeStep();
    await captured.handler!({ event: { data: baseData }, step });
    expect(runNames).not.toContain('extract-sheet');
    expect(imagesEdit).toHaveBeenCalledOnce();
  });

  it('publishes failed when extraction fails', async () => {
    detectSheet.mockResolvedValue(true);
    extractSheet.mockResolvedValue(null);
    const { runNames, step } = makeStep();
    await captured.handler!({ event: { data: baseData }, step });
    expect(runNames).toContain('extract-sheet');
    expect(runNames).not.toContain('split-sheet');
    expect(sheetPublishes(step.realtime.publish)).toEqual([
      { phase: 'detected' },
      { phase: 'failed' },
    ]);
    expect(imagesEdit).toHaveBeenCalledOnce();
    expect(promptSent()).not.toContain(SHEET_CARD_OVERLAY);
  });

  it('publishes failed when fewer than 2 cards are extracted', async () => {
    detectSheet.mockResolvedValue(true);
    extractSheet.mockResolvedValue({ ...extraction, cards: extraction.cards.slice(0, 1) });
    const { runNames, step } = makeStep();
    await captured.handler!({ event: { data: baseData }, step });
    expect(runNames).not.toContain('split-sheet');
    expect(sheetPublishes(step.realtime.publish)).toContainEqual({ phase: 'failed' });
    expect(imagesEdit).toHaveBeenCalledOnce();
  });

  it('publishes failed and continues normally when there are no slots', async () => {
    detectSheet.mockResolvedValue(true);
    extractSheet.mockResolvedValue(extraction);
    splitSheetCard.mockResolvedValue({ status: 'no-slots' });
    const { step } = makeStep();
    await captured.handler!({ event: { data: baseData }, step });
    expect(sheetPublishes(step.realtime.publish)).toContainEqual({ phase: 'failed' });
    expect(step.sendEvent).not.toHaveBeenCalled();
    expect(imagesEdit).toHaveBeenCalledOnce();
  });

  it('split fans out and continues with card 1 crop', async () => {
    detectSheet.mockResolvedValue(true);
    extractSheet.mockResolvedValue(extraction);
    userFindFirst.mockResolvedValue({ email: 'admin@example.com' });
    splitSheetCard.mockResolvedValue({
      status: 'split',
      foundCount: 3,
      createdCount: 3,
      skippedCount: 0,
      first: { originalImageUrl: 'https://blob/first.png', titled: true },
      others: [
        { cardId: OTHER, originalImageUrl: 'https://blob/2.png', titled: true },
        { cardId: OTHER2, originalImageUrl: 'https://blob/3.png', titled: false },
      ],
    });
    const { runNames, step } = makeStep();
    await captured.handler!({ event: { data: baseData }, step });

    expect(splitSheetCard).toHaveBeenCalledWith(
      expect.objectContaining({
        cardId: CARD,
        boardId: BOARD,
        userId: 'u1',
        isAdmin: true,
        extraction,
      })
    );
    expect(step.sendEvent).toHaveBeenCalledOnce();
    const [sendName, events] = step.sendEvent.mock.calls[0] as unknown as [
      string,
      { data: Record<string, unknown> }[],
    ];
    expect(sendName).toBe('fan-out-sheet-cards');
    expect(events).toHaveLength(2);
    expect(events.every((e) => e.data.fromSheet === true)).toBe(true);
    expect(events.map((e) => e.data.cardId)).toEqual([OTHER, OTHER2]);
    expect(events.map((e) => e.data.skipLabeling)).toEqual([true, false]);
    expect(events[0].data.originalImageUrl).toBe('https://blob/2.png');

    expect(sheetPublishes(step.realtime.publish)).toEqual([
      { phase: 'detected' },
      { phase: 'split', foundCount: 3, createdCount: 3, skippedCount: 0 },
    ]);
    expect(vi.mocked(fetchBlob)).toHaveBeenLastCalledWith('https://blob/first.png');
    // Card 1 was titled, so labeling is skipped and the extracted title kept.
    expect(runNames).not.toContain('generate-label');
    expect(promptSent()).toContain(SHEET_CARD_OVERLAY);
    expect(phCapture).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'sheet_detected',
        properties: {
          board_id: BOARD,
          found_count: 3,
          created_count: 3,
          skipped_count: 0,
          board_is_unlocked: true,
        },
      })
    );
  });

  it('all duplicates returns early', async () => {
    detectSheet.mockResolvedValue(true);
    extractSheet.mockResolvedValue(extraction);
    splitSheetCard.mockResolvedValue({ status: 'all-duplicates', foundCount: 3, skippedCount: 3 });
    const { runNames, step } = makeStep();
    const result = await captured.handler!({ event: { data: baseData }, step });
    expect(result).toEqual({ cardId: CARD, split: 'all-duplicates' });
    expect(imagesEdit).not.toHaveBeenCalled();
    expect(runNames).not.toContain('increment-generation-counter');
    expect(sheetPublishes(step.realtime.publish)).toContainEqual({
      phase: 'split',
      foundCount: 3,
      createdCount: 0,
      skippedCount: 3,
    });
  });

  it('skips detection when cropData is set', async () => {
    const { runNames, step } = makeStep();
    await captured.handler!({
      event: { data: { ...baseData, cropData: { x: 1, y: 2, width: 3, height: 4 } } },
      step,
    });
    expect(runNames).not.toContain('detect-sheet');
    expect(detectSheet).not.toHaveBeenCalled();
    expect(imagesEdit).toHaveBeenCalledOnce();
  });

  it('failed split keeps overlay when card already marked fromSheet', async () => {
    detectSheet.mockResolvedValue(true);
    extractSheet.mockResolvedValue(extraction);
    splitSheetCard.mockRejectedValue(new Error('blob upload failed'));
    cardsFindFirst.mockResolvedValue({
      fromSheet: true,
      label: 'LOS NIÑOS',
      originalImageUrl: 'https://blob/o.png',
    });
    const { runNames, step } = makeStep();
    await captured.handler!({ event: { data: baseData }, step });
    expect(runNames).toContain('reload-after-failed-split');
    expect(runNames).not.toContain('generate-label');
    expect(chatCreate).not.toHaveBeenCalled();
    expect(promptSent()).toContain(SHEET_CARD_OVERLAY);
    expect(sheetPublishes(step.realtime.publish)).toContainEqual({ phase: 'failed' });
    expect(persistCall()).not.toHaveProperty('label');
  });

  it('analytics failure does not fail the card', async () => {
    detectSheet.mockResolvedValue(true);
    extractSheet.mockResolvedValue(extraction);
    splitSheetCard.mockResolvedValue({
      status: 'split',
      foundCount: 2,
      createdCount: 1,
      skippedCount: 1,
      first: { originalImageUrl: 'https://blob/first.png', titled: true },
      others: [],
    });
    phCapture.mockImplementation(() => {
      throw new Error('posthog down');
    });
    boardsFindFirst.mockRejectedValue(new Error('db down'));
    const { step } = makeStep();
    await captured.handler!({ event: { data: baseData }, step });
    expect(step.sendEvent).not.toHaveBeenCalled();
    expect(imagesEdit).toHaveBeenCalledOnce();
    expect(persistCall()!.illustrationUrl).toBe('https://blob/illustration.png');
  });

  it('detect step failure falls back to normal path', async () => {
    const { runNames, step } = makeStep(['detect-sheet']);
    await captured.handler!({ event: { data: baseData }, step });
    expect(runNames).not.toContain('extract-sheet');
    expect(sheetPublishes(step.realtime.publish)).toEqual([]);
    expect(imagesEdit).toHaveBeenCalledOnce();
    expect(persistCall()!.illustrationUrl).toBe('https://blob/illustration.png');
  });

  it('extract step failure publishes failed and continues', async () => {
    detectSheet.mockResolvedValue(true);
    const { runNames, step } = makeStep(['extract-sheet']);
    await captured.handler!({ event: { data: baseData }, step });
    expect(runNames).not.toContain('split-sheet');
    expect(sheetPublishes(step.realtime.publish)).toEqual([
      { phase: 'detected' },
      { phase: 'failed' },
    ]);
    expect(imagesEdit).toHaveBeenCalledOnce();
    expect(persistCall()!.illustrationUrl).toBe('https://blob/illustration.png');
  });

  it('skips detection when skipSheetDetection', async () => {
    const { runNames, step } = makeStep();
    await captured.handler!({ event: { data: { ...baseData, skipSheetDetection: true } }, step });
    expect(runNames).not.toContain('detect-sheet');
    expect(detectSheet).not.toHaveBeenCalled();
    expect(imagesEdit).toHaveBeenCalledOnce();
  });

  it('skipSheetDetection keeps the overlay for a fromSheet re-dispatch', async () => {
    const { runNames, step } = makeStep();
    await captured.handler!({
      event: { data: { ...baseData, fromSheet: true, skipSheetDetection: true } },
      step,
    });
    expect(runNames).not.toContain('detect-sheet');
    expect(promptSent()).toContain(SHEET_CARD_OVERLAY);
  });
});

describe('generate-card-artwork safety refusals', () => {
  it('stops without retrying and tags the error when OpenAI blocks the image', async () => {
    imagesEdit.mockRejectedValue(
      Object.assign(new Error('400 Your request was rejected by the safety system.'), {
        status: 400,
        code: 'moderation_blocked',
      })
    );
    const { step } = makeStep();

    const run = captured.handler!({
      event: {
        data: {
          cardId: CARD,
          boardId: BOARD,
          userId: 'u1',
          originalImageUrl: 'https://blob/o.png',
          skipLabeling: true,
        },
      },
      step,
    });

    await expect(run).rejects.toBeInstanceOf(NonRetriableError);
    await expect(run).rejects.toThrow(CONTENT_BLOCKED_PREFIX);
  });
});

describe('generate-card-artwork OpenAI-blocked user', () => {
  const data = {
    cardId: CARD,
    boardId: BOARD,
    userId: 'u1',
    originalImageUrl: 'https://blob/o.png',
  };

  it('stops a banned user before any work, photo-only jobs included', async () => {
    isUserBanned.mockResolvedValueOnce(true);
    const { step } = makeStep();
    const run = captured.handler!({ event: { data: { ...data, skipIllustration: true } }, step });
    await expect(run).rejects.toThrow('user is banned');
    expect(chatCreate).not.toHaveBeenCalled();
  });

  it('makes no AI calls and fails without retrying', async () => {
    isOpenAIBlocked.mockResolvedValue(true);
    const { step } = makeStep();
    const run = captured.handler!({ event: { data }, step });
    await expect(run).rejects.toBeInstanceOf(NonRetriableError);
    await expect(run).rejects.toThrow(IDENTIFIER_BLOCKED_PREFIX);
    expect(detectSheet).not.toHaveBeenCalled();
    expect(chatCreate).not.toHaveBeenCalled();
    expect(imagesEdit).not.toHaveBeenCalled();
  });

  it('still completes an original-photo card, keeping its label', async () => {
    isOpenAIBlocked.mockResolvedValue(true);
    cardsFindFirst.mockResolvedValue({ label: 'El Sol' });
    const { step } = makeStep();
    await captured.handler!({ event: { data: { ...data, skipIllustration: true } }, step });
    expect(chatCreate).not.toHaveBeenCalled();
    expect(imagesEdit).not.toHaveBeenCalled();
    const persisted = persistCall();
    expect(persisted!.illustrationUrl).toBe('https://blob/o.png');
    expect(persisted).not.toHaveProperty('label');
  });

  it('stops retrying when OpenAI reports the identifier blocked mid-job', async () => {
    chatCreate.mockResolvedValue({ choices: [{ message: { content: '{"label":"La Luna"}' } }] });
    imagesEdit.mockRejectedValue(
      Object.assign(new Error('400 identifier blocked'), {
        status: 400,
        code: 'identifier_blocked',
      })
    );
    const { step } = makeStep();
    const run = captured.handler!({ event: { data }, step });
    await expect(run).rejects.toBeInstanceOf(NonRetriableError);
    await expect(run).rejects.toThrow(IDENTIFIER_BLOCKED_PREFIX);
  });

  it('records the block when the job fails for it', async () => {
    const { step } = makeStep();
    await captured.config!.onFailure({
      event: { data: { event: { data } } },
      error: new Error(`${IDENTIFIER_BLOCKED_PREFIX}identifier blocked`),
      step,
    });
    expect(markOpenAIBlocked).toHaveBeenCalledWith('u1');
  });

  it('does not record a block for other failures', async () => {
    const { step } = makeStep();
    await captured.config!.onFailure({
      event: { data: { event: { data } } },
      error: new Error(`${CONTENT_BLOCKED_PREFIX}rejected by the safety system`),
      step,
    });
    expect(markOpenAIBlocked).not.toHaveBeenCalled();
  });
});
