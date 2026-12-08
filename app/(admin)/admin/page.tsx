import { getAdminStats, getOpenCardErrors, getRecentSignups } from '@/lib/admin-overview';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import Link from 'next/link';
import { Badge } from '@/components/ui/badge';
import { parseMetricsRange } from '@/lib/admin-metrics';
import { DismissErrorButton } from './components/dismiss-error-button';
import { MetricsSections } from './components/metrics-sections';

export default async function AdminOverview({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const range = parseMetricsRange((await searchParams).range);
  const [stats, recentErrors, recentSignups] = await Promise.all([
    getAdminStats(),
    getOpenCardErrors(),
    getRecentSignups(),
  ]);

  return (
    <div className="space-y-6">
      <h2 className="text-lg font-semibold">Overview</h2>

      {/* Stats cards */}
      <div className="grid grid-cols-2 gap-3 sm:gap-4 md:grid-cols-4">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">Users</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-2xl font-bold">{stats.users}</p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">Boards</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-2xl font-bold">{stats.boards}</p>
            <p className="text-xs text-muted-foreground">{stats.unlockedBoards} unlocked</p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">Cards</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-2xl font-bold">{stats.cards}</p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">Errors</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-2xl font-bold text-destructive">{stats.errors}</p>
            {stats.dismissedErrors > 0 && (
              <p className="text-xs text-muted-foreground">{stats.dismissedErrors} dismissed</p>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Recent errors */}
      <Card>
        <CardHeader>
          <CardTitle className="text-sm font-medium">Recent Errors</CardTitle>
        </CardHeader>
        <CardContent>
          {recentErrors.length === 0 ? (
            <p className="text-sm text-muted-foreground">No errors</p>
          ) : (
            <div className="-mx-6 overflow-x-auto px-6">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>User</TableHead>
                    <TableHead>Board</TableHead>
                    <TableHead>Card</TableHead>
                    <TableHead>Error</TableHead>
                    <TableHead>Time</TableHead>
                    <TableHead>
                      <span className="sr-only">Actions</span>
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {recentErrors.map((error) => (
                    <TableRow key={error.cardId}>
                      <TableCell className="whitespace-nowrap text-xs">{error.userEmail}</TableCell>
                      <TableCell className="whitespace-nowrap">
                        <Link
                          href={`/admin/boards/${error.boardId}`}
                          className="text-xs hover:underline"
                        >
                          {error.boardName}
                        </Link>
                      </TableCell>
                      <TableCell>
                        <Link
                          href={`/admin/cards/${error.cardId}`}
                          className="text-xs hover:underline"
                        >
                          #{error.cardNumber}
                        </Link>
                      </TableCell>
                      <TableCell className="max-w-xs truncate text-xs text-destructive">
                        {error.errorMessage || 'Unknown error'}
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-xs text-muted-foreground">
                        {error.cardCreatedAt.toLocaleDateString()}
                      </TableCell>
                      <TableCell className="w-0 py-0">
                        <DismissErrorButton cardId={error.cardId} cardNumber={error.cardNumber} />
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Recent signups */}
      <Card>
        <CardHeader>
          <CardTitle className="text-sm font-medium">Recent Signups</CardTitle>
        </CardHeader>
        <CardContent>
          {recentSignups.length === 0 ? (
            <p className="text-sm text-muted-foreground">No users yet</p>
          ) : (
            <div className="-mx-6 overflow-x-auto px-6">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Email</TableHead>
                    <TableHead>Name</TableHead>
                    <TableHead className="text-right">Boards</TableHead>
                    <TableHead>Latest board</TableHead>
                    <TableHead className="text-right">Cards</TableHead>
                    <TableHead>Paid</TableHead>
                    <TableHead>Joined</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {recentSignups.map((u) => (
                    <TableRow key={u.id}>
                      <TableCell className="whitespace-nowrap">
                        <Link href={`/admin/users/${u.id}`} className="text-xs hover:underline">
                          {u.email}
                        </Link>
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-xs">{u.name}</TableCell>
                      <TableCell className="text-right text-xs tabular-nums">
                        {u.boardCount}
                      </TableCell>
                      <TableCell className="max-w-48 truncate">
                        {u.latestBoard ? (
                          <Link
                            href={`/admin/boards/${u.latestBoard.id}`}
                            className="text-xs hover:underline"
                          >
                            {u.latestBoard.name}
                            {u.latestBoard.deleted && (
                              <span className="text-muted-foreground"> (deleted)</span>
                            )}
                          </Link>
                        ) : (
                          <span className="text-xs text-muted-foreground">—</span>
                        )}
                      </TableCell>
                      <TableCell className="text-right text-xs tabular-nums">
                        {u.latestBoard?.cardCount ?? '—'}
                      </TableCell>
                      <TableCell>
                        {u.paid ? (
                          <Badge variant="default">Paid</Badge>
                        ) : (
                          <span className="text-xs text-muted-foreground">Not paid</span>
                        )}
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-xs text-muted-foreground">
                        {u.createdAt.toLocaleDateString()}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      <MetricsSections range={range} />
    </div>
  );
}
