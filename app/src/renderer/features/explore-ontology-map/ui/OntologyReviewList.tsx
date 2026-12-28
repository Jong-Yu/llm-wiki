import type { ontologyWorkspaceRoute } from '../model/ontologyWorkspace';
import type {
  OntologyReviewDocument,
  OntologyReviewRow,
} from '../model/ontologyWorkspace';
import type { DocumentKnowledge } from '@contracts/knowledge.contract';
import type { ReviewNextDocument, UseRelationTodo } from './OntologyReviewDone';
import type { OntologyFailure, MapAssertion } from '../model/ontologyMap.types';
import type { JSX } from 'react';
import { WorkspacePage } from '@renderer/shared/ui/WorkspacePage';
import { documentDisplayName } from '@renderer/domains/documents';
import { Link } from 'react-router';
import { OntologyReviewDone } from './OntologyReviewDone';
import { reviewAssertion } from '../model/reviewTargets';
import { awaitsJudgment } from '@renderer/domains/ontology';
import { Button as KitButton } from '@renderer/shared/ui/kit';
import styles from './OntologyMapWorkspace.module.scss';
import type { OntologyMapModel } from '../model/useOntologyMap';

type OntologyReviewListProps = {
  view: ReturnType<typeof ontologyWorkspaceRoute>['view'];
  reviewDone: OntologyReviewDocument | undefined;
  scopeDocument: string | null;
  closeTask: () => void;
  documents: DocumentKnowledge[];
  reviewNext: ReviewNextDocument | null;
  relationTodo: ReturnType<UseRelationTodo>;
  navigateTo: (
    values: Record<string, string | null>,
    replace?: boolean,
  ) => void;
  reviewListHidden: boolean;
  basisError: OntologyFailure | null;
  reviewDocuments: OntologyReviewDocument[];
  loadingBasis: boolean;
  beginReview: (
    assertion: MapAssertion,
    action?: 'accept' | 'edit' | 'reject' | null,
  ) => void;
  model: OntologyMapModel;
};

/** 문서별로 판단할 관계와 과거 기록을 고르는 작업 화면입니다. */
export function OntologyReviewList({
  view,
  reviewDone,
  scopeDocument,
  closeTask,
  documents,
  reviewNext,
  relationTodo,
  navigateTo,
  reviewListHidden,
  basisError,
  reviewDocuments,
  loadingBasis,
  beginReview,
  model,
}: OntologyReviewListProps): JSX.Element {
  return (
    <WorkspacePage
      hidden={view !== 'reviews'}
      title={reviewDone ? '판단 끝' : '문서별 관계 검토'}
      backLabel={scopeDocument ? documentDisplayName(scopeDocument) : undefined}
      crumbs={
        reviewDone && scopeDocument
          ? [documentDisplayName(scopeDocument)]
          : undefined
      }
      onBack={closeTask}
    >
      {documents.length === 0 && (
        <p>
          검토할 문서가 없습니다.{' '}
          <Link to="/documents">문서 목록에서 확인</Link>
        </p>
      )}
      {reviewDone && (
        <OntologyReviewDone
          document={reviewDone.knowledge.document}
          rows={reviewDone.current}
          next={reviewNext}
          totalPending={relationTodo?.total ?? null}
          onNext={(document: string): void => {
            navigateTo({ view: 'reviews', path: document, document });
          }}
          onMap={closeTask}
        />
      )}
      {/* 현재 관계의 판단이 끝나도 과거 검토 기록은 열 수 있게 둡니다. */}
      {!reviewListHidden && (
        <p>
          원문 근거가 있는 관계는 승인 없이 쓰입니다. 잘못된 관계는 선택해
          수정하거나 반려할 수 있습니다.
        </p>
      )}
      <div>
        {basisError && <p role="alert">{basisError.message}</p>}
        {reviewDocuments.map(
          ({
            knowledge,
            current,
            historical,
          }: OntologyReviewDocument): JSX.Element => (
            <section key={knowledge.document}>
              <h3 hidden={reviewListHidden}>
                {documentDisplayName(knowledge.document)}
              </h3>
              {(reviewListHidden ? [] : current).map(
                ({ claim, label }: OntologyReviewRow): JSX.Element => (
                  <button
                    className={styles.attribute}
                    type="button"
                    key={claim.claim_id}
                    disabled={loadingBasis}
                    onClick={(): void => {
                      const assertion = reviewAssertion(knowledge, claim);
                      beginReview(assertion);
                    }}
                  >
                    <strong>{label}</strong>
                    <small>
                      {claim.collection === 'relation_candidates'
                        ? '후보 · '
                        : ''}
                      {{
                        unreviewed: awaitsJudgment(claim)
                          ? '판단 대기'
                          : 'AI 추출',
                        accept: '확인됨',
                        edit: '정정됨',
                        reject: '거절',
                        defer: '보류',
                        policy: '전문가 판단',
                        past: '과거 기록',
                      }[claim.decision] ?? '판단 확인 필요'}
                    </small>
                  </button>
                ),
              )}
              {historical.length > 0 && (
                <details>
                  <summary>과거·정리된 관계 기록</summary>
                  {historical.map(
                    ({ claim, label }: OntologyReviewRow): JSX.Element => (
                      <button
                        type="button"
                        className={styles.attribute}
                        key={claim.claim_id}
                        disabled={loadingBasis}
                        onClick={(): void => {
                          beginReview(reviewAssertion(knowledge, claim));
                        }}
                      >
                        {label} · 기록 조회
                      </button>
                    ),
                  )}
                </details>
              )}
              {current.length === 0 && <p>현재 검토 목록에 주장이 없습니다.</p>}
            </section>
          ),
        )}

        {!reviewListHidden && model.snapshot?.nextCursor && (
          <KitButton
            variant="outline"
            size="sm"
            type="button"
            disabled={model.loading}
            onClick={model.loadMore}
          >
            다음 문서 범위 읽기
          </KitButton>
        )}
      </div>
    </WorkspacePage>
  );
}
