import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  findUser: vi.fn(),
  setUserBanned: vi.fn(),
}));
vi.mock('@/lib/admin', () => ({
  getAdminSession: mocks.session,
  isAdminEmail: (email: string) => email === 'admin@example.com',
}));
vi.mock('@/lib/user-ban', () => ({ setUserBanned: mocks.setUserBanned }));
vi.mock('@/db', () => ({
  user: { id: 'id' },
  db: { query: { user: { findFirst: mocks.findUser } } },
}));

import { POST } from '@/app/api/admin/users/[id]/ban/route';

const params = Promise.resolve({ id: 'user-1' });
const request = (body: unknown) =>
  new Request('http://localhost/ban', { method: 'POST', body: JSON.stringify(body) });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.session.mockResolvedValue({ user: { email: 'admin@example.com' } });
  mocks.findUser.mockResolvedValue({ id: 'user-1', email: 'user@example.com' });
  mocks.setUserBanned.mockImplementation(async (_id: string, banned: boolean) =>
    banned ? new Date('2026-12-06T00:00:00Z') : null
  );
});

describe('POST /api/admin/users/[id]/ban', () => {
  it('404s for non-admins without touching the user', async () => {
    mocks.session.mockResolvedValue(null);
    const res = await POST(request({ banned: true }), { params });
    expect(res.status).toBe(404);
    expect(mocks.setUserBanned).not.toHaveBeenCalled();
  });

  it('bans and unbans', async () => {
    const banned = await POST(request({ banned: true }), { params });
    expect(banned.status).toBe(200);
    expect(await banned.json()).toEqual({ bannedAt: '2026-12-06T00:00:00.000Z' });
    expect(mocks.setUserBanned).toHaveBeenLastCalledWith('user-1', true);

    const unbanned = await POST(request({ banned: false }), { params });
    expect(await unbanned.json()).toEqual({ bannedAt: null });
    expect(mocks.setUserBanned).toHaveBeenLastCalledWith('user-1', false);
  });

  it('refuses to ban the admin account', async () => {
    mocks.findUser.mockResolvedValue({ id: 'user-1', email: 'admin@example.com' });
    const res = await POST(request({ banned: true }), { params });
    expect(res.status).toBe(400);
    expect(mocks.setUserBanned).not.toHaveBeenCalled();
  });

  it('rejects a missing user and a bad body', async () => {
    expect((await POST(request({ banned: 'yes' }), { params })).status).toBe(400);
    mocks.findUser.mockResolvedValue(undefined);
    expect((await POST(request({ banned: true }), { params })).status).toBe(404);
    expect(mocks.setUserBanned).not.toHaveBeenCalled();
  });
});
