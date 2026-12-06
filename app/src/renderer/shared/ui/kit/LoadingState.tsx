import type { JSX, ReactNode } from 'react';
import { cn } from '../../lib/cn';
import { Skeleton } from './Skeleton';
import { Spinner } from './Spinner';

/*
 * 공통 상태 표시(시안 states) — 화면마다 달랐던 불러오는 중·실패·비어 있음·권한 없음·
 * 저장 여부 모름·충돌을 같은 모양과 말투로 묶었습니다. 다시 읽기 단추 이름은 모두 '새로고침'입니다.
 */

export type LoadingRowsProps = {
  rows?: number;
  /** 줄 앞 아이콘 자리를 보여 줄지 */
  media?: boolean;
  className?: string;
};

/** 불러오는 중(목록) — 줄 모양 뼈대. 표·목록·카드 화면 공통 */
export function LoadingRows({
  rows = 5,
  media = true,
  className,
}: LoadingRowsProps): JSX.Element {
  return (
    <div
      data-slot="loading-rows"
      className={cn('divide-y rounded-lg border', className)}
      aria-busy="true"
      aria-label="불러오는 중"
    >
      {Array.from(
        { length: rows },
        (_: unknown, index: number): JSX.Element => (
          <div key={index} className="flex items-center gap-3 px-4 py-4">
            {media ? <Skeleton className="size-8" /> : null}
            <div className="grid flex-1 gap-2">
              <Skeleton className="h-4 w-1/3" />
              <Skeleton className="h-3 w-1/5" />
            </div>
            <Skeleton className="h-5 w-20 rounded-full" />
            <Skeleton className="h-8 w-16" />
          </div>
        ),
      )}
    </div>
  );
}

/** 불러오는 중(본문) — 글 뼈대 */
export function LoadingProse({
  className,
}: {
  className?: string;
}): JSX.Element {
  return (
    <div
      data-slot="loading-prose"
      className={cn('grid gap-3', className)}
      aria-busy="true"
      aria-label="불러오는 중"
    >
      <Skeleton className="h-7 w-1/3" />
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-4/5" />
      <Skeleton className="h-4 w-2/3" />
    </div>
  );
}

/** 짧은 진행 한 줄(단추 옆·상자 안) */
export function Pending({ children }: { children: ReactNode }): JSX.Element {
  return (
    <span
      data-slot="pending"
      className="inline-flex items-center gap-2 text-sm text-muted-foreground"
    >
      <Spinner />
      {children}
    </span>
  );
}
