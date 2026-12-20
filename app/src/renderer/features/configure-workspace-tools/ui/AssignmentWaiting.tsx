import { useEffect, useEffectEvent } from 'react';
import type { JSX, ReactNode } from 'react';
import { Link } from 'react-router';
import {
  CircleAlertIcon,
  LogOutIcon,
  RefreshCwIcon,
  ShieldIcon,
} from 'lucide-react';
import type { RememberedAccount } from '@contracts/connection.contract';
import { Button } from '@renderer/shared/ui/kit';

/** 배정 여부를 스스로 다시 확인하는 간격입니다. */
export const ASSIGNMENT_CHECK_INTERVAL_MS = 60_000;

type AssignmentWaitingProps = {
  account: RememberedAccount | undefined;
  checking: boolean;
  failure?: string;
  loggingOut: boolean;
  onCheck: () => void;
  onLogout: () => void;
  /** 관리자 표시가 있는 계정이면 관리자 영역으로 가는 단추를 보입니다. */
  admin?: boolean;
  /** 관리자에게 배정 요청 칸입니다. */
  request?: ReactNode;
  actions?: ReactNode;
};

/**
 * 작업 공간 배정 대기(시안 WT). 1분마다 배정 여부를 읽기로만 다시 확인하고,
 * 배정되면 로그인 관문이 바로 업무 화면을 엽니다.
 */
export function AssignmentWaiting({
  account,
  checking,
  failure,
  loggingOut,
  onCheck,
  onLogout,
  admin = false,
  request,
  actions,
}: AssignmentWaitingProps): JSX.Element {
  const check = useEffectEvent((): void => {
    if (!checking && !loggingOut) onCheck();
  });
  useEffect((): (() => void) => {
    const timer = window.setInterval(check, ASSIGNMENT_CHECK_INTERVAL_MS);
    return (): void => window.clearInterval(timer);
  }, []);
  return (
    <section aria-labelledby="assignment-title" className="grid gap-4">
      <div className="grid gap-1">
        <h2 id="assignment-title" className="m-0 text-lg font-semibold">
          작업 공간 배정을 기다리고 있습니다
        </h2>
        <p className="m-0 text-sm text-muted-foreground">
          배정되면 이 화면이 바로 문서 목록으로 바뀝니다.
        </p>
      </div>
      <dl className="m-0 grid gap-2 rounded-lg border border-border p-3 text-sm">
        {account ? (
          <div className="flex min-w-0 items-center gap-2">
            <dt className="w-16 shrink-0 text-muted-foreground">내 계정</dt>
            <dd className="m-0 min-w-0 truncate">
              {account.name} ·{' '}
              {account.serverUrl
                .replace(/\/api\/v1\/?$/, '')
                .replace(/^https?:\/\//, '')}
            </dd>
          </div>
        ) : null}
        {request && (
          <div className="flex min-w-0 items-start gap-2">
            <dt className="w-16 shrink-0 text-muted-foreground">요청</dt>
            <dd className="m-0 min-w-0 flex-1">{request}</dd>
          </div>
        )}
        <div className="flex min-w-0 items-center gap-2">
          <dt className="w-16 shrink-0 text-muted-foreground">확인</dt>
          <dd
            className="m-0 flex min-w-0 flex-1 flex-wrap items-center gap-1"
            role="status"
          >
            {checking ? (
              <span className="flex items-center gap-1 text-muted-foreground">
                <RefreshCwIcon className="size-3.5 animate-spin" />
                배정 확인 중…
              </span>
            ) : failure ? (
              <span className="flex items-center gap-1 text-destructive">
                <CircleAlertIcon className="size-3.5" />
                <span className="grid">
                  <span>배정 여부를 확인하지 못했습니다</span>
                  <span className="text-xs">{failure}</span>
                </span>
              </span>
            ) : (
              <span className="flex items-center gap-1 text-muted-foreground">
                <RefreshCwIcon className="size-3.5" />
                1분마다 자동으로 확인 중
              </span>
            )}
            <Button
              variant="link"
              className="h-auto min-h-0 px-0 py-0 text-xs"
              aria-label="지금 확인"
              size="sm"
              disabled={checking || loggingOut}
              onClick={onCheck}
            >
              지금 확인
            </Button>
          </dd>
        </div>
      </dl>
      {admin ? (
        <Button className="w-fit" asChild>
          <Link to="/admin">
            <ShieldIcon />
            관리자 영역 열기
          </Link>
        </Button>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="link" size="sm" className="px-0" asChild>
          <Link to="/guide">사용자 가이드</Link>
        </Button>
        <Button
          variant="ghost"
          size="sm"
          className="ml-auto"
          disabled={loggingOut}
          onClick={onLogout}
        >
          <LogOutIcon />
          로그아웃
        </Button>
        {actions}
      </div>
    </section>
  );
}
