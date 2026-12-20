import type { JSX } from 'react';
import { RefreshCw } from 'lucide-react';
import type { AccountUsageWindow } from '@contracts/aiSessions.contract';
import { formatTimestampWithZone } from '@renderer/shared/lib/formatTimestamp';
import { useSessionActivity } from '../model/useSessionActivity';
import { resetDateLabel, usageTime } from '../model/sessionPresentation';
import { SkeletonBar, SkeletonList } from '@renderer/shared/ui/Skeleton';
import { UsageBar } from './UsageBar';
import { Button as KitButton } from '@renderer/shared/ui/kit';

/**
 * 쓰는 AI 카드 안의 계정 한도 막대입니다(시안 ST-01 ‘5시간 한도 · 7일 한도’).
 * 계정 한도와 개별 실행 토큰을 섞지 않고, 미제공·오래된 조회는 숫자 대신 글로 밝힙니다.
 */
export function AccountUsagePanel(): JSX.Element {
  const model = useSessionActivity();
  const usage = model.snapshot?.usage;
  return (
    <section
      id="account-usage"
      aria-label="AI 계정 사용량"
      className="grid gap-2 text-xs"
    >
      {model.error && (
        <p role="alert" className="m-0 text-destructive">
          {model.error}
        </p>
      )}
      {!usage && !model.error && (
        <SkeletonList label="계정 한도를 불러오는 중" className="grid gap-3">
          {[0, 1].map((index: number): JSX.Element => (
            <SkeletonBar key={index} shape="bar" />
          ))}
        </SkeletonList>
      )}
      {usage && (
        <>
          {usage.status !== 'available' && (
            <p role="status" className="m-0 text-muted-foreground">
              {usage.message ??
                (usage.status === 'error'
                  ? '계정 한도를 읽지 못했습니다.'
                  : '현재 제공자가 계정 한도를 제공하지 않습니다.')}
            </p>
          )}
          {usage.stale && (
            <p role="status" className="m-0 text-muted-foreground">
              이전 조회값입니다. 새로고침해 현재 한도를 확인해 주세요.
            </p>
          )}
          {usage.status === 'available' &&
            usage.windows.map((item: AccountUsageWindow): JSX.Element => (
              <div className="grid gap-1" key={item.name}>
                <div className="flex flex-wrap gap-x-2 gap-y-0.5">
                  <span>{item.name} 한도</span>
                  <span className="ml-auto tabular-nums text-muted-foreground">
                    잔여 {Math.round(item.remainingPercent)}%
                    {resetDateLabel(item.resetsAt) && (
                      <span
                        title={formatTimestampWithZone(item.resetsAt ?? '')}
                      >
                        {' '}
                        · {resetDateLabel(item.resetsAt)}에 초기화
                      </span>
                    )}
                  </span>
                </div>
                <UsageBar
                  remainingPercent={item.remainingPercent}
                  label={`${item.name} 계정 잔여 한도`}
                />
              </div>
            ))}
        </>
      )}
      {(usage || model.error) && (
        <div className="flex flex-wrap items-center gap-x-2 text-muted-foreground">
          {usage?.accountLabel && <span>{usage.accountLabel}</span>}
          {usage && (
            <span
              title={
                usage.checkedAt
                  ? formatTimestampWithZone(usage.checkedAt)
                  : undefined
              }
            >
              마지막 확인 {usageTime(usage.checkedAt)}
            </span>
          )}
          <KitButton
            variant="ghost"
            size="sm"
            type="button"
            className="ml-auto h-6"
            disabled={model.busy}
            onClick={model.refresh}
          >
            <RefreshCw />
            {model.busy ? '확인 중…' : '사용량 새로고침'}
          </KitButton>
        </div>
      )}
    </section>
  );
}
