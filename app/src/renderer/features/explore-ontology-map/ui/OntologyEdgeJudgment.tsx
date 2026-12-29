import type { ReviewStart } from '../model/ontologyDraft';
import type { MapEdge, MapAssertion } from '../model/ontologyMap.types';
import type { JSX } from 'react';
import {
  edgeEvidence,
  needsCandidateQuote,
  isSourceClaim,
} from '../model/sourceClaim';
import { Button as KitButton } from '@renderer/shared/ui/kit';
import { CheckIcon, PencilIcon, BanIcon } from 'lucide-react';

const EDGE_ORIGIN_LABELS: Record<MapEdge['origin'], string> = {
  machine: 'AI 추출',
  expert: '전문가 판단',
  candidate: '연결 후보',
};

type OntologyEdgeJudgmentProps = {
  assertion: MapAssertion;
  setPeekKey: (value: string | null) => void;
  selectAssertion: (
    assertion: MapAssertion,
    nextMode?: 'edit' | 'review' | null,
    tab?: 'history' | null,
  ) => void;
  loadingBasis: boolean;
  quickSaving: boolean;
  quickAccept: () => Promise<void>;
  beginReview: (assertion: MapAssertion, action?: ReviewStart) => void;
  beginCorrection: (assertion: MapAssertion) => void;
  canReview: boolean;
};

/** 고른 관계선 아래에서 근거 한 줄을 보고 바로 판단으로 갑니다(시안 OD-01). */
export function OntologyEdgeJudgment({
  assertion,
  setPeekKey,
  selectAssertion,
  loadingBasis,
  quickSaving,
  quickAccept,
  beginReview,
  beginCorrection,
  canReview,
}: OntologyEdgeJudgmentProps): JSX.Element {
  const { quote, line } = edgeEvidence(assertion.value);
  const edgeCandidate =
    assertion.origin === 'candidate' ||
    assertion.claim?.collection === 'relation_candidates';
  const editLabel = edgeCandidate ? '정정 후 수용' : '원문 근거 정정';
  const needsQuote = !!assertion.claim && needsCandidateQuote(assertion.claim);
  const historyOnly = !!assertion.claim && !isSourceClaim(assertion.claim);
  const correctable = !!assertion.claim && canReview;
  return (
    <>
      <p className="text-xs text-muted-foreground">
        {EDGE_ORIGIN_LABELS[assertion.origin]}
        {line ? ` · 근거 ${line}행` : ''}
      </p>
      {/* 인용을 누르면 관계 상세가 열립니다. */}
      <button
        type="button"
        title="관계 자세히 보기"
        data-slot="edge-quote"
        className="line-clamp-3 rounded-sm bg-transparent p-0 text-left text-sm leading-6 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        onClick={(): void => {
          setPeekKey(null);
          selectAssertion(assertion);
        }}
      >
        {needsQuote
          ? '원문 인용이 없어 승인할 수 없습니다. 정정 후 수용에서 인용을 입력해 주세요.'
          : quote
            ? `“${quote}”`
            : '확인 가능한 원문 인용이 없습니다.'}
      </button>
      {/* 시안 OD-01 · 04: 승인은 바로 저장(이유 자동), 정정 · 반려는 판단 화면을 엽니다. */}
      {historyOnly ? (
        <KitButton
          size="sm"
          variant="outline"
          onClick={(): void => {
            setPeekKey(null);
            selectAssertion(assertion, null, 'history');
          }}
        >
          검토 기록
        </KitButton>
      ) : (
        <div className="flex items-center gap-1">
          <KitButton
            size="sm"
            className="flex-1"
            disabled={
              loadingBasis || quickSaving || !!needsQuote || !assertion.claim
            }
            onClick={(): void => void quickAccept()}
          >
            <CheckIcon />
            승인
          </KitButton>
          {correctable && (
            <KitButton
              size="icon-sm"
              variant="outline"
              aria-label={editLabel}
              title={editLabel}
              disabled={loadingBasis}
              onClick={(): void => {
                setPeekKey(null);
                if (edgeCandidate) beginReview(assertion, 'edit');
                else beginCorrection(assertion);
              }}
            >
              <PencilIcon />
            </KitButton>
          )}
          <KitButton
            size="icon-sm"
            variant="outline"
            aria-label="반려"
            title="반려"
            disabled={loadingBasis || !assertion.claim}
            onClick={(): void => beginReview(assertion, 'reject')}
          >
            <BanIcon />
          </KitButton>
        </div>
      )}
    </>
  );
}
