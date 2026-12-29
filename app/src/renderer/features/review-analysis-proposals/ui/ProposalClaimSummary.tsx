import type { JSX } from 'react';
import type {
  KnowledgeJson,
  KnowledgeValue,
} from '@contracts/knowledge.contract';
import { extractedPredicateLabels } from '@renderer/shared/lib/relationPredicateLabels';

type ProposalClaimSummaryProps = {
  value: KnowledgeValue;
  graph?: KnowledgeValue | null;
};

/** 표시용 객체만 좁혀 읽고 원래 후보 데이터는 변경하지 않습니다. */
function objectValue(value: KnowledgeJson | undefined): KnowledgeValue | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value
    : null;
}

const relationLabels: Record<string, string> = {
  ...extractedPredicateLabels,
  produces: '생성',
};
export type ClaimParts = { subject: string; relation: string; target: string };

// 관계마다 개체 전체를 다시 읽지 않도록 개체 목록별 이름을 한 번만 모읍니다.
const entityLabels = new WeakMap<
  KnowledgeJson[],
  Map<KnowledgeJson, KnowledgeJson>
>();

/** 같은 ID가 여러 번 나오면 첫 항목의 이름을 씁니다. */
function labelsOf(
  entities: KnowledgeJson[],
): Map<KnowledgeJson, KnowledgeJson> {
  const known = entityLabels.get(entities);
  if (known) return known;
  const labels = new Map<KnowledgeJson, KnowledgeJson>();
  for (const item of entities) {
    const entity = objectValue(item);
    if (entity?.id !== undefined && !labels.has(entity.id))
      labels.set(entity.id, entity.label ?? null);
  }
  entityLabels.set(entities, labels);
  return labels;
}

/** 원문 앵커는 인용·위치를, 개체 참조는 실제 이름을 표시합니다. */
export function describeEndpoint(
  reference: KnowledgeJson | undefined,
  graph?: KnowledgeValue | null,
): string {
  const anchor = objectValue(reference);
  if (anchor?.kind === 'source_anchor' && typeof anchor.quote === 'string') {
    const location =
      typeof anchor.start_line === 'number' &&
      typeof anchor.end_line === 'number'
        ? ` · ${anchor.start_line}–${anchor.end_line}행`
        : '';
    return `${anchor.quote}${location}`;
  }
  const label =
    reference !== undefined && Array.isArray(graph?.entities)
      ? labelsOf(graph.entities).get(reference)
      : undefined;
  return typeof label === 'string' ? label : '이름 확인 필요';
}

/** 후보의 개체 참조는 이름으로 풀고 불명확한 값은 원문 인용으로 안내합니다. */
export function describeClaim(
  value: KnowledgeValue,
  graph?: KnowledgeValue | null,
): ClaimParts {
  const literal = value.value;
  const quote = objectValue(literal)?.quote;
  const target =
    value.object !== undefined
      ? describeEndpoint(value.object, graph)
      : typeof literal === 'string' ||
          typeof literal === 'number' ||
          typeof literal === 'boolean'
        ? String(literal)
        : typeof quote === 'string'
          ? quote
          : '값 확인 필요';
  const predicate = value.predicate ?? value.property;
  const relation =
    typeof predicate === 'string'
      ? (relationLabels[predicate] ?? predicate)
      : '관계';
  return { subject: describeEndpoint(value.subject, graph), relation, target };
}

/** 후보 한 줄을 "주체 · 관계 · 대상"으로 표시하며 원래 데이터는 바꾸지 않습니다. */
export function ProposalClaimSummary({
  value,
  graph,
}: ProposalClaimSummaryProps): JSX.Element {
  const { subject, relation, target } = describeClaim(value, graph);
  return (
    <span>
      {subject} → {relation} → {target}
    </span>
  );
}
