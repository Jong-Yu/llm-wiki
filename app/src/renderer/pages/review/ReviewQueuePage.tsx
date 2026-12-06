import { useMemo } from 'react';
import type { JSX } from 'react';
import { ReviewQueue } from '@renderer/features/browse-review-queue';
import type {
  ExtraTodo,
  ReviewQueueItem,
} from '@renderer/features/browse-review-queue';
import { OntologyClaimWorkbench } from '@renderer/features/explore-ontology-map';
import { useImportScope } from '@renderer/features/import-document-content';
import { useContentChecks } from '@renderer/features/review-source-notifications';
import type { ContentCheck } from '@renderer/features/review-source-notifications';

/**
 * 할 일 — 처리할 일(시안 TodoInbox). 서버 검토함(관계 판단·추출 상태)에 등록 알림의 내용 확인을 합쳐 한 목록으로 보여 줍니다.
 * 묶음 조회 서버 API 대신 화면에서 합치므로 내용 확인은 최근 50건까지만 셉니다.
 */
export function ReviewQueuePage(): JSX.Element {
  const scope = useImportScope();
  const checks = useContentChecks(
    scope.state.status === 'ready' ? scope.state.scope : null,
  );
  const extra = useMemo(
    (): ExtraTodo => ({
      items: checks.items.map((check: ContentCheck): ReviewQueueItem => ({
        key: check.key,
        kind: 'content_check',
        status: 'unreviewed',
        statusLabel: '확인 필요',
        title: check.title,
        detail:
          '변환한 내용이 원본과 맞는지 확인해야 등록을 이어 갈 수 있습니다.',
        reference: check.key,
        document: null,
        href: check.href,
        actionLabel: '내용 확인 열기',
        time: check.createdAt,
      })),
      error: checks.error,
      reload: checks.reload,
    }),
    [checks.items, checks.error, checks.reload],
  );
  return (
    <ReviewQueue
      extra={extra}
      renderWorkbench={(
        item: ReviewQueueItem,
        onDecided: () => void,
      ): JSX.Element | null =>
        item.kind === 'document_claim' && item.document && item.claimId ? (
          <OntologyClaimWorkbench
            key={item.key}
            document={item.document}
            claimId={item.claimId}
            onDecided={onDecided}
          />
        ) : null
      }
    />
  );
}
