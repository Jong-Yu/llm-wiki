import type { ExplorationSeed } from './useOntologyExploration';
import { conceptKey } from './buildOntologyGraph';

/** 문서와 개체 ID로 만든 지도 키입니다. */
export function rowKey(concept: ExplorationSeed['concept']): string {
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
      (concept: ExplorationSeed['concept']): boolean =>
        rowKey(concept) === targetKey,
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
