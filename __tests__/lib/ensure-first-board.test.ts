import { describe, it, expect, beforeEach, vi } from 'vitest';
import { DEFAULT_BOARD_NAME } from '@/lib/constants';

const { boardsFindMany, insertValuesSpy, updateSetSpy } = vi.hoisted(() => ({
  boardsFindMany: vi.fn(),
  insertValuesSpy: vi.fn(),
  updateSetSpy: vi.fn(),
}));

vi.mock('@/db', () => ({
  db: {
    query: {
      boards: { findMany: (...a: unknown[]) => boardsFindMany(...a) },
    },
    update: () => ({
      set: (v: Record<string, unknown>) => {
        updateSetSpy(v);
        return { where: () => Promise.resolve() };
      },
    }),
    insert: () => ({
      values: (v: Record<string, unknown>) => {
        insertValuesSpy(v);
        return {
          returning: () => Promise.resolve([{ id: 'new-board', ...v }]),
          onConflictDoNothing: () => Promise.resolve([]),
        };
      },
    }),
  },
  boards: {},
  userProfiles: {},
}));

import { ensureFirstBoard } from '@/lib/boards/ensure-first-board';

const USER = { id: 'user-1', email: 'user@example.com' };
const ADMIN = { id: 'admin-1', email: 'graham@stonecutterlabs.com' };

function boardInsertCall() {
  return insertValuesSpy.mock.calls.map((c) => c[0]).find((v) => 'name' in v);
}

function profileInsertCall() {
  return insertValuesSpy.mock.calls.map((c) => c[0]).find((v) => !('name' in v));
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('ensureFirstBoard', () => {
  it('restores the latest deleted free board instead of creating past the limit', async () => {
    boardsFindMany
      .mockResolvedValueOnce([]) // no live boards
      .mockResolvedValueOnce([
        { id: 'deleted-newest', deletedAt: new Date() },
        { id: 'deleted-older', deletedAt: new Date() },
      ]);

    const result = await ensureFirstBoard(USER);

    expect(result).toEqual({ boardId: 'deleted-newest', created: false, boardCount: 1 });
    expect(updateSetSpy).toHaveBeenCalledWith({ deletedAt: null });
    expect(insertValuesSpy).not.toHaveBeenCalled();
  });

  it('returns the most recent existing board without creating one', async () => {
    boardsFindMany.mockResolvedValue([{ id: 'board-newest' }, { id: 'board-older' }]);

    const result = await ensureFirstBoard(USER);

    expect(result).toEqual({ boardId: 'board-newest', created: false, boardCount: 2 });
    expect(insertValuesSpy).not.toHaveBeenCalled();
  });

  it('restores the last-used board when it belongs to this user', async () => {
    boardsFindMany.mockResolvedValue([{ id: 'newest' }, { id: 'last-used' }]);
    const result = await ensureFirstBoard(USER, 'last-used');
    expect(result.boardId).toBe('last-used');
    expect(insertValuesSpy).not.toHaveBeenCalled();
  });

  it.each(['deleted-board', 'another-users-board'])(
    'ignores an unavailable preference: %s',
    async (preferred) => {
      boardsFindMany.mockResolvedValue([{ id: 'own-board' }]);
      const result = await ensureFirstBoard(USER, preferred);
      expect(result.boardId).toBe('own-board');
      expect(insertValuesSpy).not.toHaveBeenCalled();
    }
  );

  it('reports boardCount 1 for a user who already has exactly one board', async () => {
    boardsFindMany.mockResolvedValue([{ id: 'board-only' }]);

    const result = await ensureFirstBoard(USER);

    expect(result).toEqual({ boardId: 'board-only', created: false, boardCount: 1 });
    expect(insertValuesSpy).not.toHaveBeenCalled();
  });

  it('creates a default-named locked board for a new non-admin user', async () => {
    boardsFindMany.mockResolvedValue([]);

    const result = await ensureFirstBoard(USER);

    expect(result).toEqual({ boardId: 'new-board', created: true, boardCount: 1 });
    expect(boardInsertCall()).toMatchObject({
      userId: 'user-1',
      name: DEFAULT_BOARD_NAME,
      isUnlocked: false,
    });
  });

  it('creates an unlocked board for a new admin user', async () => {
    boardsFindMany.mockResolvedValue([]);

    const result = await ensureFirstBoard(ADMIN);

    expect(result.created).toBe(true);
    expect(result.boardCount).toBe(1);
    expect(boardInsertCall()).toMatchObject({ isUnlocked: true });
  });

  it('upserts the user profile before creating the board', async () => {
    boardsFindMany.mockResolvedValue([]);

    await ensureFirstBoard(USER);

    // Two inserts happened: the profile ({ id }) and the board ({ name, ... }).
    expect(profileInsertCall()).toEqual({ id: 'user-1' });
    expect(boardInsertCall()).toBeDefined();
  });
});
