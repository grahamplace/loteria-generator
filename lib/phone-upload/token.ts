import { createHmac, hkdfSync, timingSafeEqual } from 'node:crypto';

/** How long a scanned code keeps working. */
export const PHONE_LINK_TTL_MS = 30 * 60 * 1000;

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const BOARD_BYTES = 16;
const EXPIRY_BYTES = 4;
const SIGNATURE_BYTES = 16;
const TOKEN_BYTES = BOARD_BYTES + EXPIRY_BYTES + SIGNATURE_BYTES;

/**
 * A key of its own, so these signatures are never interchangeable with
 * better-auth's. Local development has no BETTER_AUTH_SECRET (better-auth falls
 * back to a built-in one there), so it gets a fixed secret; production throws.
 */
function signingKey(): Buffer {
  const secret =
    process.env.BETTER_AUTH_SECRET ||
    (process.env.NODE_ENV === 'production' ? undefined : 'local-development-only');
  if (!secret) throw new Error('BETTER_AUTH_SECRET is not set');
  return Buffer.from(hkdfSync('sha256', secret, '', 'phone-upload-link:v1', 32));
}

function sign(payload: Buffer): Buffer {
  return createHmac('sha256', signingKey()).update(payload).digest().subarray(0, SIGNATURE_BYTES);
}

/**
 * A signed, expiring grant to add photos to one board. Packed as bytes
 * (board id, expiry in seconds, signature) rather than JSON: a shorter URL
 * makes a coarser QR code, which phones scan faster off a screen.
 */
export function createPhoneLinkToken(
  boardId: string,
  now = Date.now()
): { token: string; expiresAt: Date } {
  if (!UUID.test(boardId)) throw new Error('Invalid board id');
  const expirySeconds = Math.floor((now + PHONE_LINK_TTL_MS) / 1000);
  const payload = Buffer.alloc(BOARD_BYTES + EXPIRY_BYTES);
  payload.write(boardId.replaceAll('-', ''), 'hex');
  payload.writeUInt32BE(expirySeconds, BOARD_BYTES);
  return {
    token: Buffer.concat([payload, sign(payload)]).toString('base64url'),
    expiresAt: new Date(expirySeconds * 1000),
  };
}

/** The board a token grants access to, or null if it is forged, malformed or expired. */
export function verifyPhoneLinkToken(
  token: string | undefined,
  now = Date.now()
): { boardId: string; expiresAt: Date } | null {
  if (!token) return null;
  const bytes = Buffer.from(token, 'base64url');
  if (bytes.length !== TOKEN_BYTES) return null;
  const payload = bytes.subarray(0, BOARD_BYTES + EXPIRY_BYTES);
  if (!timingSafeEqual(sign(payload), bytes.subarray(BOARD_BYTES + EXPIRY_BYTES))) return null;
  const expiresAt = new Date(payload.readUInt32BE(BOARD_BYTES) * 1000);
  if (expiresAt.getTime() <= now) return null;
  const hex = payload.toString('hex', 0, BOARD_BYTES);
  const boardId = hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
  return { boardId, expiresAt };
}
