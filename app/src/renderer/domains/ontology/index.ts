import type {
  KnowledgeClaim,
  KnowledgeJson,
} from '@contracts/knowledge.contract';
import { relationPredicateLabel } from '@renderer/shared/lib/relationPredicateLabels';

/** 응답에 명시된 이름만 사용하고 개체 참조 문자열을 이름으로 추정하지 않습니다. */
function explicitLabel(value: KnowledgeJson | undefined): string {
  if (typeof value === 'string')
    return /[\s\u0080-\uffff]/.test(value) ? value : '';
  if (!value || typeof value !== 'object' || Array.isArray(value)) return '';
  if (value.kind === 'source_anchor' && typeof value.start_line === 'number')
    return `원문 ${value.start_line}행`;
  const label = value.label ?? value.name;
  return typeof label === 'string' ? label : '';
}

/** 같은 판본에서 조회한 이름과 검토 값을 함께 사용해 할 일과 채팅에서 같은 주장을 보여 줍니다. */
export function claimTitle(
  claim: KnowledgeClaim,
  labels: { subject_label?: string; object_label?: string },
): { title: string; named: boolean; object: string; context: string } {
  const value = claim.reviewed_value;
  const collectionLabel =
    claim.collection === 'relation_candidates'
      ? '연결 후보'
      : claim.collection === 'attributes'
        ? '속성'
        : '원문 주장';
  const predicate = value.predicate ?? value.property;
  const subject =
    labels.subject_label ??
    (typeof value.subject_label === 'string'
      ? value.subject_label
      : explicitLabel(value.subject));
  const object =
    labels.object_label ??
    (typeof value.object_label === 'string'
      ? value.object_label
      : claim.collection === 'attributes' &&
          (typeof value.value === 'string' || typeof value.value === 'number')
        ? [
            String(value.value),
            typeof value.unit === 'string' ? value.unit.trim() : '',
          ]
            .filter(Boolean)
            .join(' ')
        : explicitLabel(value.object));
  const namedTitle = [
    subject || collectionLabel,
    typeof predicate === 'string' ? relationPredicateLabel(predicate) : '',
    object,
  ]
    .filter(Boolean)
    .join(subject && object ? ' → ' : ' · ');
  const details = value.qualifiers;
  const qualifiers =
    details && typeof details === 'object' && !Array.isArray(details)
      ? details
      : value;
  const condition = qualifiers.condition;
  const context = [
    typeof condition === 'string' && condition.trim(),
    qualifiers.polarity === 'negative' && '부정',
  ]
    .filter(Boolean)
    .join(' · ');
  return {
    title: context ? namedTitle + ' (' + context + ')' : namedTitle,
    named: Boolean(subject || object),
    object,
    context,
  };
}

/**
 * 근거로 판단할 수 없어 사람의 판단을 기다리는 주장인지 봅니다(D-199).
 * 원문 근거가 있는 관계·속성은 판단 기록이 없어도 쓰므로 기다리는 수에 넣지 않습니다.
 */
export function awaitsJudgment(claim: {
  collection: string;
  decision: string;
}): boolean {
  return (
    claim.decision === 'unreviewed' &&
    claim.collection === 'relation_candidates'
  );
}
