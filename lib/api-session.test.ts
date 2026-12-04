import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/auth', () => ({ auth: { api: { getSession: vi.fn() } } }));
vi.mock('@/db', () => ({ db: {}, user: {} }));

import { bearerTokenMatches } from './api-session';

const TOKEN = 'a'.repeat(40);

describe('bearerTokenMatches', () => {
  it('accepts the configured token', () => {
    expect(bearerTokenMatches(`Bearer ${TOKEN}`, TOKEN)).toBe(true);
    expect(bearerTokenMatches(`bearer ${TOKEN}`, TOKEN)).toBe(true);
  });

  it('rejects a wrong, missing, or malformed header', () => {
    expect(bearerTokenMatches(`Bearer ${'b'.repeat(40)}`, TOKEN)).toBe(false);
    expect(bearerTokenMatches(null, TOKEN)).toBe(false);
    expect(bearerTokenMatches(TOKEN, TOKEN)).toBe(false);
    expect(bearerTokenMatches(`Bearer ${TOKEN} extra`, TOKEN)).toBe(false);
  });

  it('is disabled when the token is unset or too short', () => {
    expect(bearerTokenMatches('Bearer ', undefined)).toBe(false);
    expect(bearerTokenMatches('Bearer short', 'short')).toBe(false);
    expect(bearerTokenMatches('Bearer ', '')).toBe(false);
  });
});
