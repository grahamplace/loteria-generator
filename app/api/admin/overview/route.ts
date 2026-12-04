import { NextRequest, NextResponse } from 'next/server';
import { getAdminSession } from '@/lib/admin';
import { getAdminStats, getOpenCardErrors, getRecentSignups } from '@/lib/admin-overview';

/**
 * GET /api/admin/overview?errors=50 - the /admin overview as JSON: totals, open
 * (undismissed) card errors across every board, and recent signups.
 */
export async function GET(request: NextRequest) {
  if (!(await getAdminSession())) {
    return new NextResponse('Not found', { status: 404 });
  }
  const errorsLimit = Math.min(
    Math.max(Number(request.nextUrl.searchParams.get('errors')) || 50, 1),
    200
  );
  const [stats, openErrors, recentSignups] = await Promise.all([
    getAdminStats(),
    getOpenCardErrors(errorsLimit),
    getRecentSignups(),
  ]);
  return NextResponse.json({ stats, openErrors, recentSignups });
}
