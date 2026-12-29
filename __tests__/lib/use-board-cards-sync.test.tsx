import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => {
  const router = { push: vi.fn() };
  return { useRouter: () => router };
});
vi.mock('next-intl', () => {
  const t = (key: string) => key;
  return { useTranslations: () => t };
});
vi.mock('@/hooks/use-card-stream', () => ({ useCardStream: vi.fn() }));

import { useBoardCards } from '@/hooks/use-board-cards';

const card = (id: string, label = id) => ({
  id,
  label,
  number: 1,
  status: 'completed',
  illustrationUrl: 'https://blob/x.png',
  updatedAt: '2026-12-21T12:00:00Z',
});

describe('useBoardCards syncCards', () => {
  let serverCards: ReturnType<typeof card>[];

  beforeEach(() => {
    serverCards = [card('a')];
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ cards: serverCards })))
    );
  });

  async function setup() {
    const hook = renderHook(() => useBoardCards('board-1'));
    await waitFor(() => expect(hook.result.current.cards).toHaveLength(1));
    return hook;
  }

  it('should bring in a card added from a phone', async () => {
    const { result } = await setup();
    serverCards = [card('a'), card('b')];
    await act(() => result.current.syncCards());
    expect(result.current.cards.map((c) => c.id)).toEqual(['a', 'b']);
  });

  it('should leave an idle board’s state untouched', async () => {
    const { result } = await setup();
    const before = result.current.cards;
    serverCards = [card('a', 'a label the server has not saved over yet')];
    await act(() => result.current.syncCards());
    expect(result.current.cards).toBe(before);
  });
});

describe('useBoardCards addCards labels', () => {
  const upload = async (options?: { useFileNames?: boolean }) => {
    const posted: Record<string, unknown>[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: RequestInit) => {
        if (init?.method !== 'POST') return new Response(JSON.stringify({ cards: [] }));
        posted.push(JSON.parse(init.body as string));
        return new Response(JSON.stringify({ card: card('new') }), { status: 201 });
      })
    );
    const { result } = renderHook(() => useBoardCards('board-1', false, 'illustrated'));
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    const file = new File(['x'], 'Tia Rosa.png', { type: 'image/png' });
    await act(() => result.current.addCards([file], options));
    return posted[0];
  };

  it('should send the file name as the final label when asked to', async () => {
    expect(await upload({ useFileNames: true })).toMatchObject({
      label: 'Tia Rosa',
      skipLabeling: true,
    });
  });

  it('should leave the label to the AI by default', async () => {
    const body = await upload();
    expect(body.label).toBe('');
    expect(body.originalFilename).toBe('Tia Rosa.png');
    expect(body).not.toHaveProperty('skipLabeling');
  });
});
