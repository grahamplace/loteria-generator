import Image from 'next/image';
import { db, user, boards, account, userProfiles } from '@/db';
import { eq, desc, sql } from 'drizzle-orm';
import { notFound } from 'next/navigation';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { AdminBreadcrumb } from '../../components/admin-breadcrumb';
import Link from 'next/link';
import { getGenerationLimit } from '@/db/schema';
import { describeBoardPayment } from '@/lib/admin-metrics';
import { ExportedCell } from '../../components/board-list';
import { BanUserButton } from '../../components/ban-user-button';
import { isAdminEmail } from '@/lib/admin';

async function getUser(id: string) {
  const result = await db.query.user.findFirst({
    where: eq(user.id, id),
  });
  return result ?? null;
}

async function getProfileFlags(userId: string) {
  const row = await db.query.userProfiles.findFirst({
    where: eq(userProfiles.id, userId),
    columns: { openaiBlockedAt: true, bannedAt: true },
  });
  return { openaiBlockedAt: row?.openaiBlockedAt ?? null, bannedAt: row?.bannedAt ?? null };
}

async function getUserAccounts(userId: string) {
  return db
    .select({ providerId: account.providerId })
    .from(account)
    .where(eq(account.userId, userId));
}

async function getUserBoards(userId: string) {
  const result = await db
    .select({
      id: boards.id,
      name: boards.name,
      isUnlocked: boards.isUnlocked,
      stripePaymentId: boards.stripePaymentId,
      amountPaidCents: boards.amountPaidCents,
      amountDiscountCents: boards.amountDiscountCents,
      amountRefundedCents: boards.amountRefundedCents,
      currency: boards.currency,
      promotionCode: boards.promotionCode,
      exportCount: sql<number>`(select count(*) from board_exports e where e.board_id = "boards"."id" and e.source <> 'admin')`,
      imageGenerationsUsed: boards.imageGenerationsUsed,
      generationLimitOverride: boards.generationLimitOverride,
      createdAt: boards.createdAt,
      updatedAt: boards.updatedAt,
      cardCount: sql<number>`(select count(*) from cards where cards.board_id = "boards"."id")`.as(
        'card_count'
      ),
    })
    .from(boards)
    .where(eq(boards.userId, userId))
    .orderBy(desc(boards.updatedAt));

  return result.map((b) => ({
    ...b,
    cardCount: Number(b.cardCount),
    exportCount: Number(b.exportCount),
    payment: describeBoardPayment(b),
  }));
}

export default async function AdminUserDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [userData, accounts, userBoards, { openaiBlockedAt, bannedAt }] = await Promise.all([
    getUser(id),
    getUserAccounts(id),
    getUserBoards(id),
    getProfileFlags(id),
  ]);

  if (!userData) {
    notFound();
  }

  const providers = accounts.map((a) => a.providerId);

  return (
    <div className="space-y-6">
      <AdminBreadcrumb
        items={[{ label: 'Users', href: '/admin/users' }, { label: userData.email }]}
      />

      {/* User info header */}
      <Card>
        <CardHeader>
          <CardTitle className="text-sm font-medium">User Info</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2 text-sm">
          <div className="flex flex-wrap items-center gap-3">
            {userData.image && (
              <Image
                src={userData.image}
                alt=""
                width={40}
                height={40}
                // Already CDN-cached and pre-sized — see dashboard avatar.
                unoptimized
                referrerPolicy="no-referrer"
                className="h-10 w-10 rounded-full"
              />
            )}
            <div>
              <p className="font-medium">{userData.name}</p>
              <p className="text-muted-foreground">{userData.email}</p>
            </div>
            {openaiBlockedAt && (
              <Badge variant="destructive">
                Blocked by OpenAI {openaiBlockedAt.toLocaleDateString()}
              </Badge>
            )}
            {bannedAt && (
              <Badge variant="destructive">Banned {bannedAt.toLocaleDateString()}</Badge>
            )}
            {!isAdminEmail(userData.email) && (
              <div className="ml-auto">
                <BanUserButton userId={userData.id} banned={bannedAt != null} />
              </div>
            )}
          </div>
          <div className="grid grid-cols-1 gap-4 pt-2 sm:grid-cols-3">
            <div>
              <p className="text-xs text-muted-foreground">Joined</p>
              <p>{userData.createdAt.toLocaleDateString()}</p>
            </div>
            <div>
              <p className="text-xs text-muted-foreground">Auth Providers</p>
              <div className="flex flex-wrap gap-1">
                {providers.map((p) => (
                  <Badge key={p} variant="secondary">
                    {p}
                  </Badge>
                ))}
              </div>
            </div>
            <div className="min-w-0">
              <p className="text-xs text-muted-foreground">User ID</p>
              <p className="break-all font-mono text-xs">{userData.id}</p>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Boards list */}
      <div>
        <h3 className="mb-3 text-sm font-semibold">Boards ({userBoards.length})</h3>
        {userBoards.length === 0 ? (
          <p className="text-sm text-muted-foreground">No boards</p>
        ) : (
          <div className="-mx-4 overflow-x-auto px-4 md:-mx-6 md:px-6">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead>Cards</TableHead>
                  <TableHead>Generations</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Paid</TableHead>
                  <TableHead>Exported</TableHead>
                  <TableHead>Updated</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {userBoards.map((board) => {
                  const genLimit = getGenerationLimit(board);
                  return (
                    <TableRow key={board.id}>
                      <TableCell className="whitespace-nowrap">
                        <Link
                          href={`/admin/boards/${board.id}`}
                          className="text-sm hover:underline"
                        >
                          {board.name}
                        </Link>
                      </TableCell>
                      <TableCell className="text-sm tabular-nums">{board.cardCount}</TableCell>
                      <TableCell className="whitespace-nowrap text-sm tabular-nums">
                        {board.imageGenerationsUsed}/{genLimit}
                      </TableCell>
                      <TableCell>
                        {board.isUnlocked ? (
                          <Badge variant="default">Unlocked</Badge>
                        ) : (
                          <Badge variant="secondary">Free</Badge>
                        )}
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-xs tabular-nums">
                        {board.payment ?? <span className="text-muted-foreground">—</span>}
                      </TableCell>
                      <ExportedCell count={board.exportCount} />
                      <TableCell className="whitespace-nowrap text-sm text-muted-foreground">
                        {board.updatedAt.toLocaleDateString()}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        )}
      </div>
    </div>
  );
}
