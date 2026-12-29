import { memo } from 'react';
import type { JSX } from 'react';
import type {
  ProposalRecord,
  ProposalClaim,
} from '../model/analysisProposal.schema';
import styles from './ReviewAnalysisProposals.module.scss';
import {
  ProposalClaimDetails,
  ProposalGraphDetails,
} from './ProposalGraphDetails';
import { describeClaim } from './ProposalClaimSummary';
import type { ClaimParts } from './ProposalClaimSummary';

type ProposalComparisonProps = {
  previous: ProposalRecord;
  next: ProposalRecord;
};
type Described = {
  claim: ProposalClaim;
  parts: ClaimParts;
  key: string;
  label: string;
};

/** 같은 주장 ID가 여러 번 나오면 등장 순서대로 한 건씩만 짝짓습니다. */
function describeAll(record: ProposalRecord): Described[] {
  const counts = new Map<string, number>();
  return record.preview_claims.map((claim: ProposalClaim): Described => {
    const index = counts.get(claim.claim_id) ?? 0;
    counts.set(claim.claim_id, index + 1);
    const parts = describeClaim(claim.value, record.submission);
    return {
      claim,
      parts,
      key: `${claim.claim_id}:${index}`,
      label: JSON.stringify(parts),
    };
  });
}

type RelationRowProps = { item: Described; record?: ProposalRecord };

/** 표시 이름이 겹치는 변경 행은 한정 조건과 근거로 구별합니다. */
function RelationRow({ item, record }: RelationRowProps): JSX.Element {
  if (record)
    return (
      <li>
        <ProposalClaimDetails
          value={item.claim.value}
          graph={record.submission}
        />
      </li>
    );
  return (
    <li>
      <strong>{item.parts.subject}</strong> <span>{item.parts.relation} →</span>{' '}
      <strong>{item.parts.target}</strong>
    </li>
  );
}

/** 이전 추출과 새 추출을 "추가 · 사라짐 · 그대로" 세 묶음으로 비교합니다. */
export const ProposalComparison = memo(function ProposalComparison({
  previous,
  next,
}: ProposalComparisonProps): JSX.Element {
  const before = describeAll(previous);
  const after = describeAll(next);
  const labels = new Set<string>();
  const repeated = new Set<string>();
  for (const { label } of [...before, ...after]) {
    if (labels.has(label)) repeated.add(label);
    labels.add(label);
  }
  const beforeKeys = new Set(before.map((item: Described): string => item.key));
  const afterKeys = new Set(after.map((item: Described): string => item.key));
  const added = after.filter(
    (item: Described): boolean => !beforeKeys.has(item.key),
  );
  const removed = before.filter(
    (item: Described): boolean => !afterKeys.has(item.key),
  );
  const same = after.filter((item: Described): boolean =>
    beforeKeys.has(item.key),
  );
  return (
    <section aria-label="관계 추출 결과 비교">
      <h3>관계 추출 결과 비교</h3>
      <p>
        추가 {added.length} · 사라짐 {removed.length} · 그대로 {same.length}.
        근거 문장만 바뀐 관계는 사라짐과 추가로 나뉘어 보일 수 있습니다.
      </p>
      <section>
        <h4>추가된 관계 {added.length}</h4>
        <ul className={styles.claimList}>
          {added.map((item: Described): JSX.Element => (
            <RelationRow
              key={item.key}
              item={item}
              record={repeated.has(item.label) ? next : undefined}
            />
          ))}
        </ul>
      </section>
      <section>
        <h4>사라진 관계 {removed.length}</h4>
        <ul className={styles.claimList}>
          {removed.map((item: Described): JSX.Element => (
            <RelationRow
              key={item.key}
              item={item}
              record={repeated.has(item.label) ? previous : undefined}
            />
          ))}
        </ul>
      </section>
      <details>
        <summary>그대로인 관계 {same.length}</summary>
        <ul className={styles.claimList}>
          {same.map((item: Described): JSX.Element => (
            <RelationRow key={item.key} item={item} />
          ))}
        </ul>
      </details>
      <details>
        <summary>이전과 새 추출의 전체 내용·근거</summary>
        <h4>이전 추출</h4>
        <ProposalGraphDetails graph={previous.submission} />
        <h4>새 추출</h4>
        <ProposalGraphDetails graph={next.submission} />
      </details>
      <p>
        반영하면 관계가 새 버전으로 바뀌고, 이전에 확인한 관계의 검토 결과는 새
        버전으로 옮겨지지 않습니다.
      </p>
    </section>
  );
});
