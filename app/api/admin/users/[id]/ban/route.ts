import { NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { db, user } from '@/db';
import { getAdminSession, isAdminEmail } from '@/lib/admin';
import { setUserBanned } from '@/lib/user-ban';

const bodySchema = z.object({ banned: z.boolean() });

/** Ban or unban a user. Banning signs them out everywhere and blocks sign-in. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await getAdminSession())) {
    return new NextResponse('Not found', { status: 404 });
  }

  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid request' }, { status: 400 });
  }

  const { id } = await params;
  const target = await db.query.user.findFirst({
    where: eq(user.id, id),
    columns: { id: true, email: true },
  });
  if (!target) return NextResponse.json({ error: 'User not found' }, { status: 404 });
  if (isAdminEmail(target.email)) {
    return NextResponse.json({ error: 'Can’t ban the admin account' }, { status: 400 });
  }

  const bannedAt = await setUserBanned(id, parsed.data.banned);
  return NextResponse.json({ bannedAt });
}
