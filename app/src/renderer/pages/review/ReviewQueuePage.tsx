import type { JSX } from 'react';
import { ReviewQueue } from '@renderer/features/browse-review-queue';
import type { ReviewQueueItem } from '@renderer/features/browse-review-queue';
import { OntologyClaimWorkbench } from '@renderer/features/explore-ontology-map';

/**
 * 할 일 — 처리할 일(시안 TodoInbox). 관계 판단·추출 상태와 내용 확인을 서버의 할 일 묶음 조회로
 * 한 목록에 읽습니다. 관계 판단 항목만 오른쪽 칸에서 바로 판단합니다.
 */
export function ReviewQueuePage(): JSX.Element {
  return (
    <ReviewQueue
      renderWorkbench={(
        item: ReviewQueueItem,
        onDecided: () => void,
        remaining: number,
        onSkip: () => void,
      ): JSX.Element | null =>
        item.kind === 'document_claim' && item.document && item.claimId ? (
          <OntologyClaimWorkbench
            key={item.key}
            document={item.document}
            claimId={item.claimId}
            onDecided={onDecided}
            onSkip={onSkip}
            remaining={remaining}
          />
        ) : null
      }
    />
  );
}
