import type { JSX } from 'react';
import { documentDisplayName } from '@renderer/domains/documents';
import { Alert, AlertDescription, AlertTitle } from '@renderer/shared/ui/kit';
import {
  reviewQueueKindLabel,
  reviewQueueSkippedReason,
} from '../model/reviewQueuePresentation';
import type { ReviewQueuePage } from '../model/reviewQueue.types';

type ReviewQueueNoticesProps = {
  page: ReviewQueuePage;
  error: string | null;
  incomplete: boolean;
};

/** 조회 실패·기준 변경·누락을 알립니다. 도구줄 아래, 목록 위에 둡니다. */
export function ReviewQueueNotices({
  page,
  error,
  incomplete,
}: ReviewQueueNoticesProps): JSX.Element {
  return (
    <div className="grid gap-2 empty:hidden">
      {error && (
        <Alert variant="destructive">
          <AlertTitle>할 일을 새로 불러오지 못했습니다</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {page.requiresRefresh && (
        <Alert variant="warning">
          <AlertTitle>목록을 새로 확인해 주세요</AlertTitle>
          <AlertDescription>
            조회 기준이 바뀌었습니다. 새로고침으로 첫 목록부터 다시 확인할 수
            있습니다.
          </AlertDescription>
        </Alert>
      )}
      {(incomplete || page.messages.length > 0) && (
        <Alert variant="warning" data-review-coverage="">
          <AlertTitle>
            일부만 불러왔습니다 · {page.items.length.toLocaleString('ko-KR')} /{' '}
            {page.totalItems.toLocaleString('ko-KR')}건
          </AlertTitle>
          <AlertDescription>
            {page.messages.length > 0
              ? page.messages.map(
                  (message: string, index: number): JSX.Element => (
                    <p key={`${index}:${message}`}>{message}</p>
                  ),
                )
              : '정해진 한도 안에서 조회했습니다. 누락된 자료와 조회 한도를 확인해 주세요.'}
          </AlertDescription>
        </Alert>
      )}
      {page.skipped.length > 0 && (
        <details
          className="rounded-md border px-3 py-2 text-sm"
          data-review-skipped=""
        >
          <summary className="cursor-pointer text-muted-foreground">
            확인하지 못한 대상 {page.skipped.length}건
          </summary>
          <ul className="m-0 mt-2 grid list-none gap-1 p-0">
            {page.skipped.map(
              (
                entry: ReviewQueuePage['skipped'][number],
                index: number,
              ): JSX.Element => (
                <li
                  key={`${index}:${entry.kind}:${entry.reference}`}
                  className="flex gap-2"
                >
                  <strong className="font-medium">
                    {entry.kind === 'document'
                      ? documentDisplayName(entry.reference)
                      : reviewQueueKindLabel(entry.kind)}
                  </strong>
                  <span className="text-muted-foreground">
                    {reviewQueueSkippedReason(entry.code)}
                  </span>
                </li>
              ),
            )}
          </ul>
        </details>
      )}
    </div>
  );
}
