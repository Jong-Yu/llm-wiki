import { Minus, Plus } from 'lucide-react';
import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import type { JSX, ReactNode } from 'react';
import type {
  MapEdge,
  MapConcept,
  OntologyCanvasGraph,
} from '../model/ontologyMap.types';
import { buildExplorationLayout } from '../model/buildExplorationLayout';
import {
  buildOntologyLayout,
  buildOverviewLayout,
} from '../model/buildOntologyLayout';
import type {
  LayoutEdge,
  LayoutNode,
  OntologyDepth,
  OntologyLayout,
} from '../model/buildOntologyLayout';
import { Button, ScreenNotices } from '@renderer/shared/ui/kit';
import { cn } from '@renderer/shared/lib/cn';
import { OntologyMapScene } from './OntologyMapScene';
import { OntologyMapToolbar } from './OntologyMapToolbar';
import type { DocumentMapView, ExplorationView } from './OntologyMapToolbar';
import type { Direction } from '../model/ontologyMapStyle';
import { useMapCamera } from '../model/useMapCamera';
import type { MapView } from '../model/useMapCamera';

type OntologyGraphCanvasProps = {
  /** 지도 머리글 왼쪽에 놓는 선택 개념 표시입니다. */
  heading: ReactNode;
  /** 현재 지도 범위의 조회 안내는 지도 머리글 아래에 둡니다. */
  notices?: ReactNode;
  exploration?: ExplorationView;
  graph: OntologyCanvasGraph;
  focus: MapConcept;
  /** 상세에 열려 있는 관계의 키입니다. */
  selectedKey: string | null;
  /** 상세에 열려 있는 개념의 키입니다. */
  selectedConceptKey: string | null;
  /** 오른쪽 상세가 지도 위에 겹쳐 가리는 폭(px)이며 0이면 가리지 않습니다. */
  coveredRight: number;
  onSelectAssertion: (assertion: MapEdge) => void;
  /** 카드를 한 번 누르면 상세만 열고 지도의 중심은 바꾸지 않습니다. */
  onSelectConcept: (concept: MapConcept) => void;
  /** 카드를 두 번 누르거나 Shift+Enter로 그 개념을 지도의 중심으로 옮깁니다. */
  onMoveConcept: (concept: MapConcept) => void;
  /** 관계 이름 걸러보기를 바꾸면 사라질 수 있는 선택을 닫습니다. */
  onClearSelection: () => void;
  memory: Map<string, OntologyGraphView>;
  /** 고른 관계 이름 아래에 띄우는 판단 칸입니다(시안 OD-01 선 위에서 판단). */
  edgePopover?: (edge: MapEdge) => ReactNode;
  documentMap?: DocumentMapView;
  /** 개념 이름별로 나오는 문서 수(시안 카드 ‘문서 N’). 없으면 속성 수를 보입니다. */
  documentCounts?: ReadonlyMap<string, number>;
};
export type OntologyGraphView = {
  view: MapView;
  depth: OntologyDepth;
  direction: Direction;
};
/** 카드의 한가운데 좌표입니다. */
function cardCenter(node: LayoutNode): { x: number; y: number } {
  return { x: node.x + node.width / 2, y: node.y + node.height / 2 };
}
/** 선택 개념 변경은 표시 수명만 새로 시작하며 원본 그래프의 범위를 바꾸지 않습니다. */
export function OntologyGraphCanvas(
  props: OntologyGraphCanvasProps,
): JSX.Element {
  const memoryKey = props.exploration
    ? 'exploration'
    : props.documentMap?.overview
      ? 'overview'
      : props.focus.key;
  return (
    <OntologyGraphViewport key={memoryKey} {...props} memoryKey={memoryKey} />
  );
}

