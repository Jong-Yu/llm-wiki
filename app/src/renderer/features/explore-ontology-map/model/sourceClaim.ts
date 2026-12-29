import type {
  KnowledgeClaim,
  KnowledgeJson,
  KnowledgeValue,
} from '@contracts/knowledge.contract';
import { valueObject } from './buildOntologyGraph';

/** 전문가 정책과 독립 관계에는 원문 주장을 승인하는 명령을 보내지 않습니다. */
export function isSourceClaim(claim: KnowledgeClaim): boolean {
  return (
    claim.decision !== 'policy' &&
    !claim.authored_event_id &&
    !claim.policy_event_id &&
    valueObject(claim.reviewed_value.provenance)?.kind !== 'expert_policy'
  );
}

/** 저장 형식의 인용 위치와 status만 입력 형식으로 되돌리고 다른 의미 필드는 모두 보존합니다. */
export function assertionInput(value: KnowledgeJson): KnowledgeJson {
  if (Array.isArray(value))
    return value.map((item: KnowledgeJson): KnowledgeJson =>
      assertionInput(item),
    );
  if (value === null || typeof value !== 'object') return value;
  const result: KnowledgeValue = {};
  for (const [key, item] of Object.entries(value)) {
    if (key === 'status') continue;
    const evidence = key === 'evidence' ? valueObject(item) : null;
    result[key] =
      typeof evidence?.quote === 'string'
        ? evidence.quote
        : assertionInput(item);
  }
  return result;
}

/** 관계선 판단 칸에 보일 원문 인용과 줄 번호를 꺼냅니다. */
export function edgeEvidence(value: KnowledgeValue): {
  quote: string | null;
  line: number | null;
} {
  const evidence = value.evidence;
  if (typeof evidence === 'string') return { quote: evidence, line: null };
  if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence))
    return { quote: null, line: null };
  const record = evidence as Record<string, unknown>;
  const quote = typeof record.quote === 'string' ? record.quote : null;
  const raw = record.line ?? record.start_line ?? record.line_start;
  return { quote, line: typeof raw === 'number' ? raw : null };
}

/** 후보를 그대로 수용할 때 서버가 검증하는 현재 주장의 인용을 확인합니다. */
export function needsCandidateQuote(claim: KnowledgeClaim): boolean {
  return (
    claim.collection === 'relation_candidates' &&
    !edgeEvidence(claim.reviewed_value).quote?.trim()
  );
}
