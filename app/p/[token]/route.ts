import { NextRequest, NextResponse } from 'next/server';
import { PHONE_UPLOAD_COOKIE } from '@/lib/phone-upload/board';
import { verifyPhoneLinkToken } from '@/lib/phone-upload/token';

/**
 * GET /p/<token>?lang=es — where the desktop's QR code points. Moves the token
 * into an httpOnly cookie and redirects to a clean URL, so it never reaches the
 * address bar, analytics page views, or a referrer. A bad token clears any
 * earlier cookie, so the page says the code expired instead of quietly adding
 * photos to the last board this phone scanned.
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ token: string }> }
) {
  const { token } = await params;
  const grant = verifyPhoneLinkToken(token);
  const prefix = request.nextUrl.searchParams.get('lang') === 'es' ? '/es' : '';
  const response = NextResponse.redirect(new URL(`${prefix}/add-photos`, request.nextUrl.origin));
  response.headers.set('Cache-Control', 'no-store');
  response.headers.set('Referrer-Policy', 'no-referrer');
  response.headers.set('X-Robots-Tag', 'noindex');
  if (grant) {
    response.cookies.set(PHONE_UPLOAD_COOKIE, token, {
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      expires: grant.expiresAt,
      secure: process.env.NODE_ENV === 'production',
    });
  } else {
    response.cookies.delete(PHONE_UPLOAD_COOKIE);
  }
  return response;
}
