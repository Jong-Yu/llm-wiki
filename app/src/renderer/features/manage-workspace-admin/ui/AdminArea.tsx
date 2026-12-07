import type { JSX, ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router';
import { PlusIcon, RefreshCwIcon, ShieldIcon } from 'lucide-react';
import { ADMIN_PERMISSIONS } from '@contracts/admin.contract';
import type { AdminOverview } from '@contracts/admin.contract';
import { HeaderActions } from '@renderer/shared/lib/headerActions';
import {
  Badge,
  Button,
  EmptyState,
  ErrorState,
  LoadingRows,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '@renderer/shared/ui/kit';
import { useAdminOverview } from '../model/useAdminOverview';
import { permissionLabel, shortTime } from '../model/permissions';
import { AdminHistory } from './AdminHistory';
import {
  BackLink,
  MembershipEditor,
  NewWorkspaceForm,
  RenameWorkspace,
} from './AdminForms';

type User = AdminOverview['users'][number];
type Workspace = AdminOverview['tenants'][number];
type Tab = 'workspaces' | 'users' | 'waiting' | 'history';

const TABS: readonly Tab[] = ['workspaces', 'users', 'waiting', 'history'];

/** 주소의 값이 알려진 탭인지 확인합니다. */
function isTab(value: string | null): value is Tab {
  return TABS.some((tab: Tab): boolean => tab === value);
}

/** 소속 없는 사람(배정 대기)입니다. 요청을 보낸 사람이 먼저, 오래 기다린 순서입니다. */
function waitingUsers(overview: AdminOverview): User[] {
  return overview.users
    .filter((user: User): boolean => Object.keys(user.memberships).length === 0)
    .sort((left: User, right: User): number => {
      const a = left.request?.requested_at ?? '9';
      const b = right.request?.requested_at ?? '9';
      return a.localeCompare(b);
    });
}

/** 권한 목록을 작은 표시로 보입니다. */
function PermissionBadges({
  permissions,
}: {
  permissions: readonly string[];
}): JSX.Element {
  // 아홉 가지를 모두 가졌으면 한 표시로 줄여 행이 길어지지 않게 합니다.
  if (
    ADMIN_PERMISSIONS.every((item: string): boolean =>
      permissions.includes(item),
    )
  )
    return <Badge variant="soft">모든 권한</Badge>;
  return (
    <span className="flex flex-wrap gap-1">
      {permissions.map((permission: string): JSX.Element => (
        <Badge
          key={permission}
          variant={permission === 'read' ? 'neutral' : 'soft'}
        >
          {permissionLabel(permission)}
        </Badge>
      ))}
    </span>
  );
}

/**
 * 관리자 영역(D-176). 관리자 표시가 있는 계정만 서버가 답합니다.
 * 주소의 search로 목록·공간 상세·사람 상세·소속 편집·새 공간을 오갑니다.
 */
export function AdminArea(): JSX.Element {
  const [params] = useSearchParams();
  const admin = useAdminOverview();
  const { overview } = admin;
  if (!overview) {
    if (admin.error)
      return (
        <ErrorState
          title={
            admin.error.status === 403
              ? '관리자만 열 수 있습니다'
              : '관리 정보를 불러오지 못했습니다'
          }
          description={
            admin.error.status === 403
              ? '관리자 표시가 있는 계정으로 로그인해 주세요. 관리자는 서버 운영자가 정합니다.'
              : admin.error.message
          }
          onRetry={admin.error.status === 403 ? undefined : admin.reload}
          icon={admin.error.status === 403 ? ShieldIcon : undefined}
          className="m-4"
        />
      );
    return <LoadingRows rows={4} className="m-4" />;
  }
  const workspaceId = params.get('workspace');
  const userId = params.get('user');
  const workspace =
    overview.tenants.find(
      (item: Workspace): boolean => item.id === workspaceId,
    ) ?? null;
  const user =
    overview.users.find((item: User): boolean => item.id === userId) ?? null;
  const reloadButton = (
    <Button
      size="icon"
      variant="outline"
      aria-label="새로고침"
      title="새로고침"
      disabled={admin.loading}
      onClick={admin.reload}
    >
      <RefreshCwIcon className={admin.loading ? 'animate-spin' : undefined} />
    </Button>
  );
  const frame = (children: ReactNode): JSX.Element => (
    <div
      className="mx-auto grid w-full max-w-page content-start gap-4 p-4"
      data-admin-area
    >
      {admin.error ? (
        <p role="alert" className="m-0 text-sm text-destructive">
          {admin.error.message}
        </p>
      ) : null}
      {children}
    </div>
  );
  if (params.get('new') === 'workspace')
    return frame(
      <NewWorkspaceForm overview={overview} onReload={admin.reload} />,
    );
  if (workspaceId && params.has('member')) {
    const member = params.get('member');
    const fixedUser =
      overview.users.find((item: User): boolean => item.id === member) ?? null;
    const back = `/admin?workspace=${encodeURIComponent(workspaceId)}`;
    if (!workspace)
      return frame(<Missing what="공간" to="/admin?tab=workspaces" />);
    return frame(
      <MembershipEditor
        key={`${workspaceId}:${member ?? ''}`}
        overview={overview}
        fixedWorkspace={workspace}
        fixedUser={fixedUser}
        backTo={back}
        backLabel={workspace.display_name}
        onReload={admin.reload}
      />,
    );
  }
  if (userId && params.has('assign')) {
    const assign = params.get('assign');
    const fixedWorkspace =
      overview.tenants.find((item: Workspace): boolean => item.id === assign) ??
      null;
    if (!user) return frame(<Missing what="사람" to="/admin?tab=users" />);
    const from = params.get('from') === 'waiting';
    return frame(
      <MembershipEditor
        key={`${userId}:${assign ?? ''}`}
        overview={overview}
        fixedWorkspace={fixedWorkspace}
        fixedUser={user}
        backTo={
          from
            ? '/admin?tab=waiting'
            : `/admin?user=${encodeURIComponent(userId)}`
        }
        backLabel={from ? '배정 대기' : user.display_name}
        onReload={admin.reload}
      />,
    );
  }
  if (workspaceId)
    return frame(
      workspace ? (
        <WorkspaceDetail
          overview={overview}
          workspace={workspace}
          reloadButton={reloadButton}
          onReload={admin.reload}
        />
      ) : (
        <Missing what="공간" to="/admin?tab=workspaces" />
      ),
    );
  if (userId)
    return frame(
      user ? (
        <UserDetail
          overview={overview}
          user={user}
          reloadButton={reloadButton}
        />
      ) : (
        <Missing what="사람" to="/admin?tab=users" />
      ),
    );
  return frame(<AdminLists overview={overview} reloadButton={reloadButton} />);
}

type MissingProps = { what: string; to: string };

/** 주소의 대상이 지금 목록에 없을 때입니다(다른 관리자가 바꿨거나 잘못된 주소). */
function Missing({ what, to }: MissingProps): JSX.Element {
  return (
    <EmptyState
      title={`${what}을(를) 찾을 수 없습니다`}
      description="새로 불러온 목록에 없습니다. 목록에서 다시 골라 주세요."
    >
      <Button
        variant="outline"
        className="no-underline hover:no-underline text-foreground"
        asChild
      >
        <Link to={to}>목록으로</Link>
      </Button>
    </EmptyState>
  );
}

type AdminListsProps = { overview: AdminOverview; reloadButton: JSX.Element };

/** 공간·사용자·배정 대기·변경 기록 네 목록입니다. */
function AdminLists({ overview, reloadButton }: AdminListsProps): JSX.Element {
  const [params, setParams] = useSearchParams();
  const raw = params.get('tab');
  const tab: Tab = isTab(raw) ? raw : 'workspaces';
  const waiting = waitingUsers(overview);
  const requested = waiting.filter(
    (user: User): boolean => user.request !== null,
  );
  return (
    <Tabs
      value={tab}
      onValueChange={(next: string): void => {
        setParams({ tab: next }, { replace: true });
      }}
      className="grid gap-4"
    >
      <div className="flex flex-wrap items-center gap-2">
        <TabsList variant="pill">
          <TabsTrigger value="workspaces">
            공간 {overview.tenants.length}
          </TabsTrigger>
          <TabsTrigger value="users">
            사용자 {overview.users.length}
          </TabsTrigger>
          <TabsTrigger value="waiting">
            배정 대기 {waiting.length}
            {requested.length > 0 ? (
              <Badge
                variant="warning"
                aria-label={`요청 ${requested.length}건`}
              >
                요청 {requested.length}
              </Badge>
            ) : null}
          </TabsTrigger>
          <TabsTrigger value="history">변경 기록</TabsTrigger>
        </TabsList>
        <span className="ml-auto flex gap-2">
          {reloadButton}
          {tab === 'workspaces' ? (
            <HeaderActions>
              <Button className="no-underline hover:no-underline" asChild>
                <Link to="/admin?new=workspace">
                  <PlusIcon />새 공간
                </Link>
              </Button>
            </HeaderActions>
          ) : null}
        </span>
      </div>
      <TabsContent className="mt-0" value="workspaces">
        {overview.tenants.length === 0 ? (
          <EmptyState
            title="공간이 없습니다"
            description="새 공간을 만들고 사람을 넣어 주세요."
          />
        ) : (
          <Table aria-label="공간 목록">
            <TableHeader>
              <TableRow>
                <TableHead>이름</TableHead>
                <TableHead>ID</TableHead>
                <TableHead className="text-right">사람</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {overview.tenants.map((workspace: Workspace): JSX.Element => (
                <TableRow key={workspace.id}>
                  <TableCell>
                    <Link
                      to={`/admin?workspace=${encodeURIComponent(workspace.id)}`}
                      className="font-medium text-primary hover:underline"
                    >
                      {workspace.display_name}
                    </Link>
                  </TableCell>
                  <TableCell className="text-muted-foreground">
                    {workspace.id}
                  </TableCell>
                  <TableCell className="text-right">
                    {workspace.member_count}명
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </TabsContent>
      <TabsContent className="mt-0" value="users">
        {overview.users.length === 0 ? (
          <EmptyState title="가입한 사람이 없습니다" />
        ) : (
          <Table aria-label="사용자 목록">
            <TableHeader>
              <TableRow>
                <TableHead>이름</TableHead>
                <TableHead>소속 공간</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {overview.users.map((user: User): JSX.Element => (
                <TableRow key={user.id}>
                  <TableCell>
                    <span className="flex items-center gap-2">
                      <Link
                        to={`/admin?user=${encodeURIComponent(user.id)}`}
                        className="font-medium text-primary hover:underline"
                      >
                        {user.display_name}
                      </Link>
                      {user.admin ? <Badge variant="info">관리자</Badge> : null}
                    </span>
                  </TableCell>
                  <TableCell>
                    {Object.keys(user.memberships).length === 0 ? (
                      <Badge variant="warning">배정 대기</Badge>
                    ) : (
                      <span className="text-sm">
                        {Object.keys(user.memberships)
                          .map(
                            (id: string): string =>
                              overview.tenants.find(
                                (item: Workspace): boolean => item.id === id,
                              )?.display_name ?? id,
                          )
                          .join(', ')}
                      </span>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </TabsContent>
      <TabsContent className="mt-0" value="waiting">
        {waiting.length === 0 ? (
          <EmptyState
            title="배정을 기다리는 사람이 없습니다"
            description="새로 가입한 사람은 공간에 넣기 전까지 여기에 보입니다."
          />
        ) : (
          <Table aria-label="배정 대기 목록">
            <TableHeader>
              <TableRow>
                <TableHead>이름</TableHead>
                <TableHead>요청</TableHead>
                <TableHead className="w-0" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {waiting.map((user: User): JSX.Element => (
                <TableRow key={user.id}>
                  <TableCell className="font-medium">
                    {user.display_name}
                  </TableCell>
                  <TableCell>
                    {user.request ? (
                      <span className="grid gap-0.5 text-sm">
                        <span>
                          {shortTime(user.request.requested_at)}에 요청
                          {user.request.count > 1
                            ? ` · 다시 알림 ${user.request.count - 1}번(마지막 ${shortTime(user.request.notified_at)})`
                            : ''}
                        </span>
                        {user.request.note ? (
                          <span className="text-xs text-muted-foreground">
                            “{user.request.note}”
                          </span>
                        ) : null}
                      </span>
                    ) : (
                      <span className="text-sm text-muted-foreground">
                        요청 없음
                      </span>
                    )}
                  </TableCell>
                  <TableCell>
                    <Button
                      size="sm"
                      className="no-underline hover:no-underline"
                      asChild
                    >
                      <Link
                        to={`/admin?user=${encodeURIComponent(user.id)}&assign=&from=waiting`}
                      >
                        공간에 넣기
                      </Link>
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </TabsContent>
      <TabsContent className="mt-0" value="history">
        <AdminHistory overview={overview} />
      </TabsContent>
    </Tabs>
  );
}

type WorkspaceDetailProps = {
  overview: AdminOverview;
  workspace: Workspace;
  reloadButton: JSX.Element;
  onReload: () => void;
};

/** 공간 하나: 이름 바꾸기, 사람과 권한, 이 공간의 변경 기록입니다. */
function WorkspaceDetail({
  overview,
  workspace,
  reloadButton,
  onReload,
}: WorkspaceDetailProps): JSX.Element {
  const members = overview.users.filter(
    (user: User): boolean => user.memberships[workspace.id] !== undefined,
  );
  const base = `/admin?workspace=${encodeURIComponent(workspace.id)}`;
  return (
    <section className="grid gap-5" aria-label={workspace.display_name}>
      <BackLink to="/admin?tab=workspaces" label="공간 목록" />
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="m-0 text-lg font-semibold">{workspace.display_name}</h2>
        <span className="text-sm text-muted-foreground">{workspace.id}</span>
        <span className="ml-auto flex gap-2">{reloadButton}</span>
      </div>
      <RenameWorkspace
        key={workspace.display_name}
        overview={overview}
        workspace={workspace}
        onReload={onReload}
      />
      <div className="grid gap-2">
        <div className="flex items-center gap-2">
          <h3 className="m-0 text-base font-semibold">
            사람 {members.length}명
          </h3>
          <Button
            size="sm"
            className="no-underline hover:no-underline ml-auto"
            asChild
          >
            <Link to={`${base}&member=`}>
              <PlusIcon />
              사람 넣기
            </Link>
          </Button>
        </div>
        {members.length === 0 ? (
          <EmptyState title="아직 이 공간에 사람이 없습니다" />
        ) : (
          <Table aria-label="공간의 사람">
            <TableHeader>
              <TableRow>
                <TableHead>이름</TableHead>
                <TableHead>권한</TableHead>
                <TableHead className="w-0" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {members.map((user: User): JSX.Element => (
                <TableRow key={user.id}>
                  <TableCell>
                    <Link
                      to={`/admin?user=${encodeURIComponent(user.id)}`}
                      className="font-medium text-primary hover:underline"
                    >
                      {user.display_name}
                    </Link>
                  </TableCell>
                  <TableCell>
                    <PermissionBadges
                      permissions={
                        user.memberships[workspace.id]?.permissions ?? []
                      }
                    />
                  </TableCell>
                  <TableCell>
                    <Button
                      size="sm"
                      variant="outline"
                      className="no-underline hover:no-underline text-foreground"
                      asChild
                    >
                      <Link
                        to={`${base}&member=${encodeURIComponent(user.id)}`}
                        aria-label={`${user.display_name} 권한 바꾸기`}
                      >
                        권한 바꾸기
                      </Link>
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </div>
      <div className="grid gap-2">
        <h3 className="m-0 text-base font-semibold">이 공간의 변경 기록</h3>
        <AdminHistory overview={overview} workspaceId={workspace.id} />
      </div>
    </section>
  );
}

type UserDetailProps = {
  overview: AdminOverview;
  user: User;
  reloadButton: JSX.Element;
};

/** 사람 하나: 소속 공간과 권한, 이 사람의 변경 기록입니다. */
function UserDetail({
  overview,
  user,
  reloadButton,
}: UserDetailProps): JSX.Element {
  const base = `/admin?user=${encodeURIComponent(user.id)}`;
  const memberships = Object.entries(user.memberships);
  return (
    <section className="grid gap-5" aria-label={user.display_name}>
      <BackLink to="/admin?tab=users" label="사용자 목록" />
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="m-0 text-lg font-semibold">{user.display_name}</h2>
        {user.admin ? <Badge variant="info">관리자</Badge> : null}
        <span className="ml-auto flex gap-2">{reloadButton}</span>
      </div>
      {user.request ? (
        <p className="m-0 text-sm">
          {shortTime(user.request.requested_at)}에 배정을 요청했습니다
          {user.request.note ? ` · “${user.request.note}”` : ''}
        </p>
      ) : null}
      <div className="grid gap-2">
        <div className="flex items-center gap-2">
          <h3 className="m-0 text-base font-semibold">
            소속 공간 {memberships.length}곳
          </h3>
          <Button
            size="sm"
            className="no-underline hover:no-underline ml-auto"
            asChild
          >
            <Link to={`${base}&assign=`}>
              <PlusIcon />
              공간에 넣기
            </Link>
          </Button>
        </div>
        {memberships.length === 0 ? (
          <EmptyState
            title="소속 공간이 없습니다"
            description="공간에 넣기 전까지 이 사람은 배정 대기 화면에 머뭅니다."
          />
        ) : (
          <Table aria-label="소속 공간">
            <TableHeader>
              <TableRow>
                <TableHead>공간</TableHead>
                <TableHead>권한</TableHead>
                <TableHead className="w-0" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {memberships.map(
                ([id, membership]: [
                  string,
                  User['memberships'][string],
                ]): JSX.Element => {
                  const name =
                    overview.tenants.find(
                      (item: Workspace): boolean => item.id === id,
                    )?.display_name ?? id;
                  return (
                    <TableRow key={id}>
                      <TableCell>
                        <span className="flex items-center gap-2">
                          <Link
                            to={`/admin?workspace=${encodeURIComponent(id)}`}
                            className="font-medium text-primary hover:underline"
                          >
                            {name}
                          </Link>
                          {user.default_tenant === id ? (
                            <Badge variant="outline">기본</Badge>
                          ) : null}
                        </span>
                      </TableCell>
                      <TableCell>
                        <PermissionBadges
                          permissions={membership.permissions}
                        />
                      </TableCell>
                      <TableCell>
                        <Button
                          size="sm"
                          variant="outline"
                          className="no-underline hover:no-underline text-foreground"
                          asChild
                        >
                          <Link
                            to={`${base}&assign=${encodeURIComponent(id)}`}
                            aria-label={`${name} 권한 바꾸기`}
                          >
                            권한 바꾸기
                          </Link>
                        </Button>
                      </TableCell>
                    </TableRow>
                  );
                },
              )}
            </TableBody>
          </Table>
        )}
      </div>
      <div className="grid gap-2">
        <h3 className="m-0 text-base font-semibold">이 사람의 변경 기록</h3>
        <AdminHistory overview={overview} userId={user.id} />
      </div>
    </section>
  );
}
