import { getAdminBoardList } from '@/lib/admin-boards';
import { AdminBreadcrumb } from '../components/admin-breadcrumb';
import { AdminBulkUpload } from '../components/admin-bulk-upload';
import { BoardList } from '../components/board-list';

export default async function AdminBoardsPage() {
  const boardList = await getAdminBoardList();

  return (
    <div className="space-y-4">
      <AdminBreadcrumb items={[{ label: 'Boards' }]} />
      <AdminBulkUpload />
      <h2 className="text-lg font-semibold">Boards ({boardList.length})</h2>
      <BoardList boards={boardList} />
    </div>
  );
}
