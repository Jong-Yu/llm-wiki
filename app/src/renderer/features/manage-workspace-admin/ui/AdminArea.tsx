import { useState } from 'react';
import type { ChangeEvent, JSX } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import {
  ArrowLeftIcon,
  EllipsisIcon,
  PencilIcon,
  PlusIcon,
  SearchIcon,
  ShieldIcon,
  UserPlusIcon,
} from 'lucide-react';
import type { AdminOverview } from '@contracts/admin.contract';
import { cn } from '@renderer/shared/lib/cn';
import { HeaderActions } from '@renderer/shared/lib/headerActions';
import {
  Badge,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  EmptyState,
  ErrorState,
  Input,
  LoadingRows,
  NoResults,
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
import { shortTime } from '../model/permissions';
import { AdminHistory } from './AdminHistory';
import { UserDetail, WorkspaceDetail } from './AdminDetails';
import {
  ChangeError,
  MembershipDialog,
  NewWorkspaceDialog,
  RenameWorkspaceDialog,
} from './AdminForms';
import {
  PersonMark,
  RefreshButton,
  RowTitle,
  WorkspaceMark,
} from './AdminParts';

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

type AdminAreaProps = {
  /** 앱 틀(머리글·위치 경로) 없이 배정 대기 화면에서 열렸을 때입니다. */
  standalone?: boolean;
};

/**
 * 관리자 영역(D-176). 관리자 표시가 있는 계정만 서버가 답합니다.
 * 주소의 search로 목록·공간 상세·사람 상세를 오가고, 소속 편집·새 공간·이름 바꾸기는 그 위에 창으로 엽니다.
 */
export function AdminArea({ standalone = false }: AdminAreaProps): JSX.Element {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const admin = useAdminOverview();
  const [created, setCreated] = useState<string | null>(null);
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
  const fromWaiting = params.get('from') === 'waiting';
  const workspace =
    overview.tenants.find(
      (item: Workspace): boolean => item.id === workspaceId,
    ) ?? null;
  const user =
    overview.users.find((item: User): boolean => item.id === userId) ?? null;
  const detailProps = {
    overview,
    loading: admin.loading,
    onReload: admin.reload,
  };

  // 바탕 화면: 공간 상세, 사람 상세, 또는 네 목록입니다.
  let page: JSX.Element;
  if (workspaceId)
    page = workspace ? (
      <WorkspaceDetail {...detailProps} workspace={workspace} />
    ) : (
      <Missing what="공간" to="/admin?tab=workspaces" />
    );
  else if (userId && !fromWaiting)
    page = user ? (
      <UserDetail {...detailProps} user={user} />
    ) : (
      <Missing what="사람" to="/admin?tab=users" />
    );
  else
    page = (
      <AdminLists
        overview={overview}
        loading={admin.loading}
        onReload={admin.reload}
        forcedTab={fromWaiting ? 'waiting' : null}
      />
    );

  // 바탕 위의 창입니다. 닫으면 바탕 화면 주소로 돌아갑니다.
  let dialog: JSX.Element | null = null;
  if (params.get('new') === 'workspace')
    dialog = (
      <NewWorkspaceDialog
        overview={overview}
        closeTo="/admin?tab=workspaces"
        onReload={admin.reload}
        onBackgroundCreated={setCreated}
      />
    );
  else if (workspace && params.has('rename'))
    dialog = (
      <RenameWorkspaceDialog
        key={workspace.id}
        overview={overview}
        workspace={workspace}
        closeTo={`/admin?workspace=${encodeURIComponent(workspace.id)}`}
        onReload={admin.reload}
      />
    );
  else if (workspace && params.has('member')) {
    const member = params.get('member');
    dialog = (
      <MembershipDialog
        key={`${workspace.id}:${member ?? ''}`}
        overview={overview}
        fixedWorkspace={workspace}
        fixedUser={
          overview.users.find((item: User): boolean => item.id === member) ??
          null
        }
        closeTo={`/admin?workspace=${encodeURIComponent(workspace.id)}`}
        onReload={admin.reload}
      />
    );
  } else if (user && params.has('assign')) {
    const assign = params.get('assign');
    dialog = (
      <MembershipDialog
        key={`${user.id}:${assign ?? ''}`}
        overview={overview}
        fixedWorkspace={
          overview.tenants.find(
            (item: Workspace): boolean => item.id === assign,
          ) ?? null
        }
        fixedUser={user}
        closeTo={
          fromWaiting
            ? '/admin?tab=waiting'
            : `/admin?user=${encodeURIComponent(user.id)}`
        }
        onReload={admin.reload}
      />
    );
  }

  const inDetail = Boolean(workspaceId) || Boolean(userId && !fromWaiting);
  return (
    <div
      // 앱 틀 안에서는 화면 칸이 페이지 여백을 넣습니다. 앱 틀 밖(단독)에서만 직접 둡니다.
      className={cn('grid content-start gap-4', standalone && 'p-6')}
      data-admin-area
    >
      {standalone && inDetail ? (
        // 앱 틀 밖에서는 머리글 위치 경로가 없으므로 목록으로 돌아가는 단추를 둡니다.
        <div className="mx-auto w-full max-w-page">
          <Button
            variant="ghost"
            size="sm"
            onClick={(): void => {
              void navigate(
                workspaceId ? '/admin?tab=workspaces' : '/admin?tab=users',
              );
            }}
          >
            <ArrowLeftIcon />
            관리자 목록
          </Button>
        </div>
      ) : null}
      {admin.historyMissing && (
        <ChangeError
          error={null}
          onAcknowledgeHistory={admin.acknowledgeHistory}
          onReload={admin.reload}
        />
      )}
      {created && (
        <div
          role="status"
          className="mx-auto flex w-full max-w-page items-center gap-2 text-sm"
        >
          <span>새 공간을 만들었습니다. {created}</span>
          <Button
            size="sm"
            variant="outline"
            onClick={(): void => setCreated(null)}
          >
            확인
          </Button>
        </div>
      )}
      {admin.error ? (
        <p
          role="alert"
          className="mx-auto m-0 w-full max-w-page text-sm text-destructive"
        >
          {admin.error.message}
        </p>
      ) : null}
      {page}
      {dialog}
    </div>
  );
}

type MissingProps = { what: string; to: string };

/** 주소의 대상이 지금 목록에 없을 때입니다(다른 관리자가 바꿨거나 잘못된 주소). */
function Missing({ what, to }: MissingProps): JSX.Element {
  const navigate = useNavigate();
  return (
    <EmptyState
      title={`${what}을(를) 찾을 수 없습니다`}
      description="새로 불러온 목록에 없습니다. 목록에서 다시 골라 주세요."
    >
      <Button
        variant="outline"
        onClick={(): void => {
          void navigate(to);
        }}
      >
        목록으로
      </Button>
    </EmptyState>
  );
}

type AdminListsProps = {
  overview: AdminOverview;
  loading: boolean;
  onReload: () => void;
  /** 배정 대기에서 연 창이 떠 있는 동안 그 탭을 그대로 보입니다. */
  forcedTab: Tab | null;
};

/** 공간·사용자·배정 대기·변경 기록 네 목록입니다. 문서 목록과 같은 탭·찾기·새로고침 줄을 씁니다. */
function AdminLists({
  overview,
  loading,
  onReload,
  forcedTab,
}: AdminListsProps): JSX.Element {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const [query, setQuery] = useState<string>('');
  const raw = params.get('tab');
  const tab: Tab = forcedTab ?? (isTab(raw) ? raw : 'workspaces');
  const waiting = waitingUsers(overview);
  const requested = waiting.filter(
    (user: User): boolean => user.request !== null,
  );
  const workspaceName = (id: string): string =>
    overview.tenants.find((item: Workspace): boolean => item.id === id)
      ?.display_name ?? id;
  const workspaces = overview.tenants.filter((item: Workspace): boolean =>
    matches(query, item.display_name, item.id),
  );
  const users = overview.users.filter((item: User): boolean =>
    matches(query, item.display_name, item.id),
  );
  const waitingShown = waiting.filter((item: User): boolean =>
    matches(query, item.display_name, item.id, item.request?.note ?? ''),
  );
  const openWorkspace = (id: string): void => {
    void navigate(`/admin?workspace=${encodeURIComponent(id)}`);
  };
  const openUser = (id: string): void => {
    void navigate(`/admin?user=${encodeURIComponent(id)}`);
  };
  const noMatch = (
    <NoResults query={query.trim()} onClear={(): void => setQuery('')} />
  );
  return (
    <section
      className="mx-auto grid w-full max-w-page gap-4"
      aria-label="관리자 목록"
    >
      <HeaderActions>
        <Button
          onClick={(): void => {
            void navigate('/admin?tab=workspaces&new=workspace');
          }}
        >
          <PlusIcon />새 공간
        </Button>
      </HeaderActions>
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
          {tab !== 'history' ? (
            <div className="relative ml-auto w-72">
              <SearchIcon className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                className="pl-9"
                aria-label="이름이나 ID로 찾기"
                placeholder="이름이나 ID로 찾기"
                value={query}
                maxLength={200}
                onChange={(event: ChangeEvent<HTMLInputElement>): void =>
                  setQuery(event.target.value)
                }
              />
            </div>
          ) : null}
          <span className={tab === 'history' ? 'ml-auto' : undefined}>
            <RefreshButton loading={loading} onClick={onReload} />
          </span>
        </div>
        <TabsContent className="mt-0" value="workspaces">
          {overview.tenants.length === 0 ? (
            <EmptyState
              title="공간이 없습니다"
              description="새 공간을 만들고 사람을 넣어 주세요."
            />
          ) : workspaces.length === 0 ? (
            noMatch
          ) : (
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
                        onOpen={(): void => openWorkspace(workspace.id)}
                      />
                    </TableCell>
                    <TableCell>
                      {workspace.member_count === 0 ? (
                        <Badge variant="warning">사람 없음</Badge>
                      ) : (
                        <Badge variant="neutral">
                          {workspace.member_count}명
                        </Badge>
                      )}
                    </TableCell>
                    <TableCell>
                      <div className="flex justify-end gap-1">
                        <Button
                          size="sm"
                          variant="ghost"
                          aria-label={`${workspace.display_name} 열기`}
                          onClick={(): void => openWorkspace(workspace.id)}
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
                                  `/admin?workspace=${encodeURIComponent(workspace.id)}&member=`,
                                );
                              }}
                            >
                              <UserPlusIcon />
                              사람 넣기
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              onSelect={(): void => {
                                void navigate(
                                  `/admin?workspace=${encodeURIComponent(workspace.id)}&rename=1`,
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
          )}
        </TabsContent>
        <TabsContent className="mt-0" value="users">
          {overview.users.length === 0 ? (
            <EmptyState title="가입한 사람이 없습니다" />
          ) : users.length === 0 ? (
            noMatch
          ) : (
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
                              : ids.map(workspaceName).join(', ')
                          }
                          onOpen={(): void => openUser(user.id)}
                        />
                      </TableCell>
                      <TableCell>
                        <span className="flex flex-wrap gap-1">
                          {user.admin ? (
                            <Badge variant="info">관리자</Badge>
                          ) : null}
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
                            onClick={(): void => openUser(user.id)}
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
                                  void navigate(
                                    `/admin?user=${encodeURIComponent(user.id)}&assign=`,
                                  );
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
          )}
        </TabsContent>
        <TabsContent className="mt-0" value="waiting">
          {waiting.length === 0 ? (
            <EmptyState
              title="배정을 기다리는 사람이 없습니다"
              description="새로 가입한 사람은 공간에 넣기 전까지 여기에 보입니다."
            />
          ) : waitingShown.length === 0 ? (
            noMatch
          ) : (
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
                        onOpen={(): void => openUser(user.id)}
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
                              `/admin?user=${encodeURIComponent(user.id)}&assign=&from=waiting`,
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
          )}
        </TabsContent>
        <TabsContent className="mt-0" value="history">
          <AdminHistory overview={overview} />
        </TabsContent>
      </Tabs>
    </section>
  );
}
