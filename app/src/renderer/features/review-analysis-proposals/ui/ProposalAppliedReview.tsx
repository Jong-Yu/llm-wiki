import type { JSX } from 'react';
import { Link } from 'react-router';
import type { DocumentKnowledge } from '@contracts/knowledge.contract';
import { Button } from '@renderer/shared/ui/Button';
import { StatusNotice } from '@renderer/shared/ui/StatusNotice';
import type { ProposalFormDrafts } from '../model/ProposalFormDrafts';
import type { CompletionFields } from '../model/analysisProposal.schema';
import { ProposalCompletionForm } from './ProposalForms';
import styles from './ReviewAnalysisProposals.module.scss';

type ProposalAppliedReviewProps = {
  document: string;
  drafts: ProposalFormDrafts;
  draftKey: string;
  review: DocumentKnowledge | null;
  reviewCurrent: boolean;
  proposalCurrent: boolean;
  busy: boolean;
  completionDisabled: boolean;
  onReadReview: () => Promise<void>;
  onComplete: (values: CompletionFields) => void;
};

/** 반영한 뒤 추가된 관계의 검토를 읽고 완료를 기록합니다. */
export function ProposalAppliedReview({
  document,
  drafts,
  draftKey,
  review,
  reviewCurrent,
  proposalCurrent,
  busy,
  completionDisabled,
  onReadReview,
  onComplete,
}: ProposalAppliedReviewProps): JSX.Element {
  return (
    <section className={styles.form}>
      <StatusNotice tone="success" title="반영됨">
        관계가 새 버전으로 바뀌었습니다. 추가된 관계를 검토해 주세요.
      </StatusNotice>
      <h2>새 관계 검토</h2>
      {!proposalCurrent && (
        <p>
          적용으로 추출 결과 상태가 갱신되었습니다. 현재 추출 결과을 다시 읽고
          서버 후보로 새 편집을 시작한 뒤 완료해 주세요.
        </p>
      )}
      <Link
        to={`/ontology?${new URLSearchParams({ path: document, view: 'reviews' })}`}
      >
        검토함에서 보기
      </Link>
      <Button
        variant="secondary"
        disabled={busy}
        onClick={(): void => {
          void onReadReview();
        }}
      >
        현재 새 관계 검토 읽기
      </Button>
      {review && (
        <>
          {!reviewCurrent && (
            <StatusNotice tone="warning" title="적용 결과와 현재 검토가 다름">
              원문 또는 그래프 버전이 달라 완료할 수 없습니다.
            </StatusNotice>
          )}
          <ProposalCompletionForm
            drafts={drafts}
            key={`${draftKey}:${review.stateRevision}`}
            draftKey={`${draftKey}:${review.stateRevision}`}
            review={review}
            disabled={completionDisabled}
            onComplete={onComplete}
          />
        </>
      )}
    </section>
  );
}
