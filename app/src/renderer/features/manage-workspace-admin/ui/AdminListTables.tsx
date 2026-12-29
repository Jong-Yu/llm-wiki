import type { JSX } from 'react';
import { useNavigate } from 'react-router';
import { EllipsisIcon, PencilIcon, PlusIcon, UserPlusIcon } from 'lucide-react';
import type { AdminOverview } from '@contracts/admin.contract';
import {
  Badge,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  EmptyState,
  NoResults,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@renderer/shared/ui/kit';
import { adminUserPath, adminWorkspacePath } from '../model/adminPaths';
import { displayNames, shortTime } from '../model/permissions';
import { PersonMark, RowTitle, WorkspaceMark } from './AdminParts';

type User = AdminOverview['users'][number];
type Workspace = AdminOverview['tenants'][number];
type ListTableProps = {
  query: string;
  /** 찾는 말을 지웁니다. */
  onClear: () => void;
};

/** 이름·ID에 찾는 말이 들어 있는지 봅니다(대소문자 무시). */
function matches(query: string, ...values: readonly string[]): boolean {
  const needle = query.trim().toLocaleLowerCase();
  return (
    needle === '' ||
    values.some((value: string): boolean =>
      value.toLocaleLowerCase().includes(needle),
    )
  );
}

/** 공간 목록입니다. */
export function WorkspaceTable({
  overview,
  query,
  onClear,
}: ListTableProps & { overview: AdminOverview }): JSX.Element {
  const navigate = useNavigate();
  const workspaces = overview.tenants.filter((item: Workspace): boolean =>
    matches(query, item.display_name, item.id),
  );
  if (overview.tenants.length === 0)
    return (
      <EmptyState
        title="공간이 없습니다"
        description="새 공간을 만들고 사람을 넣어 주세요."
      />
    );
  if (workspaces.length === 0)
    return <NoResults query={query.trim()} onClear={onClear} />;
  return (
    <Table aria-label="공간 목록">
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          <TableHead>공간 이름</TableHead>
          <TableHead className="w-56">사람</TableHead>
          <TableHead className="w-40">
            <span className="sr-only">행동</span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {workspaces.map((workspace: Workspace): JSX.Element => (
          <TableRow key={workspace.id}>
            <TableCell>
              <RowTitle
                media={<WorkspaceMark />}
                title={workspace.display_name}
                subtitle={`ID · ${workspace.id}`}
                onOpen={(): void =>
                  void navigate(adminWorkspacePath(workspace.id))
                }
              />
            </TableCell>
            <TableCell>
              {workspace.member_count === 0 ? (
                <Badge variant="warning">사람 없음</Badge>
              ) : (
                <Badge variant="neutral">{workspace.member_count}명</Badge>
              )}
            </TableCell>
            <TableCell>
              <div className="flex justify-end gap-1">
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={`${workspace.display_name} 열기`}
                  onClick={(): void =>
                    void navigate(adminWorkspacePath(workspace.id))
                  }
                >
                  열기
                </Button>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`${workspace.display_name} 더보기`}
                    >
                      <EllipsisIcon />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem
                      onSelect={(): void => {
                        void navigate(
                          `${adminWorkspacePath(workspace.id)}&member=`,
                        );
                      }}
                    >
                      <UserPlusIcon />
                      사람 넣기
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      onSelect={(): void => {
                        void navigate(
                          `${adminWorkspacePath(workspace.id)}&rename=1`,
                        );
                      }}
                    >
                      <PencilIcon />
                      이름 바꾸기
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

/** 사용자 목록입니다. */
export function UserTable({
  overview,
  query,
  onClear,
}: ListTableProps & { overview: AdminOverview }): JSX.Element {
  const navigate = useNavigate();
  const names = displayNames(overview.tenants);
  const users = overview.users.filter((item: User): boolean =>
    matches(query, item.display_name, item.id),
  );
  if (overview.users.length === 0)
    return <EmptyState title="가입한 사람이 없습니다" />;
  if (users.length === 0)
    return <NoResults query={query.trim()} onClear={onClear} />;
  return (
    <Table aria-label="사용자 목록">
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          <TableHead>이름</TableHead>
          <TableHead className="w-56">상태</TableHead>
          <TableHead className="w-40">
            <span className="sr-only">행동</span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {users.map((user: User): JSX.Element => {
          const ids = Object.keys(user.memberships);
          return (
            <TableRow key={user.id}>
              <TableCell>
                <RowTitle
                  media={<PersonMark name={user.display_name} />}
                  title={user.display_name}
                  subtitle={
                    ids.length === 0
                      ? '소속 공간 없음'
                      : ids
                          .map((id: string): string => names.get(id) ?? id)
                          .join(', ')
                  }
                  onOpen={(): void => void navigate(adminUserPath(user.id))}
                />
              </TableCell>
              <TableCell>
                <span className="flex flex-wrap gap-1">
                  {user.admin ? <Badge variant="info">관리자</Badge> : null}
                  {ids.length === 0 ? (
                    <Badge variant="warning">배정 대기</Badge>
                  ) : (
                    <Badge variant="success">공간 {ids.length}곳</Badge>
                  )}
                </span>
              </TableCell>
              <TableCell>
                <div className="flex justify-end gap-1">
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={`${user.display_name} 열기`}
                    onClick={(): void => void navigate(adminUserPath(user.id))}
                  >
                    열기
                  </Button>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`${user.display_name} 더보기`}
                      >
                        <EllipsisIcon />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem
                        onSelect={(): void => {
                          void navigate(`${adminUserPath(user.id)}&assign=`);
                        }}
                      >
                        <PlusIcon />
                        공간에 넣기
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}

/** 배정을 기다리는 사람 목록입니다. */
export function WaitingTable({
  waiting,
  query,
  onClear,
}: ListTableProps & { waiting: readonly User[] }): JSX.Element {
  const navigate = useNavigate();
  const waitingShown = waiting.filter((item: User): boolean =>
    matches(query, item.display_name, item.id, item.request?.note ?? ''),
  );
  if (waiting.length === 0)
    return (
      <EmptyState
        title="배정을 기다리는 사람이 없습니다"
        description="새로 가입한 사람은 공간에 넣기 전까지 여기에 보입니다."
      />
    );
  if (waitingShown.length === 0)
    return <NoResults query={query.trim()} onClear={onClear} />;
  return (
    <Table aria-label="배정 대기 목록">
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          <TableHead>이름</TableHead>
          <TableHead className="w-56">요청</TableHead>
          <TableHead className="w-40">
            <span className="sr-only">행동</span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {waitingShown.map((user: User): JSX.Element => (
          <TableRow key={user.id}>
            <TableCell>
              <RowTitle
                media={<PersonMark name={user.display_name} />}
                title={user.display_name}
                subtitle={
                  user.request
                    ? `${shortTime(user.request.requested_at)}에 요청${
                        user.request.count > 1
                          ? ` · 다시 알림 ${user.request.count - 1}번`
                          : ''
                      }${user.request.note ? ` · “${user.request.note}”` : ''}`
                    : '아직 요청하지 않았습니다'
                }
                onOpen={(): void => void navigate(adminUserPath(user.id))}
              />
            </TableCell>
            <TableCell>
              {user.request ? (
                <Badge variant="warning">요청함</Badge>
              ) : (
                <Badge variant="neutral">요청 없음</Badge>
              )}
            </TableCell>
            <TableCell>
              <div className="flex justify-end">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={(): void => {
                    void navigate(
                      `${adminUserPath(user.id)}&assign=&from=waiting`,
                    );
                  }}
                >
                  공간에 넣기
                </Button>
              </div>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
