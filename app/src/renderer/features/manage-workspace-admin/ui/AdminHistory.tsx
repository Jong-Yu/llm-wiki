import { useEffect, useState } from 'react';
import type { JSX } from 'react';
import type {
  AdminEvent,
  AdminHistory as AdminHistoryData,
  AdminOverview,
} from '@contracts/admin.contract';
import {
  FolderPenIcon,
  FolderPlusIcon,
  UserCogIcon,
  UserMinusIcon,
  UserPlusIcon,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import {
  EmptyState,
  ErrorState,
  LoadingRows,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@renderer/shared/ui/kit';
import { readAdminHistory } from '../api/admin.api';
import type { AdminError } from '../api/admin.api';
import { asAdminError } from '../model/useAdminOverview';
import { describeEvent, displayNames, shortTime } from '../model/permissions';

/** 기록 종류마다 행 앞에 붙는 아이콘입니다. */
const EVENT_ICONS: Readonly<Record<AdminEvent['kind'], LucideIcon>> = {
  workspace_created: FolderPlusIcon,
  workspace_renamed: FolderPenIcon,
  membership_added: UserPlusIcon,
  membership_changed: UserCogIcon,
  membership_removed: UserMinusIcon,
};

type AdminHistoryProps = {
  overview: AdminOverview;
  workspaceId?: string;
  userId?: string;
};

type HistoryState =
  | { key: string; status: 'ready'; events: AdminEvent[] }
  | { key: string; status: 'error'; error: AdminError };

/** 관리 변경 기록입니다. 공간·사람 상세에서는 그 대상의 기록만 보입니다. */
export function AdminHistory({
  overview,
  workspaceId,
  userId,
}: AdminHistoryProps): JSX.Element {
  const [state, setState] = useState<HistoryState | null>(null);
  const [attempt, setAttempt] = useState<number>(0);
  // 정책 판본이 바뀌면(저장 뒤) 기록도 다시 읽습니다. 지금 조건의 응답만 보입니다.
  const key = JSON.stringify([workspaceId, userId, overview.revision, attempt]);
  useEffect((): (() => void) => {
    let active = true;
    readAdminHistory({ workspaceId, userId }).then(
      (history: AdminHistoryData): void => {
        if (active) setState({ key, status: 'ready', events: history.events });
      },
      (reason: unknown): void => {
        if (active)
          setState({ key, status: 'error', error: asAdminError(reason) });
      },
    );
    return (): void => {
      active = false;
    };
  }, [key, workspaceId, userId]);
  if (!state || state.key !== key) return <LoadingRows rows={3} />;
  if (state.status === 'error')
    return (
      <ErrorState
        title="변경 기록을 불러오지 못했습니다"
        description={state.error.message}
        onRetry={(): void => setAttempt((value: number): number => value + 1)}
      />
    );
  if (state.events.length === 0)
    return (
      <EmptyState
        title="아직 바꾼 기록이 없습니다"
        description="공간을 만들거나 사람·권한을 바꾸면 여기에 남습니다."
      />
    );
  const names = {
    users: displayNames(overview.users),
    workspaces: displayNames(overview.tenants),
  };
  return (
    <Table aria-label="변경 기록">
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          <TableHead>바꾼 내용</TableHead>
          <TableHead className="w-48">때</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {state.events.map((event: AdminEvent, index: number): JSX.Element => {
          const text = describeEvent(event, names);
          const Icon = EVENT_ICONS[event.kind];
          return (
            <TableRow key={`${event.at}:${index}`}>
              <TableCell>
                <div className="flex items-center gap-3">
                  <span
                    aria-hidden="true"
                    className="flex size-8 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground"
                  >
                    <Icon className="size-4" />
                  </span>
                  <div className="grid min-w-0">
                    <span className="truncate">
                      <strong className="font-medium">{text.who}</strong>님이{' '}
                      {text.what}
                    </span>
                    {text.change ? (
                      <span className="truncate text-sm text-muted-foreground">
                        {text.change}
                      </span>
                    ) : null}
                  </div>
                </div>
              </TableCell>
              <TableCell className="text-sm text-muted-foreground">
                {shortTime(event.at)}
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}
