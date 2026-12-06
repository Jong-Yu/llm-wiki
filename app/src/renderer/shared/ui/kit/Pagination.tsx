import type { JSX } from 'react';
import { ChevronLeftIcon, ChevronRightIcon } from 'lucide-react';
import { Button } from './Button';

type PageSlot = number | 'gap-start' | 'gap-end';

/** 보여 줄 쪽 번호 — 7개를 넘으면 처음·끝·지금 앞뒤만 두고 나머지는 줄입니다. */
function visiblePages(page: number, total: number): PageSlot[] {
  if (total <= 7)
    return Array.from(
      { length: total },
      (_: unknown, index: number): number => index + 1,
    );
  const start = Math.max(2, Math.min(page - 1, total - 4));
  const end = Math.min(total - 1, Math.max(page + 1, 5));
  const middle = Array.from(
    { length: end - start + 1 },
    (_: unknown, index: number): number => start + index,
  );
  return [
    1,
    ...(start > 2 ? ['gap-start' as const] : []),
    ...middle,
    ...(end < total - 1 ? ['gap-end' as const] : []),
    total,
  ];
}

export type PaginationProps = {
  page: number;
  total: number;
  onPageChange: (page: number) => void;
};

/** 목록 쪽 넘기기 */
export function Pagination({
  page,
  total,
  onPageChange,
}: PaginationProps): JSX.Element {
  return (
    <nav
      data-slot="pagination"
      aria-label="쪽 넘기기"
      className="flex items-center justify-end gap-1"
    >
      <Button
        variant="ghost"
        size="sm"
        disabled={page <= 1}
        onClick={(): void => onPageChange(page - 1)}
      >
        <ChevronLeftIcon />
        이전
      </Button>
      {visiblePages(page, total).map((slot: PageSlot): JSX.Element =>
        typeof slot === 'number' ? (
          <Button
            key={slot}
            variant={slot === page ? 'outline' : 'ghost'}
            size="icon-sm"
            aria-current={slot === page ? 'page' : undefined}
            onClick={(): void => onPageChange(slot)}
          >
            {slot}
          </Button>
        ) : (
          <span
            key={slot}
            className="w-8 text-center text-sm text-muted-foreground"
          >
            …
          </span>
        ),
      )}
      <Button
        variant="ghost"
        size="sm"
        disabled={page >= total}
        onClick={(): void => onPageChange(page + 1)}
      >
        다음
        <ChevronRightIcon />
      </Button>
    </nav>
  );
}
