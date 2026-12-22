import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  PHONE_LINK_TTL_MS,
  createPhoneLinkToken,
  verifyPhoneLinkToken,
} from '@/lib/phone-upload/token';

const BOARD_ID = '3f2b8c1e-9a4d-4e6f-8b7a-0c1d2e3f4a5b';
const NOW = new Date('2026-12-21T12:00:00Z').getTime();

describe('phone link token', () => {
  beforeEach(() => {
    vi.stubEnv('BETTER_AUTH_SECRET', 'test-secret');
  });

  it('should round-trip the board id and expiry', () => {
    const { token, expiresAt } = createPhoneLinkToken(BOARD_ID, NOW);
    expect(verifyPhoneLinkToken(token, NOW)).toEqual({ boardId: BOARD_ID, expiresAt });
    expect(expiresAt.getTime()).toBe(NOW + PHONE_LINK_TTL_MS);
  });

  it('should fit a URL path segment, without a dot that would skip the proxy', () => {
    expect(createPhoneLinkToken(BOARD_ID, NOW).token).toMatch(/^[\w-]{48}$/);
  });

  it('should reject a token once it expires', () => {
    const { token } = createPhoneLinkToken(BOARD_ID, NOW);
    expect(verifyPhoneLinkToken(token, NOW + PHONE_LINK_TTL_MS - 1)).not.toBeNull();
    expect(verifyPhoneLinkToken(token, NOW + PHONE_LINK_TTL_MS)).toBeNull();
  });

  it.each([0, 16, 35])('should reject a token with byte %i changed', (index) => {
    const bytes = Buffer.from(createPhoneLinkToken(BOARD_ID, NOW).token, 'base64url');
    bytes[index] ^= 1;
    expect(verifyPhoneLinkToken(bytes.toString('base64url'), NOW)).toBeNull();
  });

  it('should reject a token signed with another secret', () => {
    const { token } = createPhoneLinkToken(BOARD_ID, NOW);
    vi.stubEnv('BETTER_AUTH_SECRET', 'other-secret');
    expect(verifyPhoneLinkToken(token, NOW)).toBeNull();
  });

  it('should refuse to sign or verify in production without a secret', () => {
    const { token } = createPhoneLinkToken(BOARD_ID, NOW);
    vi.stubEnv('BETTER_AUTH_SECRET', '');
    expect(() => createPhoneLinkToken(BOARD_ID, NOW)).not.toThrow();
    vi.stubEnv('NODE_ENV', 'production');
    expect(() => createPhoneLinkToken(BOARD_ID, NOW)).toThrow('BETTER_AUTH_SECRET is not set');
    expect(() => verifyPhoneLinkToken(token, NOW)).toThrow('BETTER_AUTH_SECRET is not set');
  });

  it.each([undefined, '', 'nope', 'a'.repeat(500)])('should reject malformed token %s', (token) => {
    expect(verifyPhoneLinkToken(token, NOW)).toBeNull();
  });
});
