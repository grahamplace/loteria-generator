'use client';

import { useState, useCallback, useEffect, useRef } from 'react';
import { useRouter } from '@/i18n/navigation';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import type { Board, BoardStyleOptions } from '@/db/schema';
import type { PhotoMode } from '@/lib/themes/presets';
import { FREE_BOARD_LIMIT } from '@/lib/constants';
import type { IllustrationsRemaining } from '@/lib/boards/illustrations-left';
import { BOARD_LIMIT_REACHED } from '@/lib/boards/board-limit-code';

interface BoardSummary {
  id: string;
  name: string;
  styleOptions: BoardStyleOptions | null;
  isUnlocked: boolean;
  createdAt: Date;
  updatedAt: Date;
  cardCount: number;
  completedCardCount: number;
  previewCards: Array<{ id: string; number: number }>;
}

interface UseBoardsReturn {
  boards: BoardSummary[];
  isLoading: boolean;
  error: string | null;
  createBoard: (name?: string) => Promise<Board | null>;
  deleteBoard: (boardId: string) => Promise<boolean>;
  refreshBoards: () => Promise<void>;
}

/**
 * Hook for managing boards list
 */
export function useBoards(enabled = true): UseBoardsReturn {
  const t = useTranslations('BoardSwitcher');
  const [boards, setBoards] = useState<BoardSummary[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();

  const fetchBoards = useCallback(async () => {
    try {
      setIsLoading(true);
      setError(null);

      const response = await fetch('/api/boards');

      if (!response.ok) {
        if (response.status === 401) {
          router.push('/sign-in');
          return;
        }
        throw new Error('Failed to fetch boards');
      }

      const data = await response.json();
      setBoards(data.boards || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to fetch boards');
    } finally {
      setIsLoading(false);
    }
  }, [router]);

  useEffect(() => {
    if (enabled) void fetchBoards();
  }, [enabled, fetchBoards]);

  const createBoard = useCallback(
    async (name?: string): Promise<Board | null> => {
      try {
        const response = await fetch('/api/boards', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name }),
        });

        if (!response.ok) {
          const data = await response.json().catch(() => ({}));
          if (data.code === BOARD_LIMIT_REACHED) {
            toast.error(t('limitReached', { limit: FREE_BOARD_LIMIT }));
            return null;
          }
          throw new Error(data.error || 'Failed to create board');
        }

        const data = await response.json();
        await fetchBoards(); // Refresh the list

        return data.board;
      } catch {
        toast.error(t('createError'));
        return null;
      }
    },
    [fetchBoards, t]
  );

  const deleteBoard = useCallback(
    async (boardId: string): Promise<boolean> => {
      try {
        const response = await fetch(`/api/boards/${boardId}`, {
          method: 'DELETE',
        });

        if (!response.ok) {
          throw new Error('Failed to delete board');
        }

        await fetchBoards(); // Refresh the list
        toast.success(t('deleted'));
        return true;
      } catch {
        toast.error(t('deleteError'));
        return false;
      }
    },
    [fetchBoards, t]
  );

  return {
    boards,
    isLoading,
    error,
    createBoard,
    deleteBoard,
    refreshBoards: fetchBoards,
  };
}

interface BoardWithCards extends Board {
  cards: Array<{
    id: string;
    number: number;
    label: string;
    originalImageUrl: string | null;
    illustrationUrl: string | null;
    status: string;
    errorMessage: string | null;
  }>;
  /** The admin is viewing someone else's board ("View as customer"). */
  viewingAsAdmin?: boolean;
}

interface UseBoardReturn {
  board: BoardWithCards | null;
  pendingPhotoMode: PhotoMode | null;
  isLoading: boolean;
  error: string | null;
  updateBoard: (updates: {
    name?: string;
    styleOptions?: BoardStyleOptions;
    photoMode?: import('@/lib/themes/presets').PhotoMode;
  }) => Promise<boolean>;
  refreshBoard: () => Promise<void>;
  /** Null until loaded, and on boards without a limit (the admin's own). */
  illustrationsRemaining: IllustrationsRemaining | null;
  /** Re-reads only the remaining count, leaving unsaved board edits alone. */
  refreshIllustrationsRemaining: () => Promise<void>;
}

function parseIllustrationsRemaining(data: {
  generationsRemaining?: number | null;
  reillustrationsRemaining?: number | null;
}): IllustrationsRemaining | null {
  if (data.generationsRemaining == null || data.reillustrationsRemaining == null) return null;
  return { newPhotos: data.generationsRemaining, redos: data.reillustrationsRemaining };
}

/**
 * Hook for managing a single board
 */
export function useBoard(boardId: string): UseBoardReturn {
  const t = useTranslations('Themes.Builder');
  const [board, setBoard] = useState<BoardWithCards | null>(null);
  const [pendingPhotoMode, setPendingPhotoMode] = useState<PhotoMode | null>(null);
  const [illustrationsRemaining, setIllustrationsRemaining] =
    useState<IllustrationsRemaining | null>(null);
  const updateQueue = useRef(Promise.resolve());
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();

  const fetchBoard = useCallback(async () => {
    if (!boardId) return;

    try {
      // isLoading starts true for the first load only; refreshes (e.g. after a
      // sheet split) stay silent so the editor doesn't swap to its skeleton.
      setError(null);

      const response = await fetch(`/api/boards/${boardId}`);

      if (!response.ok) {
        if (response.status === 401) {
          router.push('/sign-in');
          return;
        }
        if (response.status === 404) {
          setError('Board not found');
          return;
        }
        throw new Error('Failed to fetch board');
      }

      const data = await response.json();
      setBoard(data.board);
      setIllustrationsRemaining(parseIllustrationsRemaining(data));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to fetch board');
    } finally {
      setIsLoading(false);
    }
  }, [boardId, router]);

  useEffect(() => {
    fetchBoard();
  }, [fetchBoard]);

  const refreshIllustrationsRemaining = useCallback(async () => {
    try {
      const response = await fetch(`/api/boards/${boardId}`);
      if (response.ok)
        setIllustrationsRemaining(parseIllustrationsRemaining(await response.json()));
    } catch {
      // The count is a courtesy; the server enforces the limit either way.
    }
  }, [boardId]);

  const updateBoard = useCallback(
    (updates: {
      name?: string;
      styleOptions?: BoardStyleOptions;
      photoMode?: import('@/lib/themes/presets').PhotoMode;
    }): Promise<boolean> => {
      if (updates.photoMode) setPendingPhotoMode(updates.photoMode);
      // Both the design panel and upload controls save this board. Keep their
      // responses in order so a slower save cannot restore an older setting.
      const request = updateQueue.current.then(async () => {
        try {
          const response = await fetch(`/api/boards/${boardId}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(updates),
          });

          if (!response.ok) {
            throw new Error('Failed to update board');
          }

          const data = await response.json();
          setBoard((prev) => (prev ? { ...prev, ...data.board } : null));
          return true;
        } catch {
          toast.error(t('saveError'));
          return false;
        } finally {
          if (updates.photoMode) setPendingPhotoMode(null);
        }
      });
      updateQueue.current = request.then(() => {});
      return request;
    },
    [boardId, t]
  );

  return {
    board,
    pendingPhotoMode,
    isLoading,
    error,
    updateBoard,
    refreshBoard: fetchBoard,
    illustrationsRemaining,
    refreshIllustrationsRemaining,
  };
}
