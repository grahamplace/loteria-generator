import { NextResponse } from 'next/server';
import { getAdminSession } from '@/lib/admin';
import { getAdminBoardList } from '@/lib/admin-boards';

/** GET /api/admin/boards - every board with cards, all users (same list as /admin/boards). */
export async function GET() {
  if (!(await getAdminSession())) {
    return new NextResponse('Not found', { status: 404 });
  }
  return NextResponse.json({ boards: await getAdminBoardList() });
}
