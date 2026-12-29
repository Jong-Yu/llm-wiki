import type {
  OntologyMapConcept,
  OntologyMapEdge,
  OntologyMapSourceAnchor,
  OntologyNeighborPage,
} from '@contracts/ontologyExploration.contract';
import { explorationEndpointKey } from './explorationGraph';
import type { ExplorationSeed } from './ontologyMap.types';
import { conceptKey } from './buildOntologyGraph';

/** 문서와 개체 ID로 만든 지도 키입니다. */
export function rowKey(concept: OntologyMapConcept): string {
  return conceptKey(concept.document, concept.entity_id);
}

/** 이미 읽은 개체가 속한 주제를 찾아 무관한 현재 초점을 이동 출발점으로 쓰지 않습니다. */
export function explorationTopicKey(
  items: ExplorationSeed[],
  targetKey: string,
  preferredKey: string | null,
): string | null {
  const direct = items.find(
    (seed: ExplorationSeed): boolean => rowKey(seed.concept) === targetKey,
  );
  if (direct) return targetKey;
  const containsTarget = (seed: ExplorationSeed): boolean =>
    seed.concepts.some(
      (concept: OntologyMapConcept): boolean => rowKey(concept) === targetKey,
    );
  const preferred = items.find(
    (seed: ExplorationSeed): boolean => rowKey(seed.concept) === preferredKey,
  );
  if (preferred && containsTarget(preferred)) return preferredKey;
  const containing = items.find(containsTarget);
  return containing ? rowKey(containing.concept) : null;
}

/** 관계 이동은 현재 주제의 중심만 교체하고, 검색 추가는 별도 주제를 유지합니다. */
export function applyExplorationSeed(
  items: ExplorationSeed[],
  next: ExplorationSeed,
  replaceKey: string | null = null,
): ExplorationSeed[] {
  const nextKey = rowKey(next.concept);
  if (
    replaceKey &&
    !items.some(
      (seed: ExplorationSeed): boolean => rowKey(seed.concept) === replaceKey,
    )
  )
    return items;
  const result: ExplorationSeed[] = [];
  let inserted = false;
  for (const seed of items) {
    const key = rowKey(seed.concept);
    if (key === replaceKey || key === nextKey) {
      if (!inserted) {
        result.push(next);
        inserted = true;
      }
    } else if (
      seed.concept.document !== next.concept.document ||
      seed.concept.ref.state_revision === next.concept.ref.state_revision
    )
      result.push(seed);
  }
  if (!inserted) result.push(next);
  return result;
}

/** 관계 페이지의 문서 해시를 전체 검색 해시로 비교하지 않고 관측 당시 검색 기준을 보관합니다. */
export function explorationSeedFromPage(
  concept: OntologyMapConcept,
  page: OntologyNeighborPage,
  previous: ExplorationSeed | null,
  searchIndex: string | null,
): ExplorationSeed | null {
  const current = page.concepts.find(
    (row: OntologyMapConcept): boolean =>
      row.entity_id === concept.entity_id && row.document === concept.document,
  );
  const widening = page.depth === 2;
  if (
    !current ||
    current.ref.state_revision !== concept.ref.state_revision ||
    (widening &&
      (!previous ||
        page.next_cursor !== null ||
        previous.concept.document !== concept.document ||
        previous.concept.entity_id !== concept.entity_id ||
        previous.concept.ref.state_revision !== concept.ref.state_revision))
  )
    return null;
  const conceptRows = new Map<string, OntologyMapConcept>();
  const edgeRows = new Map<string, OntologyMapEdge>();
  const anchorRows = new Map<string, OntologyMapSourceAnchor>();
  for (const row of [...(previous?.concepts ?? []), ...page.concepts])
    conceptRows.set(rowKey(row), row);
  for (const row of [...(previous?.edges ?? []), ...page.edges])
    edgeRows.set(row.key, row);
  for (const row of [...(previous?.anchors ?? []), ...(page.anchors ?? [])])
    anchorRows.set(explorationEndpointKey(row), row);
  return {
    concept: current,
    concepts: [...conceptRows.values()],
    anchors: [...anchorRows.values()],
    edges: [...edgeRows.values()],
    cursor: widening && previous ? previous.cursor : page.next_cursor,
    total: widening && previous ? previous.total : page.total,
    coverage: widening && previous ? previous.coverage : page.coverage,
    expansion:
      widening && previous
        ? {
            incomplete:
              page.total > page.edges.length ||
              page.coverage.truncated ||
              !page.coverage.complete,
            directRead: previous.expansion?.directRead ?? previous.edges.length,
          }
        : previous?.expansion && {
            ...previous.expansion,
            directRead: previous.expansion.directRead + page.edges.length,
          },
    stale: false,
    indexRevision: searchIndex,
  };
}

/** 실제 전체 검색 기준의 변경이나 명시적 판본 오류가 있을 때만 새로 읽기를 안내합니다. */
export function explorationSeedIsStale(
  seed: ExplorationSeed,
  searchIndex: string | null,
): boolean {
  return (
    seed.stale ||
    Boolean(
      searchIndex && seed.indexRevision && seed.indexRevision !== searchIndex,
    )
  );
}
