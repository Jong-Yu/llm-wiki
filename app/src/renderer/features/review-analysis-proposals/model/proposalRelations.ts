import type { KnowledgeValue } from '@contracts/knowledge.contract';
import { candidateRefSchema } from './analysisProposal.schema';
import type {
  ProposalClaim,
  ProposalRecord,
  ProposalValidation,
} from './analysisProposal.schema';

export type ProposalRelations = {
  added: ProposalClaim[];
  removed: ProposalClaim[];
  same: ProposalClaim[];
  undecidedIds: string[];
  decisionLabels: Map<string, string | null>;
};
/** 서버의 비교 구분과 최신 판단을 한 번 집계해 건수·행·반영 조건에서 공유합니다. */
export function proposalRelations(
  record: ProposalRecord | null,
): ProposalRelations {
  const result: ProposalRelations = {
    added: [],
    removed: record?.missing_claims ?? [],
    same: [],
    undecidedIds: [],
    decisionLabels: new Map(),
  };
  if (!record) return result;
  const previousIds = new Set(
    record.basis.previous.claims.map(
      (claim: ProposalClaim): string => claim.claim_id,
    ),
  );
  const proposed = new Set<string>();
  for (const claim of record.preview_claims) {
    proposed.add(claim.claim_id);
    (previousIds.has(claim.claim_id) ? result.same : result.added).push(claim);
  }
  const resolved = new Set<string>();
  for (const binding of record.resolution_bindings ?? [])
    if (proposed.has(binding.new_claim_id)) resolved.add(binding.decision_id);
  const latestDecisions = new Map<unknown, KnowledgeValue>();
  for (const decision of record.decisions)
    latestDecisions.set(decision.old_claim_id, decision);
  for (const claim of result.removed) {
    const decision = latestDecisions.get(claim.claim_id);
    let label: string | null = null;
    // 제외는 당시 전체 후보에만, 복구와 명시 대응은 최종 후보에 남은 관계에만 유효합니다.
    if (decision?.action === 'exclude') {
      const ref = candidateRefSchema.safeParse(decision.candidate_ref).data;
      if (
        ref &&
        ref.candidate_id === record.candidate_ref?.candidate_id &&
        ref.candidate_revision === record.candidate_ref.candidate_revision
      )
        label = '이번 비교에서 제외';
    } else if (
      decision?.action === 'keep' &&
      typeof decision.new_claim_id === 'string' &&
      proposed.has(decision.new_claim_id)
    )
      label = '복구 초안';
    else if (
      decision?.action === 'reextract' &&
      typeof decision.decision_id === 'string' &&
      resolved.has(decision.decision_id)
    )
      label = '다시 추출한 관계와 연결';
    if (!label) result.undecidedIds.push(claim.claim_id);
    result.decisionLabels.set(claim.claim_id, label);
  }
  return result;
}

/** 현재 후보와 정확히 같은 서버 검사가 통과일 때만 참입니다. */
export function automaticCheckPassed(
  record: ProposalRecord,
  validation: ProposalValidation | null,
): boolean {
  return (
    !!validation &&
    validation.automatic === 'passed' &&
    validation.proposal_id === record.proposal_id &&
    validation.state_revision === record.state_revision &&
    validation.candidate_ref.candidate_revision ===
      record.candidate_ref?.candidate_revision
  );
}
