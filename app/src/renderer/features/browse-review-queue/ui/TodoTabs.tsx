import type { JSX } from 'react';
import { Link } from 'react-router';
import { cn } from '@renderer/shared/lib/cn';

export type TodoTabsProps = {
  tab: 'todo' | 'news';
  /** 처리할 일 개수(모르면 숨김) */
  count?: number | null;
  unread?: boolean;
};

const tabClass =
  'focus-ring inline-flex items-center gap-2 rounded-md px-3 py-1 text-muted-foreground hover:text-foreground';
const activeClass = 'bg-background font-medium text-foreground shadow-sm';

/** 할 일 머리 — 처리할 일 | 소식(시안 TodoTabs). 본문 맨 위에 둡니다. */
export function TodoTabs({ tab, count, unread }: TodoTabsProps): JSX.Element {
  return (
    <nav
      aria-label="할 일 구간"
      className="inline-flex w-fit self-start rounded-lg bg-muted p-1 text-sm"
    >
      <Link
        to="/review"
        aria-current={tab === 'todo' ? 'page' : undefined}
        className={cn(tabClass, tab === 'todo' && activeClass)}
      >
        처리할 일
        {count !== null && count !== undefined ? (
          <span className="font-normal tabular-nums text-muted-foreground">
            {count}
          </span>
        ) : null}
      </Link>
      <Link
        to="/notifications"
        aria-current={tab === 'news' ? 'page' : undefined}
        className={cn(tabClass, tab === 'news' && activeClass)}
      >
        소식
        {unread && (
          <span
            className="size-2 rounded-full bg-primary"
            role="img"
            aria-label="읽지 않은 소식"
          />
        )}
      </Link>
    </nav>
  );
}
