import type { JSX, ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { PencilIcon, PlusIcon } from 'lucide-react';
import type { AdminOverview } from '@contracts/admin.contract';
import {
  adminUserTitleKey,
  adminWorkspaceTitleKey,
  useRouteTitle,
} from '@renderer/shared/lib/routeTitle';
import { HeaderActions } from '@renderer/shared/lib/headerActions';
import {
  Badge,
  Button,
  EmptyState,
  PageSection,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@renderer/shared/ui/kit';
import { shortTime } from '../model/permissions';
import { AdminHistory } from './AdminHistory';
import {
  PermissionBadges,
  PersonMark,
  RefreshButton,
  RowTitle,
  WorkspaceMark,
} from './AdminParts';

type User = AdminOverview['users'][number];
type Workspace = AdminOverview['tenants'][number];

type SummaryCardProps = {
  media: ReactNode;
  title: string;
  badges?: ReactNode;
  action?: ReactNode;
  facts: readonly { label: string; value: ReactNode }[];
};

/** 상세 맨 위의 대상 요약입니다. 설정의 계정 카드와 같은 테두리 카드입니다. */
function SummaryCard({
  media,
  title,
  badges,
  action,
  facts,
}: SummaryCardProps): JSX.Element {
  return (
    <div className="grid gap-4 rounded-lg border border-border p-4">
      <div className="flex flex-wrap items-center gap-3">
        {media}
        <h3 className="m-0 text-base font-semibold">{title}</h3>
        {badges}
        {action ? <span className="ml-auto">{action}</span> : null}
      </div>
      <dl className="m-0 grid grid-cols-[96px_minmax(0,1fr)] gap-x-4 gap-y-2 border-t border-border pt-4 text-sm">
        {facts.map((fact: { label: string; value: ReactNode }): JSX.Element => (
          <div key={fact.label} className="contents">
            <dt className="text-muted-foreground">{fact.label}</dt>
            <dd className="m-0 min-w-0">{fact.value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

type DetailProps = {
  overview: AdminOverview;
  loading: boolean;
  onReload: () => void;
};

type WorkspaceDetailProps = DetailProps & { workspace: Workspace };

/** 공간 하나: 공간 정보, 사람과 권한, 이 공간의 변경 기록입니다. 이름은 머리글 위치 경로에 보입니다. */
export function WorkspaceDetail({
  overview,
  workspace,
  loading,
  onReload,
}: WorkspaceDetailProps): JSX.Element {
  const navigate = useNavigate();
  useRouteTitle(adminWorkspaceTitleKey(workspace.id), workspace.display_name);
  const members = overview.users.filter(
    (user: User): boolean => user.memberships[workspace.id] !== undefined,
  );
  const base = `/admin?workspace=${encodeURIComponent(workspace.id)}`;
  const addMember = (): void => {
    void navigate(`${base}&member=`);
  };
  return (
    <div
      className="mx-auto grid w-full max-w-page"
      aria-label={workspace.display_name}
      role="region"
    >
      <HeaderActions>
        <RefreshButton loading={loading} onClick={onReload} />
        <Button onClick={addMember}>
          <PlusIcon />
          사람 넣기
        </Button>
      </HeaderActions>
      <PageSection
        titleId="admin-workspace-info"
        className="pt-4"
        title="공간 정보"
        description="이름은 바꿀 수 있고, ID는 자료 폴더 이름이라 그대로 둡니다."
      >
        <SummaryCard
          media={<WorkspaceMark />}
          title={workspace.display_name}
          action={
            <Button
              size="sm"
              variant="outline"
              onClick={(): void => {
                void navigate(`${base}&rename=1`, { replace: true });
              }}
            >
              <PencilIcon />
              이름 바꾸기
            </Button>
          }
          facts={[
            { label: 'ID', value: workspace.id },
            { label: '사람', value: `${workspace.member_count}명` },
          ]}
        />
      </PageSection>
      <PageSection
        titleId="admin-workspace-members"
        title={`사람 ${members.length}명`}
        description="이 공간에 들어온 사람과 할 수 있는 일입니다. 새로 넣는 사람은 읽기만 가집니다."
      >
        {members.length === 0 ? (
          <EmptyState
            title="아직 이 공간에 사람이 없습니다"
            description="사람을 넣고 할 수 있는 일을 골라 주세요."
          >
            <Button variant="outline" onClick={addMember}>
              <PlusIcon />
              사람 넣기
            </Button>
          </EmptyState>
        ) : (
          <Table aria-label="공간의 사람">
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead>이름</TableHead>
                <TableHead>권한</TableHead>
                <TableHead className="w-32">
                  <span className="sr-only">행동</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {members.map((user: User): JSX.Element => (
                <TableRow key={user.id}>
                  <TableCell>
                    <RowTitle
                      media={<PersonMark name={user.display_name} />}
                      title={user.display_name}
                      subtitle={
                        user.default_tenant === workspace.id
                          ? '기본 공간으로 씀'
                          : undefined
                      }
                      extra={
                        user.admin ? <Badge variant="info">관리자</Badge> : null
                      }
                      onOpen={(): void => {
                        void navigate(
                          `/admin?user=${encodeURIComponent(user.id)}`,
                        );
                      }}
                    />
                  </TableCell>
                  <TableCell>
                    <PermissionBadges
                      permissions={
                        user.memberships[workspace.id]?.permissions ?? []
                      }
                    />
                  </TableCell>
                  <TableCell>
                    <div className="flex justify-end">
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={`${user.display_name} 권한 바꾸기`}
                        onClick={(): void => {
                          void navigate(
                            `${base}&member=${encodeURIComponent(user.id)}`,
                          );
                        }}
                      >
                        권한 바꾸기
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </PageSection>
      <PageSection
        titleId="admin-workspace-history"
        title="변경 기록"
        description="이 공간을 만들고 바꾼 기록입니다."
      >
        <AdminHistory overview={overview} workspaceId={workspace.id} />
      </PageSection>
    </div>
  );
}

type UserDetailProps = DetailProps & { user: User };

/** 사람 하나: 사람 정보, 소속 공간과 권한, 이 사람의 변경 기록입니다. */
export function UserDetail({
  overview,
  user,
  loading,
  onReload,
}: UserDetailProps): JSX.Element {
  const navigate = useNavigate();
  useRouteTitle(adminUserTitleKey(user.id), user.display_name);
  const base = `/admin?user=${encodeURIComponent(user.id)}`;
  const memberships = Object.entries(user.memberships);
  const assign = (): void => {
    void navigate(`${base}&assign=`);
  };
  return (
    <div
      className="mx-auto grid w-full max-w-page"
      aria-label={user.display_name}
      role="region"
    >
      <HeaderActions>
        <RefreshButton loading={loading} onClick={onReload} />
        <Button onClick={assign}>
          <PlusIcon />
          공간에 넣기
        </Button>
      </HeaderActions>
      <PageSection
        titleId="admin-user-info"
        className="pt-4"
        title="사람 정보"
        description="관리자 표시는 서버 운영자가 정합니다."
      >
        <SummaryCard
          media={<PersonMark name={user.display_name} />}
          title={user.display_name}
          badges={
            <>
              {user.admin ? <Badge variant="info">관리자</Badge> : null}
              {memberships.length === 0 ? (
                <Badge variant="warning">배정 대기</Badge>
              ) : null}
            </>
          }
          facts={[
            { label: '계정 ID', value: user.id },
            {
              label: '배정 요청',
              value: user.request
                ? `${shortTime(user.request.requested_at)}에 요청${user.request.note ? ` · “${user.request.note}”` : ''}`
                : '없음',
            },
          ]}
        />
      </PageSection>
      <PageSection
        titleId="admin-user-memberships"
        title={`소속 공간 ${memberships.length}곳`}
        description="공간마다 할 수 있는 일이 다릅니다. 공간이 없으면 배정 대기 화면에 머뭅니다."
      >
        {memberships.length === 0 ? (
          <EmptyState
            title="소속 공간이 없습니다"
            description="공간에 넣기 전까지 이 사람은 배정 대기 화면에 머뭅니다."
          >
            <Button variant="outline" onClick={assign}>
              <PlusIcon />
              공간에 넣기
            </Button>
          </EmptyState>
        ) : (
          <Table aria-label="소속 공간">
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead>공간</TableHead>
                <TableHead>권한</TableHead>
                <TableHead className="w-32">
                  <span className="sr-only">행동</span>
                </TableHead>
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
                        <RowTitle
                          media={<WorkspaceMark />}
                          title={name}
                          subtitle={id}
                          extra={
                            user.default_tenant === id ? (
                              <Badge variant="outline">기본</Badge>
                            ) : null
                          }
                          onOpen={(): void => {
                            void navigate(
                              `/admin?workspace=${encodeURIComponent(id)}`,
                            );
                          }}
                        />
                      </TableCell>
                      <TableCell>
                        <PermissionBadges
                          permissions={membership.permissions}
                        />
                      </TableCell>
                      <TableCell>
                        <div className="flex justify-end">
                          <Button
                            size="sm"
                            variant="ghost"
                            aria-label={`${name} 권한 바꾸기`}
                            onClick={(): void => {
                              void navigate(
                                `${base}&assign=${encodeURIComponent(id)}`,
                              );
                            }}
                          >
                            권한 바꾸기
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                },
              )}
            </TableBody>
          </Table>
        )}
      </PageSection>
      <PageSection
        titleId="admin-user-history"
        title="변경 기록"
        description="이 사람의 소속과 권한을 바꾼 기록입니다."
      >
        <AdminHistory overview={overview} userId={user.id} />
      </PageSection>
    </div>
  );
}