/** 선택 개념 주변 관계를 모두 펼쳐 보이고 사용자가 지정한 배율은 창 크기가 바뀌어도 유지합니다. */
function OntologyGraphViewport({
  heading,
  notices,
  exploration,
  graph,
  focus,
  selectedKey,
  selectedConceptKey,
  coveredRight,
  onSelectAssertion,
  onSelectConcept,
  onMoveConcept,
  onClearSelection,
  memory,
  memoryKey,
  edgePopover,
  documentMap,
  documentCounts,
}: OntologyGraphCanvasProps & { memoryKey: string }): JSX.Element {
  const overview = documentMap?.overview ?? false;
  const remembered = memory.get(memoryKey);
  const [depth, setDepth] = useState<OntologyDepth>(remembered?.depth ?? 1);
  // 직접 이웃만 읽은 새 주제는 한 단계부터 보이고, 이미 넓힌 주제끼리 초점을 옮기면 범위를 유지합니다.
  if (depth === 2 && exploration?.canExpand && !exploration.loading)
    setDepth(1);
  const [direction, setDirection] = useState<Direction>(
    remembered?.direction ?? 'all',
  );
  const nodeElements = useRef(new Map<string, HTMLButtonElement>());
  const previousFocus = useRef(focus.key);
  const previousTopicCount = useRef(exploration?.seeds.length ?? 0);
  const seedKeys = exploration?.seeds;
  /** 방향은 그리기 전에 걸러 배치가 빈자리 없이 다시 잡히게 합니다. 원본 그래프는 바꾸지 않습니다. */
  const shownGraph = useMemo((): OntologyCanvasGraph => {
    if (direction === 'all') return graph;
    const centers = new Set([focus.key, ...(seedKeys ?? [])]);
    return {
      ...graph,
      assertions: graph.assertions.filter((edge: MapEdge): boolean => {
        if (edge.collection === 'attributes') return true;
        const center = direction === 'in' ? edge.subject : edge.object;
        return center === null || !centers.has(center);
      }),
    };
  }, [graph, focus.key, seedKeys, direction]);
  const layout = useMemo(
    (): OntologyLayout =>
      seedKeys
        ? buildExplorationLayout(shownGraph, focus, seedKeys, depth)
        : overview
          ? buildOverviewLayout(shownGraph)
          : buildOntologyLayout(shownGraph, focus, depth),
    [shownGraph, focus, depth, seedKeys, overview],
  );
  const anchor = exploration
    ? (layout.nodes.find(
        (node: LayoutNode): boolean => node.key === exploration.seeds[0],
      ) ?? layout.topic)
    : layout.topic;
  const camera = useMapCamera({
    initial: remembered?.view,
    width: layout.width,
    height: layout.height,
    // 여러 시작점 지도는 첫 시작점을, 문서 지도는 그린 면의 가운데를 기준으로 움직입니다.
    anchor: exploration ? cardCenter(anchor) : null,
    coveredRight,
    // 문서 지도는 시안(OD-01 · 02)처럼 카드를 읽을 수 있는 크기를 지키고 넘치는 쪽은 끌어서 봅니다.
    readable: documentMap !== undefined,
  });
  const { view, zoom, position, viewport, place } = camera;
  useEffect((): void => {
    memory.set(memoryKey, { view, depth, direction });
  }, [memory, memoryKey, view, depth, direction]);
  /** 새 시작점으로 이동할 때만 그 카드를 드러내며 관계 페이지 추가는 카메라를 건드리지 않습니다. */
  const revealFocus = useEffectEvent((): void => {
    if (!exploration) return;
    const from = cardCenter(layout.topic);
    const to = cardCenter(anchor);
    place((to.x - from.x) * zoom, (to.y - from.y) * zoom);
  });
  useEffect((): void => {
    if (previousFocus.current !== focus.key) revealFocus();
    previousFocus.current = focus.key;
  }, [focus.key]);
  // 새로 함께 보는 개념을 추가했을 때 전체 비교 범위를 먼저 보여 줍니다.
  const topicCount = exploration?.seeds.length ?? 0;
  const { fit } = camera;
  useEffect((): void => {
    if (topicCount > previousTopicCount.current) fit();
    previousTopicCount.current = topicCount;
  }, [topicCount, fit]);
  // 지도에 이미 가져온 개념 중 지금 범위·조건 때문에 보이지 않는 개수입니다.
  const hiddenCount = Math.max(0, graph.concepts.length - layout.nodes.length);
  /** 상세가 지도 위에 겹쳐 열리면 가려지는 카드만 그만큼 옆으로 밀어 보이게 합니다. */
  const revealCovered = useEffectEvent((key: string): void => {
    const element = nodeElements.current.get(key);
    const frame = viewport.current?.getBoundingClientRect();
    if (!element || !frame || coveredRight <= 0) return;
    const limit = frame.right - coveredRight - 12;
    const overflow = element.getBoundingClientRect().right - limit;
    if (overflow > 0) place(position.x - overflow, position.y);
  });
  const revealKey =
    selectedConceptKey ??
    layout.edges.find((edge: LayoutEdge): boolean => edge.key === selectedKey)
      ?.to ??
    null;
  useEffect((): void => {
    if (revealKey && coveredRight > 0) revealCovered(revealKey);
  }, [revealKey, coveredRight, layout]);
  /** 범위·방향이 바뀌면 배치가 달라지므로 화면에 다시 맞춥니다. */
  function resetView(): void {
    fit();
  }
  function changeDepth(next: OntologyDepth): void {
    if (next === 2) exploration?.onExpand();
    if (next < depth) onClearSelection();
    setDepth(next);
    resetView();
  }
  function changeDirection(next: Direction): void {
    onClearSelection();
    setDirection(next);
    resetView();
  }

  return (
    <section
      className="flex h-full min-h-0 min-w-0 flex-1 flex-col"
      aria-label="온톨로지 연결 지도"
    >
      {notices && <ScreenNotices bleed>{notices}</ScreenNotices>}
      <div className="relative min-h-96 flex-1 overflow-hidden bg-background">
        <div
          ref={viewport}
          className={cn(
            'absolute inset-0 overflow-hidden outline-none [background-image:radial-gradient(var(--wiki-color-border-default)_1px,transparent_1px)] [background-size:16px_16px] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
            camera.isPanning ? 'cursor-grabbing' : 'cursor-grab',
          )}
          tabIndex={0}
          role="group"
          aria-label="그래프 이동 영역. 방향키, 빈 곳 드래그, 두 손가락 스크롤로 이동하고 핀치로 확대·축소"
          {...camera.surface}
        >
          <div
            className="absolute left-1/2 top-1/2 origin-center"
            style={{
              width: layout.width,
              height: layout.height,
              transform: exploration
                ? `translate(${position.x}px, ${position.y}px) scale(${zoom}) translate(${-cardCenter(anchor).x}px, ${-cardCenter(anchor).y}px)`
                : `translate(calc(-50% + ${position.x}px), calc(-50% + ${position.y}px)) scale(${zoom})`,
              transformOrigin: exploration ? '0 0' : undefined,
            }}
          >
            <OntologyMapScene
              graph={graph}
              layout={layout}
              rangeKey={`${depth}:${direction}`}
              nodeElements={nodeElements}
              selectedKey={selectedKey}
              selectedConceptKey={selectedConceptKey}
              // 시안 OD-01: 문서 지도에서 관계선을 골라 판단하는 동안에는 다른 카드·선을 흐리게 하지 않습니다.
              dimAroundEdge={!documentMap}
              onSelectAssertion={onSelectAssertion}
              onSelectConcept={onSelectConcept}
              onMoveConcept={onMoveConcept}
              edgePopover={edgePopover}
              documentCounts={documentCounts}
            />
          </div>
        </div>

        {/* 왼쪽 위: 중심과 보이는 범위 (시안 OE-02 · 03). 문서 지도 전체 보기에는 없습니다(시안 OD-01). */}
        <OntologyMapToolbar
          coveredRight={coveredRight}
          heading={heading}
          depth={depth}
          changeDepth={changeDepth}
          exploration={exploration}
          direction={direction}
          changeDirection={changeDirection}
          layout={layout}
          hiddenCount={hiddenCount}
          documentMap={documentMap}
        />

        {/* 배율은 ‘− 110% +’ 하나입니다. 시안에서 보기 상자 · 끌기 배율은 개념을 고르기 전 기본 지도(OE-01)에만 있고,
            앱 지도는 늘 중심 개념이 있어 OE-02 · OD-01처럼 둡니다(12-17 사용자 지적). */}
        <div
          className="absolute bottom-4 flex items-center gap-1 rounded-lg border bg-background p-1 shadow-sm"
          style={{ right: 16 + coveredRight }}
        >
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="그래프 축소"
            onClick={(): void => camera.changeZoom(zoom - 0.1)}
          >
            <Minus />
          </Button>
          <span className="w-12 text-center text-sm tabular-nums">
            <span className="sr-only">그래프 배율 </span>
            {Math.round(zoom * 100)}%
          </span>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="그래프 확대"
            onClick={(): void => camera.changeZoom(zoom + 0.1)}
          >
            <Plus />
          </Button>
        </div>

        {layout.edges.length === 0 && (
          <div
            className="pointer-events-none absolute inset-x-0 top-1/2 mt-16 grid justify-items-center gap-1 text-center text-sm"
            role="status"
          >
            <strong className="font-medium">
              {direction !== 'all'
                ? '고른 조건에 맞는 연결이 없습니다'
                : '이 개념에 연결된 관계가 없습니다'}
            </strong>
            <p className="m-0 text-muted-foreground">
              개념을 누르면 속성과 근거를 볼 수 있습니다.
            </p>
          </div>
        )}
      </div>
    </section>
  );
}
