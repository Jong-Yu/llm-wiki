import { memo } from 'react';
import type { JSX, MouseEvent } from 'react';
import { cn } from '@renderer/shared/lib/cn';
import {
  reviewQueueKindLabel,
  todoKind,
} from '../model/reviewQueuePresentation';
import type { ReviewQueueItem } from '../model/reviewQueue.types';
import { ReviewState } from './ReviewState';
import { todoKindLooks } from './todoKindLooks';

type ReviewQueueEntryProps = {
  item: ReviewQueueItem;
  /** 문서 이름과 지난 시각은 항목이 그대로여도 바뀌므로 목록이 계산해 넘깁니다. */
  documentName: string | null;
  ago: string | null;
  selected: boolean;
  disabled: boolean;
  detailId: string;
  onSelect: (key: string, button: HTMLButtonElement) => void;
};

/** 행은 선택만 담당하고 목적지 이동과 근거 확인은 오른쪽 칸에서 제공합니다. */
export const ReviewQueueEntry = memo(function ReviewQueueEntry({
  item,
  documentName,
  ago,
  selected,
  disabled,
  detailId,
  onSelect,
}: ReviewQueueEntryProps): JSX.Element {
  const look = todoKindLooks[todoKind(item.kind)];
  const KindIcon = look.icon;
  return (
    <li data-review-kind={item.kind}>
      <button
        type="button"
        data-slot="list-row"
        data-review-select=""
        aria-pressed={selected}
        aria-controls={detailId}
        disabled={disabled}
        onClick={(event: MouseEvent<HTMLButtonElement>): void =>
          onSelect(item.key, event.currentTarget)
        }
        className={cn(
          'focus-ring flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left hover:bg-muted/60 disabled:cursor-not-allowed disabled:opacity-60',
          selected && 'bg-primary-soft/60 hover:bg-primary-soft/60',
        )}
      >
        <span
          className={cn(
            'flex size-8 shrink-0 items-center justify-center rounded-full',
            look.rowTone,
          )}
          aria-hidden="true"
        >
          <KindIcon className="size-4" />
        </span>
        <span className="grid min-w-0 flex-1 gap-0.5">
          <span className="flex items-center gap-2 text-xs text-muted-foreground">
            {item.displayNumber && (
              <span title="현재 목록 순번" className="tabular-nums">
                {item.displayNumber}
              </span>
            )}
            {reviewQueueKindLabel(item.kind)}
            <ReviewState item={item} />
          </span>
          <span className="truncate font-medium" data-review-title="">
            {item.title}
          </span>
          {item.sourceTitle && (
            <span className="truncate text-sm text-muted-foreground">
              {item.sourceTitle}
            </span>
          )}
          {documentName && (
            <span className="truncate text-sm text-muted-foreground">
              <span data-review-document="">{documentName}</span>
              {item.evidenceLocation && ` · ${item.evidenceLocation}`}
            </span>
          )}
        </span>
        {ago && (
          <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
            {ago}
          </span>
        )}
      </button>
    </li>
  );
});
