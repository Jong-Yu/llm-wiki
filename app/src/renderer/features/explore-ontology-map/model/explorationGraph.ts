import type {
  OntologyMapConcept,
  OntologyMapEdge,
  OntologyMapEndpoint,
  OntologyMapSourceAnchor,
} from '@contracts/ontologyExploration.contract';
import { conceptKey, predicateText, valueObject } from './buildOntologyGraph';
import { ontologyQualifications } from './ontologyQualifications';
import { sourceAnchorLabel } from './sourceAnchors';
import type {
  ExplorationSeed,
  MapAssertion,
  MapConcept,
  MapEdge,
  OntologyCanvasGraph,
  OntologyGraph,
} from './ontologyMap.types';

/** 의미 한정어는 짧은 지도 이름에도 남겨 가능·부정을 확정 주장으로 보이지 않게 합니다. */
export function explorationLabel(
  edge: Pick<
    OntologyMapEdge,
    'label' | 'polarity' | 'modality' | 'conditional'
  >,
): string {
  const flags = ontologyQualifications({
    polarity: edge.polarity,
    modality: edge.modality,
    condition: edge.conditional ? true : null,
  });
  return `${predicateText(edge.label)}${flags.length ? ` · ${flags.join(' · ')}` : ''}`;
}

/** 가벼운 개체 투영을 지도 타입으로 바꾸며 문서·개체 식별자를 유지합니다. */
function explorationConcept(
  concept: OntologyMapConcept,
  relationCount?: number,
): MapConcept {
  return {
    key: conceptKey(concept.document, concept.entity_id),
    document: concept.document,
    entity: { id: concept.entity_id, label: concept.name, type: concept.type },
    ...(relationCount === undefined ? {} : { relationCount }),
  };
}

/** 원문 위치와 실제 개체 ID의 이름 공간을 분리해 같은 문자열도 합치지 않습니다. */
export function explorationEndpointKey(endpoint: OntologyMapEndpoint): string {
  return 'anchor_id' in endpoint
    ? JSON.stringify([endpoint.document, 'source_anchor', endpoint.anchor_id])
    : conceptKey(endpoint.document, endpoint.entity_id);
}

/** 전체 문서의 같은 판본에서 확인한 관계만 경량 지도의 상세 대상이 됩니다. */
export function matchesExplorationProjection(
  edge: OntologyMapEdge,
  assertion: MapAssertion,
): boolean {
  return (
    assertion.document === edge.document &&
    assertion.knowledge.stateRevision === edge.ref.state_revision &&
    assertion.knowledge.sourceRevision === edge.ref.source_revision &&
    (edge.claim_id !== null && assertion.claim !== null
      ? assertion.claim.claim_id === edge.claim_id
      : assertion.key ===
        JSON.stringify([edge.document, edge.collection, edge.collection_index]))
  );
}

/** 요약 위치를 인용으로 가장하지 않고 같은 관계의 정확한 끝점에서 원문 상세를 찾습니다. */
export function resolveExplorationAnchor(
  anchor: OntologyMapSourceAnchor,
  edges: OntologyMapEdge[],
  graph: OntologyGraph,
): MapConcept | undefined {
  const resolved = new Map<string, MapConcept>();
  for (const edge of edges) {
    if (
      edge.document !== anchor.document ||
      edge.ref.state_revision !== anchor.ref.state_revision ||
      edge.ref.source_revision !== anchor.source_revision
    )
      continue;
    for (const side of ['subject', 'object'] as const) {
      const endpoint = edge[side];
      if (
        !('anchor_id' in endpoint) ||
        endpoint.document !== anchor.document ||
        endpoint.anchor_id !== anchor.anchor_id
      )
        continue;
      for (const assertion of graph.assertions) {
        if (!matchesExplorationProjection(edge, assertion)) continue;
        const concept = graph.concepts.find(
          (item: MapConcept): boolean => item.key === assertion[side],
        );
        const value = valueObject(concept?.entity.anchor);
        if (
          concept &&
          value?.kind === 'source_anchor' &&
          value.document === anchor.document &&
          value.source_revision === anchor.source_revision &&
          value.start_line === anchor.start_line &&
          value.end_line === anchor.end_line &&
          value.occurrence === anchor.occurrence
        )
          resolved.set(concept.key, concept);
      }
    }
  }
  return resolved.size === 1 ? resolved.values().next().value : undefined;
}

/** 시작점별로 읽은 페이지를 보관해 중복 관계와 같은 이름의 타 문서 개체를 구분합니다. */
export function graphFromSeeds(seeds: ExplorationSeed[]): OntologyCanvasGraph {
  const concepts = new Map<string, MapConcept>();
  const edges = new Map<string, MapEdge>();
  for (const seed of seeds) {
    for (const concept of seed.concepts) {
      const item = explorationConcept(concept);
      concepts.set(item.key, item);
    }
    for (const anchor of seed.anchors ?? []) {
      const key = explorationEndpointKey(anchor);
      concepts.set(key, {
        key,
        document: anchor.document,
        entity: {
          id: key,
          label: sourceAnchorLabel({
            kind: 'source_anchor',
            start_line: anchor.start_line,
            end_line: anchor.end_line,
          }),
          type: '원문 근거',
        },
        sourceAnchor: anchor,
      });
    }
    for (const edge of seed.edges) {
      edges.set(edge.key, {
        key: edge.key,
        document: edge.document,
        subject: explorationEndpointKey(edge.subject),
        object: explorationEndpointKey(edge.object),
        label: explorationLabel(edge),
        origin:
          edge.collection === 'relation_candidates'
            ? 'candidate'
            : edge.origin === 'machine'
              ? 'machine'
              : 'expert',
        collection:
          edge.collection === 'relation_candidates'
            ? 'relation_candidates'
            : 'relations',
      });
    }
  }
  for (const seed of seeds) {
    const focus = explorationConcept(seed.concept, seed.total);
    concepts.set(focus.key, focus);
  }
  return { concepts: [...concepts.values()], assertions: [...edges.values()] };
}
