import type { JSX } from 'react';
import type { CleanupItem } from '@contracts/ontologyCleanup.contract';
import type { KnowledgeJson } from '@contracts/knowledge.contract';
import { Badge } from '@renderer/shared/ui/kit';
import { predicateText, valueObject } from '../model/buildOntologyGraph';
import { ontologyEndpointLabel } from '../model/ontologyLabels';

/** ‘주체 → 관계 → 대상’ 한 줄 이름입니다. */
export function relationTitle(
  value: KnowledgeJson | undefined,
  entities: readonly KnowledgeJson[],
): string {
  const claim = valueObject(value) || {};
  return `${ontologyEndpointLabel(claim.subject, entities)} → ${predicateText(claim.predicate)} → ${ontologyEndpointLabel(claim.object, entities)}`;
}

/** 시안 OD-08: 정리 한 줄(배지 · 관계 이름 · 왜 정리하는지). */
export function OntologyCleanupItem({
  item,
}: {
  item: CleanupItem;
}): JSX.Element {
  const entities = Array.isArray(item.target.entities)
    ? item.target.entities
    : [];
  const candidate = item.collection === 'relation_candidates';
  return (
    <div
      data-slot="cleanup-item"
      className="flex items-center gap-3 rounded-lg border p-3"
    >
      <Badge variant="destructive">지우기</Badge>
      <div className="grid min-w-0">
        <span className="truncate font-medium">
          {relationTitle(item.target.claim, entities)}
        </span>
        <span className="text-sm text-muted-foreground">
          {item.kind === 'archive_rejected'
            ? `반려된 ${candidate ? '연결 후보' : '관계'}`
            : '근거 문장이 바뀌어 지난 판단이 맞지 않음'}
        </span>
      </div>
    </div>
  );
}
