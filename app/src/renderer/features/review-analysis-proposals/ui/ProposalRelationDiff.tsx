import type { JSX, ReactNode } from 'react';
import type { KnowledgeValue } from '@contracts/knowledge.contract';
import type {
  ProposalClaim,
  ProposalRecord,
} from '../model/analysisProposal.schema';
import type { ProposalRelations } from '../model/proposalRelations';
import {
  evidenceLine,
  needsSentenceBinding,
  sentenceLink,
} from '../model/proposalSentences';
import { Button } from '@renderer/shared/ui/kit';
import { ProposalClaimSummary } from './ProposalClaimSummary';
import styles from './ReviewAnalysisProposals.module.scss';

type ProposalRelationDiffProps = {
  record: ProposalRecord;
  /** 서버가 현재 후보에 대해 돌려준 자동 검사 결과. 없으면 표시하지 않습니다. */
  automaticPassed: boolean;
  relations: ProposalRelations;
  selectedId: string | null;
  onSelect: (claimId: string | null) => void;
  /** 선택한 사라진 관계 아래에 끼워 넣는 판단 폼. */
  renderDecision: (claim: ProposalClaim) => ReactNode;
  canConnect: boolean;
  onConnect: (decisionId: string, claimId: string) => void;
};
/** 형식이 다른 예전 인용과 줄 번호가 있는 인용을 함께 지원합니다. */
function claimQuote(
  claim: ProposalClaim,
  selectedLine?: number,
): string | null {
  const evidence = claim.value.evidence;
  if (typeof evidence === 'string') return evidence;
  if (
    !evidence ||
    typeof evidence !== 'object' ||
    Array.isArray(evidence) ||
    typeof evidence.quote !== 'string'
  )
    return null;
  const start = evidence.start_line;
  const end = evidence.end_line;
  if (typeof start !== 'number') return evidence.quote;
  if (selectedLine && evidenceLine(claim) !== selectedLine)
    return `${evidence.quote} · 선택한 문장 ${selectedLine}행 · 같은 인용의 첫 위치 ${start}행`;
  return `${evidence.quote} · ${start}${typeof end === 'number' && end !== start ? '–' + String(end) : ''}행`;
}

/** 추가·사라짐·그대로 세 묶음과 사라진 관계의 판단을 한 화면에서 처리합니다. */
export function ProposalRelationDiff({
  record,
  automaticPassed,
  relations,
  selectedId,
  onSelect,
  renderDecision,
  canConnect,
  onConnect,
}: ProposalRelationDiffProps): JSX.Element {
  const { added, removed, same, undecidedIds, decisionLabels } = relations;
  const undecided = undecidedIds.length;
  const last = sentenceLink(record, record.active_execution_id);
  const recovered =
    last &&
    (!last.currentness || last.currentness === 'current') &&
    record.preview_claims.find(
      (claim: ProposalClaim): boolean =>
        claim.claim_id === last.result_ref.sentence_target.old_claim_id &&
        last.result_ref.added_claim_ids.includes(claim.claim_id),
    );
  return (
    <section aria-label="관계 추출 결과 비교" className={styles.diff}>
      <div
        className={styles.proposalSummary}
        role="group"
        aria-label="이 화면에서 할 일"
      >
        <span>
          추가 {added.length} · 사라짐 {removed.length} · 그대로 {same.length}
        </span>
        {undecided > 0 && (
          <span>사라진 관계만 판단하면 반영할 수 있습니다.</span>
        )}
        {automaticPassed && (
          <output className={styles.checkPassed}>자동 검사 통과</output>
        )}
      </div>
      {recovered && (
        <div className={styles.sentenceResult} role="status">
          <strong>이 문장에서 사라진 관계를 다시 찾았습니다.</strong>
          <ProposalClaimSummary
            value={recovered.value}
            graph={record.submission}
          />
          <span>{claimQuote(recovered, last.result_ref.sentence_line)}</span>
        </div>
      )}
      <section>
        <h2>
          {undecided > 0
            ? `판단할 것 ${undecided}`
            : `사라진 관계 ${removed.length}`}
        </h2>
        <ul className={styles.removedList}>
          {removed.map((claim: ProposalClaim): JSX.Element => {
            const label = decisionLabels.get(claim.claim_id) ?? null;
            const quote = claimQuote(claim);
            const open = selectedId === claim.claim_id;
            const latest = record.decisions.findLast(
              (item: KnowledgeValue): boolean =>
                item.old_claim_id === claim.claim_id,
            );
            const result =
              latest && needsSentenceBinding(record, latest)
                ? sentenceLink(record, latest.decision_id)
                : null;
            const extracted = result
              ? record.preview_claims.filter((item: ProposalClaim): boolean =>
                  result.result_ref.added_claim_ids.includes(item.claim_id),
                )
              : [];
            return (
              <li key={claim.claim_id} data-pending={!label}>
                <div className={styles.removedRow}>
                  <span className={styles.removedLabel}>사라짐</span>
                  <strong>
                    <ProposalClaimSummary
                      value={claim.value}
                      graph={record.basis.previous.graph}
                    />
                  </strong>
                  {label && <span>판단함 · {label}</span>}
                  <Button
                    variant="ghost"
                    size="sm"
                    className="ml-auto text-muted-foreground"
                    aria-expanded={open}
                    onClick={(): void => onSelect(open ? null : claim.claim_id)}
                  >
                    {open ? '판단 닫기' : label ? '판단 추가' : '판단 입력'}
                  </Button>
                </div>
                {quote && (
                  <blockquote className={styles.claimQuote}>{quote}</blockquote>
                )}
                {open && result && (
                  <div className={styles.sentenceResult} role="status">
                    {extracted.length === 0
                      ? '이 문장에서 새로 추가할 관계를 찾지 못했습니다. 기존 추출안을 유지했습니다.'
                      : '이 문장에서 다시 추출했습니다. 이전 관계와 대응하는 항목을 직접 연결해 주세요.'}
                    {extracted.map((item: ProposalClaim): JSX.Element => (
                      <div className={styles.removedRow} key={item.claim_id}>
                        <ProposalClaimSummary
                          value={item.value}
                          graph={record.submission}
                        />
                        <span>
                          {claimQuote(item, result.result_ref.sentence_line)}
                        </span>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={!canConnect}
                          onClick={(): void =>
                            onConnect(result.execution_id, item.claim_id)
                          }
                        >
                          이 관계로 연결
                        </Button>
                      </div>
                    ))}
                  </div>
                )}
                {open && renderDecision(claim)}
              </li>
            );
          })}
        </ul>
      </section>
      <details>
        <summary>추가된 관계 {added.length}</summary>
        <ul className={styles.claimList}>
          {added.map((claim: ProposalClaim): JSX.Element => (
            <li key={claim.claim_id}>
              <ProposalClaimSummary
                value={claim.value}
                graph={record.submission}
              />
            </li>
          ))}
        </ul>
      </details>
      <details>
        <summary>그대로인 관계 {same.length}</summary>
        <ul className={styles.claimList}>
          {same.map((claim: ProposalClaim): JSX.Element => (
            <li key={claim.claim_id}>
              <ProposalClaimSummary
                value={claim.value}
                graph={record.submission}
              />
            </li>
          ))}
        </ul>
      </details>
    </section>
  );
}
