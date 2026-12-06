import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({ upsert: vi.fn(), deleteSessions: vi.fn() }));
vi.mock('@/db', () => ({
  session: { userId: 'user_id' },
  userProfiles: { id: 'id' },
  db: {
    insert: () => ({
      values: (v: unknown) => ({
        onConflictDoUpdate: async (c: unknown) => mocks.upsert(v, c),
      }),
    }),
    delete: () => ({ where: async () => mocks.deleteSessions() }),
  },
}));

import { setUserBanned } from '@/lib/user-ban';

beforeEach(() => vi.clearAllMocks());

describe('setUserBanned', () => {
  it('banning records the time and ends every session', async () => {
    const bannedAt = await setUserBanned('user-1', true);
    expect(bannedAt).toBeInstanceOf(Date);
    expect(mocks.upsert).toHaveBeenCalledWith(
      { id: 'user-1', bannedAt },
      expect.objectContaining({ set: expect.objectContaining({ bannedAt }) })
    );
    expect(mocks.deleteSessions).toHaveBeenCalledOnce();
  });

  it('unbanning clears the time and leaves sessions alone', async () => {
    expect(await setUserBanned('user-1', false)).toBeNull();
    expect(mocks.upsert).toHaveBeenCalledWith({ id: 'user-1', bannedAt: null }, expect.anything());
    expect(mocks.deleteSessions).not.toHaveBeenCalled();
  });
});
