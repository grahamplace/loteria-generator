import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const toastError = vi.hoisted(() => vi.fn());
vi.mock('sonner', () => ({ toast: { error: toastError } }));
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

describe('useBoardCards when illustrations run out mid-batch', () => {
  let posts: number;

  beforeEach(() => {
    posts = 0;
    toastError.mockClear();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: RequestInit) => {
        if (init?.method !== 'POST') return new Response(JSON.stringify({ cards: [] }));
        posts++;
        return new Response(JSON.stringify({ code: 'GENERATION_LIMIT_REACHED', limit: 100 }), {
          status: 403,
        });
      })
    );
  });

  it('stops at the first refusal and explains once', async () => {
    const { result } = renderHook(() => useBoardCards('board-1', true));
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    const files = ['a', 'b', 'c'].map((n) => new File([n], `${n}.png`, { type: 'image/png' }));
    await act(() => result.current.addCards(files));
    expect(posts).toBe(1);
    expect(result.current.cards).toEqual([]);
    expect(toastError).toHaveBeenCalledOnce();
    expect(toastError).toHaveBeenCalledWith(
      'generationLimitTitle',
      expect.objectContaining({ description: 'generationLimitDesc' })
    );
  });
});
