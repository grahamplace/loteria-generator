import { describe, it, expect, vi, beforeEach } from 'vitest';

const { isUserBanned } = vi.hoisted(() => ({ isUserBanned: vi.fn() }));
vi.mock('@/lib/user-ban', () => ({ isUserBanned }));
vi.mock('@/db', () => ({ db: {}, boards: {}, userProfiles: {} }));
vi.mock('@/db/schema', () => ({ user: {}, session: {}, account: {}, verification: {} }));

import { auth } from '@/lib/auth';

type Before = (session: { userId: string }, ctx: unknown) => Promise<unknown>;
const before = auth.options.databaseHooks!.session!.create!.before as unknown as Before;

function ctx(path: string) {
  return {
    path,
    context: { baseURL: 'https://loteriagenerator.com/api/auth' },
    redirect: (url: string) => Object.assign(new Error('redirect'), { url }),
  };
}

beforeEach(() => vi.clearAllMocks());

describe('session.create.before ban check', () => {
  it('lets an unbanned user sign in', async () => {
    isUserBanned.mockResolvedValue(false);
    await expect(before({ userId: 'u' }, ctx('/sign-in/email'))).resolves.toBeUndefined();
  });

  it('refuses email sign-in with BANNED_USER', async () => {
    isUserBanned.mockResolvedValue(true);
    await expect(before({ userId: 'u' }, ctx('/sign-in/email'))).rejects.toMatchObject({
      body: expect.objectContaining({ code: 'BANNED_USER' }),
    });
  });

  it('sends a banned Google sign-in back to the sign-in page', async () => {
    isUserBanned.mockResolvedValue(true);
    await expect(before({ userId: 'u' }, ctx('/callback/:id'))).rejects.toMatchObject({
      url: 'https://loteriagenerator.com/sign-in?error=banned',
    });
  });
});
