import { memo, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { JSX, KeyboardEvent, ReactNode, RefObject } from 'react';
import type { KnowledgeValue } from '@contracts/knowledge.contract';
import { valueObject } from '../model/buildOntologyGraph';
import {
  attributeRowHeight,
  cardBaseHeight,
} from '../model/buildOntologyLayout';
import type {
  LayoutEdge,
  LayoutNode,
  OntologyLayout,
} from '../model/buildOntologyLayout';
import { ontologyTypes, ontologyValueLabel } from '../model/ontologyLabels';
import type {
  MapConcept,
  MapEdge,
  OntologyCanvasGraph,
} from '../model/ontologyMap.types';
import { typeColor, typeIcon } from '../model/ontologyMapStyle';
import { OntologyConceptCard } from './OntologyConceptCard';
import { OntologyGraphEdges } from './OntologyGraphEdges';

type OntologyMapSceneProps = {
  graph: OntologyCanvasGraph;
  layout: OntologyLayout;
  /** 보이는 범위나 방향이 바뀌면 달라집니다. 사라진 카드의 강조를 남기지 않습니다. */
  rangeKey: string;
  nodeElements: RefObject<Map<string, HTMLButtonElement>>;
  selectedKey: string | null;
  selectedConceptKey: string | null;
  /** 관계선을 고르거나 가리킬 때 이어지지 않은 카드·선을 흐리게 합니다. */
  dimAroundEdge: boolean;
  onSelectAssertion: (assertion: MapEdge) => void;
  onSelectConcept: (concept: MapConcept) => void;
  onMoveConcept: (concept: MapConcept) => void;
  edgePopover: ((edge: MapEdge) => ReactNode) | undefined;
  documentCounts: ReadonlyMap<string, number> | undefined;
};
type CardFacts = {
  degree: Map<string, number>;
  attributes: Map<string, [string, string][]>;
};
/** 단일 클릭은 더블클릭과 구분하려고 짧게 기다린 뒤 상세를 엽니다. */
const clickDelay = 180;
/** 포인터가 잠깐 벗어나도 강조가 깜빡이지 않게 해제를 늦춥니다. */
const leaveDelay = 250;

/** 카드와 관계선, 그 위의 강조와 누르기를 맡습니다. 지도를 끌거나 확대하는 동안에는 다시 그리지 않습니다. */
export const OntologyMapScene = memo(function OntologyMapScene({
  graph,
  layout,
  rangeKey,
  nodeElements,
  selectedKey,
  selectedConceptKey,
  dimAroundEdge,
  onSelectAssertion,
  onSelectConcept,
  onMoveConcept,
  edgePopover,
  documentCounts,
}: OntologyMapSceneProps): JSX.Element {
  const [hoverNode, setHoverNode] = useState<string | null>(null);
  const [hoverEdge, setHoverEdge] = useState<string | null>(null);
  const [shownRange, setShownRange] = useState(rangeKey);
  if (shownRange !== rangeKey) {
    setShownRange(rangeKey);
    setHoverNode(null);
    setHoverEdge(null);
  }
  const clickTimer = useRef<number | undefined>(undefined);
  const nodeLeaveTimer = useRef<number | undefined>(undefined);
  const edgeLeaveTimer = useRef<number | undefined>(undefined);
  const marker = useId();
  /** 카드의 속성 줄과 아래 줄의 관계 수입니다. 부분 조회가 알려 준 전체 수가 있으면 그것을 씁니다. */
  const { degree, attributes } = useMemo((): CardFacts => {
    const degree = new Map<string, number>();
    const attributes = new Map<string, [string, string][]>();
    const seen = new Set<string>();
    for (const edge of graph.assertions) {
      if (seen.has(edge.key)) continue;
      seen.add(edge.key);
      if (edge.collection === 'attributes') {
        const value =
          'value' in edge
            ? (edge as MapEdge & { value: KnowledgeValue }).value.value
            : undefined;
        const row: [string, string] = [edge.label, ontologyValueLabel(value)];
        const rows = attributes.get(edge.subject);
        if (rows) rows.push(row);
        else attributes.set(edge.subject, [row]);
        continue;
      }
      degree.set(edge.subject, (degree.get(edge.subject) ?? 0) + 1);
      if (edge.object !== null && edge.object !== edge.subject)
        degree.set(edge.object, (degree.get(edge.object) ?? 0) + 1);
    }
    return { degree, attributes };
  }, [graph]);
  /** 카드 아래 ‘문서 N’(시안 OE · OD): 같은 이름의 개념이 나오는 문서 수입니다. 문서 지도는 문서 전체에서 센 값을 받고,
   *  탐색 지도는 지금 지도에 읽어 온 개념에서 셉니다. */
  const conceptDocuments = useMemo((): ReadonlyMap<string, number> => {
    if (documentCounts) return documentCounts;
    const documents = new Map<string, Set<string>>();
    for (const concept of graph.concepts) {
      const set = documents.get(concept.entity.label) ?? new Set<string>();
      set.add(concept.document);
      documents.set(concept.entity.label, set);
    }
    return new Map(
      [...documents].map(
        ([label, set]: [string, Set<string>]): [string, number] => [
          label,
          set.size,
        ],
      ),
    );
  }, [graph, documentCounts]);
  // 개념 종류가 한 가지뿐이면 색이 아무것도 구분하지 못하므로 같은 중립 색으로 둡니다.
  const mixedTypes = useMemo(
    (): boolean =>
      new Set(
        graph.concepts.map(
          (concept: MapConcept): string => concept.entity.type,
        ),
      ).size > 1,
    [graph],
  );
  // 강조 기준은 마우스를 올린 개념, 없으면 상세에 열어 둔 개념입니다.
  const emphasis = hoverNode ?? selectedConceptKey;
  const picked = layout.edges.find(
    (edge: LayoutEdge): boolean => edge.key === selectedKey,
  );
  const filtering =
    !!emphasis || (dimAroundEdge && (!!picked || hoverEdge !== null));
  const active = new Set<string>();
  const states = new Map<string, { on: boolean; show: boolean }>();
  for (const edge of layout.edges) {
    const touch =
      !!emphasis && (edge.from === emphasis || edge.to === emphasis);
    const on =
      !filtering || touch || hoverEdge === edge.key || picked?.key === edge.key;
    if (on) {
      active.add(edge.from);
      active.add(edge.to);
    }
    // 개념을 가리키는 동안에는 그 개념의 관계 이름만 남깁니다.
    states.set(edge.key, { on, show: !(emphasis && !touch) });
  }

  useEffect(
    (): (() => void) => (): void => {
      window.clearTimeout(clickTimer.current);
      window.clearTimeout(nodeLeaveTimer.current);
      window.clearTimeout(edgeLeaveTimer.current);
    },
    [],
  );

  /** 개념 위로 포인터가 올라가면 그 개념의 관계만 강조하고, 벗어나면 잠시 뒤 해제합니다. */
  function enterNode(key: string): void {
    window.clearTimeout(nodeLeaveTimer.current);
    setHoverNode(key);
  }
  function leaveNode(): void {
    window.clearTimeout(nodeLeaveTimer.current);
    nodeLeaveTimer.current = window.setTimeout(
      (): void => setHoverNode(null),
      leaveDelay,
    );
  }
  /** 관계선과 관계 이름 위의 강조 수명은 개념과 따로 관리해 서로 해제하지 않게 합니다. */
  function enterEdge(key: string): void {
    window.clearTimeout(edgeLeaveTimer.current);
    setHoverEdge(key);
  }
  function leaveEdge(): void {
    window.clearTimeout(edgeLeaveTimer.current);
    edgeLeaveTimer.current = window.setTimeout(
      (): void => setHoverEdge(null),
      leaveDelay,
    );
  }

  /** 한 번 누름은 더블클릭이 아님을 확인한 뒤 상세로, 두 번 누름은 중심 이동으로 보냅니다. */
  function clickConcept(concept: MapConcept): void {
    window.clearTimeout(clickTimer.current);
    clickTimer.current = window.setTimeout(
      (): void => onSelectConcept(concept),
      clickDelay,
    );
  }
  function doubleClickConcept(concept: MapConcept): void {
    window.clearTimeout(clickTimer.current);
    if (
      concept.sourceAnchor ||
      valueObject(concept.entity.anchor)?.kind === 'source_anchor'
    )
      onSelectConcept(concept);
    else onMoveConcept(concept);
  }
  /** Shift+Enter는 더블클릭의 키보드 대안이며 Enter·Space는 상세를 엽니다. */
  function keyConcept(
    event: KeyboardEvent<HTMLButtonElement>,
    concept: MapConcept,
  ): void {
    if (event.key === 'Enter' && event.shiftKey) {
      event.preventDefault();
      doubleClickConcept(concept);
    }
  }

  /** 노드는 같은 문서·개체 참조를 상세 선택으로 전달합니다. 시안 OE: 유형 머리 · 이름 · 관계/속성 수. */
  function renderConcept(node: LayoutNode): JSX.Element {
    const dim = filtering && !active.has(node.key) && !node.topic;
    const type = node.concept.entity.type;
    // 고정 9가지 밖의 유형은 종류가 하나뿐이면 중립 색으로 둡니다.
    const color =
      mixedTypes ||
      ontologyTypes.some(
        (item: { value: string }): boolean => item.value === type,
      )
        ? typeColor(type)
        : 'var(--wiki-color-text-secondary)';
    const relationTotal =
      node.concept.relationCount ?? degree.get(node.key) ?? 0;
    return (
      <OntologyConceptCard
        key={node.key}
        node={node}
        nodeElements={nodeElements}
        picked={selectedConceptKey === node.key}
        dim={dim}
        hoverNode={hoverNode}
        clickConcept={clickConcept}
        doubleClickConcept={doubleClickConcept}
        keyConcept={keyConcept}
        enterNode={enterNode}
        leaveNode={leaveNode}
        color={color}
        TypeIcon={typeIcon(type)}
        attributes={
          // 카드 높이에 들어가는 속성 줄(이름 · 값)만 보입니다.
          attributes
            .get(node.key)
            ?.slice(
              0,
              Math.floor((node.height - cardBaseHeight) / attributeRowHeight),
            ) ?? []
        }
        relationTotal={relationTotal}
        documentCount={conceptDocuments.get(node.concept.entity.label) ?? 1}
      />
    );
  }

  return (
    <OntologyGraphEdges
      layout={layout}
      marker={marker}
      states={states}
      hoverEdge={hoverEdge}
      selectedKey={selectedKey}
      enterEdge={enterEdge}
      leaveEdge={leaveEdge}
      onSelectAssertion={onSelectAssertion}
      renderConcept={renderConcept}
      edgePopover={edgePopover}
    />
  );
});
