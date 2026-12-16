import type { JSX, ReactNode } from 'react';
import { cn } from '../../lib/cn';

export type ScreenNoticesProps = {
  children: ReactNode;
  /** 지도처럼 본문이 칸 끝까지 닿는 화면이면 칸 안쪽 여백(16px, 아래는 0)을 넣습니다. */
  bleed?: boolean;
  className?: string;
};

/**
 * 시안 AppShell2의 ‘본문 맨 위 안내’ 자리 하나 — 권한 없음 · 저장 확인 · 충돌 같은 화면 안내를
 * 모든 화면이 같은 위치 · 간격(안내끼리 16px)으로 놓도록 이것만 씁니다.
 */
export function ScreenNotices({
  children,
  bleed = false,
  className,
}: ScreenNoticesProps): JSX.Element {
  return (
    <div
      data-slot="screen-notices"
      className={cn('grid gap-4', bleed && 'shrink-0 p-4 pb-0', className)}
    >
      {children}
    </div>
  );
}
