import type { JSX } from 'react';
import { CircleAlertIcon, PauseIcon } from 'lucide-react';
import { cn } from '@renderer/shared/lib/cn';
import type { ReviewQueueItem } from '../model/reviewQueue.types';

/**
 * 판단 대기가 아닌 항목의 상태(보류 · 다시 검토)를 작게 붙입니다.
 * 추출 상태 항목은 제목에 실제 상태가 있어 덧붙이지 않습니다(시안 TD-04).
 */
export function ReviewState({
  item,
}: {
  item: ReviewQueueItem;
}): JSX.Element | null {
  if (item.kind === 'document_graph' || item.status === 'unreviewed')
    return null;
  const StateIcon = item.status === 'defer' ? PauseIcon : CircleAlertIcon;
  return (
    <span
      data-state={item.status}
      className={cn(
        'inline-flex items-center gap-1',
        item.status === 'pending' ? 'text-warning' : 'text-muted-foreground',
      )}
    >
      <StateIcon className="size-3" aria-hidden="true" />
      {item.statusLabel}
    </span>
  );
}
