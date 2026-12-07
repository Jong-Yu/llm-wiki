import { useEffect, useState } from 'react';
import type { JSX } from 'react';
import type {
  AdminEvent,
  AdminHistory as AdminHistoryData,
  AdminOverview,
} from '@contracts/admin.contract';
import { ErrorState, LoadingRows } from '@renderer/shared/ui/kit';
import { readAdminHistory } from '../api/admin.api';
import type { AdminError } from '../api/admin.api';
import { asAdminError } from '../model/useAdminOverview';
import { describeEvent, shortTime } from '../model/permissions';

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
      <p className="m-0 text-sm text-muted-foreground">
        아직 바꾼 기록이 없습니다.
      </p>
    );
  return (
    <ol className="m-0 grid list-none gap-0 p-0" aria-label="변경 기록">
      {state.events.map((event: AdminEvent, index: number): JSX.Element => {
        const text = describeEvent(event, overview);
        return (
          <li
            key={`${event.at}:${index}`}
            className="grid gap-0.5 border-b border-border py-2 text-sm last:border-b-0"
          >
            <span>
              <strong className="font-medium">{text.who}</strong>님이{' '}
              {text.what}
            </span>
            <span className="text-xs text-muted-foreground">
              {shortTime(event.at)}
              {text.change ? ` · ${text.change}` : ''}
            </span>
          </li>
        );
      })}
    </ol>
  );
}
