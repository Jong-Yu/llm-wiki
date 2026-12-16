import {
  ArrowLeft,
  Box,
  Building2,
  Check,
  CircleHelp,
  Cpu,
  Eye,
  EyeOff,
  FileText,
  FlaskConical,
  Lightbulb,
  ListTree,
  MapPin,
  Maximize,
  Minus,
  Network,
  Plus,
  Shapes,
  Sparkles,
  User,
  Workflow,
  X,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { KnowledgeValue } from '@contracts/knowledge.contract';
import { documentDisplayName } from '@renderer/domains/documents';
import {
  useEffect,
  useEffectEvent,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import type {
  ChangeEvent,
  CSSProperties,
  FocusEvent,
  JSX,
  KeyboardEvent,
  MouseEvent,
  PointerEvent,
  ReactNode,
} from 'react';
import type {
  MapEdge,
  MapConcept,
  OntologyCanvasGraph,
} from '../model/ontologyMap.types';
import { buildExplorationLayout } from '../model/buildExplorationLayout';
import { valueObject } from '../model/buildOntologyGraph';
import { ontologyTermLabel, ontologyTypes } from '../model/ontologyLabels';
import {
  attributeRowHeight,
  buildOntologyLayout,
  buildOverviewLayout,
  cardBaseHeight,
} from '../model/buildOntologyLayout';
import { ontologyValueLabel } from '../model/ontologyLabels';
import type {
  LayoutEdge,
  LayoutNode,
  MapRectangle,
  OntologyDepth,
  OntologyLayout,
  RelationCount,
} from '../model/buildOntologyLayout';
import {
  Button,
  ScreenNotices,
  ToggleGroup,
  ToggleGroupItem,
} from '@renderer/shared/ui/kit';
import { cn } from '@renderer/shared/lib/cn';

export type OntologyGraphCanvasProps = {
  /** 지도 머리글 왼쪽에 놓는 선택 개념 표시입니다. */
  heading: ReactNode;
  /** 현재 지도 범위의 조회 안내는 지도 머리글 아래에 둡니다. */
  notices?: ReactNode;
  /** 검색 중심 탐색은 도구를 한 줄에 모으고 여러 시작점을 같은 지도에 유지합니다. */
  exploration?: {
    seeds: string[];
    onSearch: () => void;
    toolbar?: ReactNode;
    onPrevious?: () => void;
    previousName?: string;
  };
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
  /**
   * 문서 지도(시안 OD-01 · 02): 보기 상자 없이 ‘− 110% +’만 둡니다. overview면 중심 없이 문서 개념을
   * 모두 펼치고 중심 막대를 숨기며, 중심이 있으면 막대의 ×(onLeaveFocus)로 전체 보기로 돌아갑니다.
   */
  documentMap?: { overview: boolean; onLeaveFocus: () => void };
  /** 개념 이름별로 나오는 문서 수(시안 카드 ‘문서 N’). 없으면 속성 수를 보입니다. */
  documentCounts?: ReadonlyMap<string, number>;
};
function isKnownType(type: string): boolean {
  return ontologyTypes.some(
    (item: { value: string }): boolean => item.value === type,
  );
}
/** 고정 9가지 유형은 정해진 색을, 그 밖의 이름은 이름에서 만든 색을 씁니다. 같은 종류끼리 같은 색 타일을 갖게 합니다. */
export function typeColor(type: string): string {
  const known = ontologyTypes.find(
    (item: { value: string }): boolean => item.value === type,
  );
  if (known) return known.color;
  let hash = 0;
  for (const char of type) hash = (hash * 31 + char.charCodeAt(0)) % 360;
  return `hsl(${hash} 55% 42%)`;
}
const typeIcons: Record<string, LucideIcon> = {
  person: User,
  organization: Building2,
  system: Cpu,
  physical_object: Box,
  substance: FlaskConical,
  place: MapPin,
  process: Workflow,
  concept: Lightbulb,
  document: FileText,
};
/** 유형은 색만으로 구분하지 않도록 아이콘과 글자를 함께 씁니다(시안 OE). */
export function typeIcon(type: string): LucideIcon {
  return typeIcons[type] ?? Shapes;
}
type ViewPosition = {
  x: number;
  y: number;
  zoom: number;
  fit: boolean;
  fitAll?: boolean;
};
type Direction = 'in' | 'out' | 'all';
export type OntologyGraphView = {
  view: ViewPosition;
  depth: OntologyDepth;
  relations: string[];
  direction?: Direction;
  hiddenOrigins?: MapEdge['origin'][];
  hiddenTypes?: string[];
};
type DragPosition = { x: number; y: number; view: ViewPosition };
type Origin = MapEdge['origin'];
const origins: Origin[] = ['machine', 'expert', 'candidate'];
const originLabels: Record<Origin, string> = {
  machine: 'AI 추출',
  expert: '전문가 판단',
  candidate: '후보',
};
const originIcons: Record<Origin, LucideIcon> = {
  machine: Sparkles,
  expert: Check,
  candidate: CircleHelp,
};
const originStroke: Record<Origin, string> = {
  machine: 'var(--wiki-color-ui-info)',
  expert: 'var(--wiki-color-ui-expert)',
  candidate: 'var(--wiki-color-ui-candidate)',
};
const originChip: Record<Origin, string> = {
  machine: 'border-info/40 bg-info-soft text-info',
  expert: 'border-expert/50 bg-expert-soft text-expert',
  candidate: 'border-candidate/50 bg-candidate-soft text-candidate',
};
const maxFitZoom = 1.1;
const maxZoom = 2;
/** 단일 클릭은 더블클릭과 구분하려고 짧게 기다린 뒤 상세를 엽니다. */
const clickDelay = 180;
/** 포인터가 잠깐 벗어나도 강조가 깜빡이지 않게 해제를 늦춥니다. */
const leaveDelay = 250;

/** 표시 위치만 CSS로 전달하고 관계·원문 데이터는 변경하지 않습니다. */
function rectangleStyle(rectangle: MapRectangle): CSSProperties {
  return {
    left: rectangle.x,
    top: rectangle.y,
    width: rectangle.width,
    height: rectangle.height,
  };
}

/** 선택 개념 변경은 표시 수명만 새로 시작하며 원본 그래프의 범위를 바꾸지 않습니다. */
export function OntologyGraphCanvas(
  props: OntologyGraphCanvasProps,
): JSX.Element {
  return (
    <OntologyGraphViewport
      key={
        props.exploration
          ? 'exploration'
          : props.documentMap?.overview
            ? 'overview'
            : props.focus.key
      }
      {...props}
    />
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
  edgePopover,
  documentMap,
  documentCounts,
}: OntologyGraphCanvasProps): JSX.Element {
  const overview = documentMap?.overview ?? false;
  const memoryKey = exploration
    ? 'exploration'
    : overview
      ? 'overview'
      : focus.key;
  const remembered = memory.get(memoryKey);
  const [depth, setDepth] = useState<OntologyDepth>(remembered?.depth ?? 1);
  const [relations, setRelations] = useState<string[]>(
    remembered?.relations ?? [],
  );
  const [view, setView] = useState<ViewPosition>(
    remembered?.view ?? {
      x: 0,
      y: 0,
      zoom: 1,
      fit: true,
      fitAll: Boolean(exploration),
    },
  );
  const [direction, setDirection] = useState<Direction>(
    remembered?.direction ?? 'all',
  );
  const [hiddenOrigins, setHiddenOrigins] = useState<Origin[]>(
    remembered?.hiddenOrigins ?? [],
  );
  const [hiddenTypes, setHiddenTypes] = useState<string[]>(
    remembered?.hiddenTypes ?? [],
  );
  useEffect((): void => {
    memory.set(memoryKey, {
      view,
      depth,
      relations,
      direction,
      hiddenOrigins,
      hiddenTypes,
    });
  }, [
    memory,
    memoryKey,
    view,
    depth,
    relations,
    direction,
    hiddenOrigins,
    hiddenTypes,
  ]);
  const [size, setSize] = useState({ width: 1, height: 1 });
  const [isPanning, setIsPanning] = useState(false);
  const [hoverNode, setHoverNode] = useState<string | null>(null);
  const [hoverEdge, setHoverEdge] = useState<string | null>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const drag = useRef<DragPosition | null>(null);
  const nodeElements = useRef(new Map<string, HTMLButtonElement>());
  const clickTimer = useRef<number | undefined>(undefined);
  const nodeLeaveTimer = useRef<number | undefined>(undefined);
  const edgeLeaveTimer = useRef<number | undefined>(undefined);
  const marker = useId();
  const previousFocus = useRef(focus.key);
  const previousTopicCount = useRef(exploration?.seeds.length ?? 0);
  const previousCoveredRight = useRef(coveredRight);
  const selectedRelations = useMemo(
    (): Set<string> => new Set(relations),
    [relations],
  );
  const seedKeys = exploration?.seeds;
  /** 방향·선 종류·유형 숨김은 그리기 전에 걸러 배치가 빈자리 없이 다시 잡히게 합니다. 원본 그래프는 바꾸지 않습니다. */
  const shownGraph = useMemo((): OntologyCanvasGraph => {
    if (
      direction === 'all' &&
      hiddenOrigins.length === 0 &&
      hiddenTypes.length === 0
    )
      return graph;
    const centers = new Set([focus.key, ...(seedKeys ?? [])]);
    const concepts = graph.concepts.filter(
      (concept: MapConcept): boolean =>
        centers.has(concept.key) || !hiddenTypes.includes(concept.entity.type),
    );
    const kept = new Set(
      concepts.map((concept: MapConcept): string => concept.key),
    );
    return {
      ...graph,
      concepts,
      assertions: graph.assertions.filter((edge: MapEdge): boolean => {
        if (edge.collection === 'attributes') return true;
        if (hiddenOrigins.includes(edge.origin)) return false;
        if (!kept.has(edge.subject)) return false;
        if (edge.object !== null && !kept.has(edge.object)) return false;
        if (direction === 'in' && centers.has(edge.subject)) return false;
        if (
          direction === 'out' &&
          edge.object !== null &&
          centers.has(edge.object)
        )
          return false;
        return true;
      }),
    };
  }, [graph, focus.key, seedKeys, direction, hiddenOrigins, hiddenTypes]);
  const layout = useMemo(
    (): OntologyLayout =>
      exploration
        ? buildExplorationLayout(
            shownGraph,
            focus,
            exploration.seeds,
            depth,
            selectedRelations,
          )
        : overview
          ? buildOverviewLayout(shownGraph, selectedRelations)
          : buildOntologyLayout(shownGraph, focus, depth, selectedRelations),
    [shownGraph, focus, depth, selectedRelations, exploration, overview],
  );
  /** 카드 아래 줄의 관계·속성 수입니다. 부분 조회가 알려 준 전체 수가 있으면 그것을 씁니다. */
  const { degree, attributeCounts } = useMemo((): {
    degree: Map<string, number>;
    attributeCounts: Map<string, number>;
  } => {
    const degree = new Map<string, number>();
    const attributeCounts = new Map<string, number>();
    const seen = new Set<string>();
    for (const edge of graph.assertions) {
      if (seen.has(edge.key)) continue;
      seen.add(edge.key);
      if (edge.collection === 'attributes') {
        attributeCounts.set(
          edge.subject,
          (attributeCounts.get(edge.subject) ?? 0) + 1,
        );
        continue;
      }
      degree.set(edge.subject, (degree.get(edge.subject) ?? 0) + 1);
      if (edge.object !== null && edge.object !== edge.subject)
        degree.set(edge.object, (degree.get(edge.object) ?? 0) + 1);
    }
    return { degree, attributeCounts };
  }, [graph]);
  const zoom = view.fit
    ? Math.min(
        maxFitZoom,
        Math.max(
          // 문서 지도는 시안(OD-01 · 02)처럼 카드를 읽을 수 있는 크기를 지키고 넘치는 쪽은 끌어서 봅니다.
          (exploration && !view.fitAll) || documentMap ? 0.9 : 0.1,
          Math.min(
            (size.width - coveredRight - 24) / Math.max(1, layout.width),
            (size.height - 24) / Math.max(1, layout.height),
          ),
        ),
      )
    : view.zoom;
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
  const typeCounts = useMemo((): Map<string, number> => {
    const counts = new Map<string, number>();
    for (const concept of graph.concepts)
      counts.set(
        concept.entity.type,
        (counts.get(concept.entity.type) ?? 0) + 1,
      );
    return counts;
  }, [graph]);
  const anchor = exploration
    ? (layout.nodes.find(
        (node: LayoutNode): boolean => node.key === exploration.seeds[0],
      ) ?? layout.topic)
    : layout.topic;
  const position = view.fit
    ? exploration && view.fitAll
      ? {
          x:
            (anchor.x + anchor.width / 2 - layout.width / 2) * zoom -
            coveredRight / 2,
          y: (anchor.y + anchor.height / 2 - layout.height / 2) * zoom,
        }
      : {
          // 문서 지도가 보이는 폭보다 넓으면 왼쪽 첫 열부터 보이게 둡니다(넘친 오른쪽은 끌어서 봅니다).
          x:
            -coveredRight / 2 +
            (documentMap
              ? Math.max(
                  0,
                  (layout.width * zoom - (size.width - coveredRight - 32)) / 2,
                )
              : 0),
          y: 0,
        }
    : view;
  /** 새 시작점으로 이동할 때만 그 카드를 드러내며 관계 페이지 추가는 카메라를 건드리지 않습니다. */
  const revealFocus = useEffectEvent((): void => {
    if (!exploration) return;
    setView({
      x:
        (anchor.x +
          anchor.width / 2 -
          layout.topic.x -
          layout.topic.width / 2) *
        zoom,
      y:
        (anchor.y +
          anchor.height / 2 -
          layout.topic.y -
          layout.topic.height / 2) *
        zoom,
      zoom,
      fit: false,
    });
  });
  useEffect((): void => {
    if (previousFocus.current !== focus.key) revealFocus();
    previousFocus.current = focus.key;
  }, [focus.key]);
  // 새로 함께 보는 개념을 추가했을 때 전체 비교 범위를 먼저 보여 줍니다.
  const topicCount = exploration?.seeds.length ?? 0;
  useEffect((): void => {
    if (topicCount > previousTopicCount.current)
      setView({ x: 0, y: 0, zoom: 1, fit: true, fitAll: true });
    previousTopicCount.current = topicCount;
  }, [topicCount]);
  const presentTypes = [...typeCounts.keys()].sort(
    (a: string, b: string): number => {
      const order = (type: string): number => {
        const index = ontologyTypes.findIndex(
          (item: { value: string }): boolean => item.value === type,
        );
        return index < 0 ? ontologyTypes.length : index;
      };
      return order(a) - order(b) || a.localeCompare(b);
    },
  );
  // 지도에 이미 가져온 개념 중 지금 범위·조건 때문에 보이지 않는 개수입니다.
  const hiddenCount = Math.max(0, graph.concepts.length - layout.nodes.length);
  // 강조 기준은 마우스를 올린 개념, 없으면 상세에 열어 둔 개념입니다.
  const emphasis = hoverNode ?? selectedConceptKey;
  const picked = layout.edges.find(
    (edge: LayoutEdge): boolean => edge.key === selectedKey,
  );
  // 시안 OD-01: 문서 지도에서 관계선을 골라 판단하는 동안에는 다른 카드·선을 흐리게 하지 않습니다.
  const filtering =
    !!emphasis || (!documentMap && (!!picked || hoverEdge !== null));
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

  useEffect((): (() => void) => {
    const element = viewport.current;
    if (!element) return (): void => {};
    const observer = new ResizeObserver(
      (entries: ResizeObserverEntry[]): void => {
        const rect = entries[0]?.contentRect;
        if (rect) setSize({ width: rect.width, height: rect.height });
      },
    );
    observer.observe(element);
    return (): void => observer.disconnect();
  }, []);
  useEffect(
    (): (() => void) => (): void => {
      window.clearTimeout(clickTimer.current);
      window.clearTimeout(nodeLeaveTimer.current);
      window.clearTimeout(edgeLeaveTimer.current);
    },
    [],
  );

  /** 상세가 지도 위에 겹쳐 열리면 가려지는 카드만 그만큼 옆으로 밀어 보이게 합니다. */
  const revealCovered = useEffectEvent((key: string): void => {
    const element = nodeElements.current.get(key);
    const frame = viewport.current?.getBoundingClientRect();
    if (!element || !frame || coveredRight <= 0) return;
    const limit = frame.right - coveredRight - 12;
    const overflow = element.getBoundingClientRect().right - limit;
    if (overflow > 0)
      setView({ x: position.x - overflow, y: position.y, zoom, fit: false });
  });
  const revealKey = selectedConceptKey ?? picked?.to ?? null;
  useEffect((): void => {
    if (revealKey && coveredRight > 0) revealCovered(revealKey);
  }, [revealKey, coveredRight, layout]);
  // 설명을 열어도 관계의 반대편 카드까지 보이도록 남은 작업 면에 맞춥니다.
  useEffect((): void => {
    if (exploration && coveredRight > previousCoveredRight.current)
      setView({ x: 0, y: 0, zoom: 1, fit: true, fitAll: true });
    previousCoveredRight.current = coveredRight;
  }, [coveredRight, exploration]);

  /** 범위·관계 이름이 바뀌면 배치가 달라지므로 화면에 다시 맞춥니다. */
  function resetView(): void {
    setView({ x: 0, y: 0, zoom: 1, fit: true, fitAll: Boolean(exploration) });
    setHoverNode(null);
    setHoverEdge(null);
  }
  function changeDepth(next: OntologyDepth): void {
    setDepth(next);
    resetView();
  }
  function toggleRelation(label: string): void {
    onClearSelection();
    setRelations((current: string[]): string[] =>
      current.includes(label)
        ? current.filter((item: string): boolean => item !== label)
        : [...current, label],
    );
    resetView();
  }
  function changeDirection(next: Direction): void {
    onClearSelection();
    setDirection(next);
    resetView();
  }
  function toggleOrigin(origin: Origin): void {
    onClearSelection();
    setHiddenOrigins((current: Origin[]): Origin[] =>
      current.includes(origin)
        ? current.filter((item: Origin): boolean => item !== origin)
        : [...current, origin],
    );
    resetView();
  }
  function toggleType(type: string): void {
    onClearSelection();
    setHiddenTypes((current: string[]): string[] =>
      current.includes(type)
        ? current.filter((item: string): boolean => item !== type)
        : [...current, type],
    );
    resetView();
  }
  function clearRelations(): void {
    onClearSelection();
    setRelations([]);
    resetView();
  }

  /** 배율 변경을 명시하면 자동 맞춤을 해제하여 후속 resize에 끌려가지 않게 합니다. */
  function changeZoom(next: number): void {
    const nextZoom = Math.min(maxZoom, Math.max(0.1, next));
    setView((current: ViewPosition): ViewPosition => ({
      ...current,
      x: current.fit ? position.x : current.x,
      y: current.fit ? position.y : current.y,
      zoom: nextZoom,
      fit: false,
    }));
  }

  /** 트랙패드 두 손가락 스크롤은 이동, 핀치(ctrlKey)와 ⌘/Ctrl 스크롤은 마우스 위치 중심의 확대·축소입니다. */
  const handleWheel = useEffectEvent((event: WheelEvent): void => {
    // 비수동 리스너에서 막아 핀치가 앱 화면 확대로 번지지 않게 합니다.
    event.preventDefault();
    if (event.ctrlKey || event.metaKey) {
      const frame = viewport.current?.getBoundingClientRect();
      if (!frame) return;
      const cursorX = event.clientX - frame.left - frame.width / 2;
      const cursorY = event.clientY - frame.top - frame.height / 2;
      const nextZoom = Math.min(
        maxZoom,
        Math.max(0.1, zoom * Math.exp(-event.deltaY * 0.01)),
      );
      setView((current: ViewPosition): ViewPosition => {
        const baseZoom = current.fit ? zoom : current.zoom;
        const baseX = current.fit ? position.x : current.x;
        const baseY = current.fit ? position.y : current.y;
        const ratio = nextZoom / baseZoom;
        return {
          x: cursorX - (cursorX - baseX) * ratio,
          y: cursorY - (cursorY - baseY) * ratio,
          zoom: nextZoom,
          fit: false,
        };
      });
      return;
    }
    setView((current: ViewPosition): ViewPosition => ({
      x: (current.fit ? position.x : current.x) - event.deltaX,
      y: (current.fit ? position.y : current.y) - event.deltaY,
      zoom: current.fit ? zoom : current.zoom,
      fit: false,
    }));
  });
  useEffect((): (() => void) => {
    const element = viewport.current;
    if (!element) return (): void => {};
    const listener = (event: WheelEvent): void => handleWheel(event);
    element.addEventListener('wheel', listener, { passive: false });
    return (): void => element.removeEventListener('wheel', listener);
  }, []);

  /** 카드·관계 이름·관계선을 누르는 동작은 이동으로 보지 않습니다. */
  function isControl(target: EventTarget): boolean {
    return target instanceof Element && !!target.closest('button, [data-hit]');
  }

  /** 빈 곳을 끌 때만 글자 선택을 막고 이미 잡힌 선택도 지웁니다. */
  function preventSelection(event: MouseEvent<HTMLDivElement>): void {
    if (event.button !== 0 || isControl(event.target)) return;
    event.preventDefault();
    window.getSelection()?.removeAllRanges();
    event.currentTarget.focus({ preventScroll: true });
  }

  /** 버튼을 제외한 빈 그래프에서만 포인터 이동을 시작합니다. */
  function startPan(event: PointerEvent<HTMLDivElement>): void {
    if (event.button !== 0 || isControl(event.target)) return;
    const current = { ...position, zoom, fit: false };
    drag.current = { x: event.clientX, y: event.clientY, view: current };
    setView(current);
    setIsPanning(true);
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  /** 포인터 캡처로 캔버스 밖 드래그도 같은 이동 수명에서 마칩니다. */
  function movePan(event: PointerEvent<HTMLDivElement>): void {
    const start = drag.current;
    if (start)
      setView({
        ...start.view,
        x: start.view.x + event.clientX - start.x,
        y: start.view.y + event.clientY - start.y,
      });
  }

  /** 취소와 포인터 해제 모두 이동 상태를 정리합니다. */
  function stopPan(): void {
    drag.current = null;
    setIsPanning(false);
  }

  /** 키보드 사용자는 캔버스를 포커스하고 방향키로 같은 표시 이동을 수행합니다. */
  function moveByKeyboard(event: KeyboardEvent<HTMLDivElement>): void {
    if (event.target !== event.currentTarget) return;
    const offsets: Record<string, [number, number]> = {
      ArrowLeft: [40, 0],
      ArrowRight: [-40, 0],
      ArrowUp: [0, 40],
      ArrowDown: [0, -40],
    };
    const offset = offsets[event.key];
    if (!offset) return;
    event.preventDefault();
    setView((current: ViewPosition): ViewPosition => ({
      x: (current.fit ? position.x : current.x) + offset[0],
      y: (current.fit ? position.y : current.y) + offset[1],
      zoom,
      fit: false,
    }));
  }

  /** 지도 밖 노드에 키보드 초점이 가면 배율을 유지한 채 해당 노드를 보이는 곳으로 이동합니다. */
  function revealFocusedControl(event: FocusEvent<HTMLDivElement>): void {
    if (!(event.target instanceof HTMLButtonElement)) return;
    const frame = event.currentTarget.getBoundingClientRect();
    const target = event.target.getBoundingClientRect();
    const margin = 8;
    const dx =
      target.left < frame.left + margin
        ? frame.left + margin - target.left
        : target.right > frame.right - margin
          ? frame.right - margin - target.right
          : 0;
    const dy =
      target.top < frame.top + margin
        ? frame.top + margin - target.top
        : target.bottom > frame.bottom - margin
          ? frame.bottom - margin - target.bottom
          : 0;
    if (dx || dy)
      setView({ x: position.x + dx, y: position.y + dy, zoom, fit: false });
  }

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
  /** 카드 높이에 들어가는 속성 줄(이름 · 값)입니다. */
  function attributeRows(node: LayoutNode): [string, string][] {
    const room = Math.max(
      0,
      Math.floor((node.height - cardBaseHeight) / attributeRowHeight),
    );
    if (room === 0) return [];
    const rows: [string, string][] = [];
    for (const edge of graph.assertions) {
      if (rows.length >= room) break;
      if (edge.collection !== 'attributes' || edge.subject !== node.key)
        continue;
      const value =
        'value' in edge
          ? (edge as MapEdge & { value: KnowledgeValue }).value.value
          : undefined;
      rows.push([edge.label, ontologyValueLabel(value)]);
    }
    return rows;
  }
  function renderConcept(node: LayoutNode): JSX.Element {
    const dim = filtering && !active.has(node.key) && !node.topic;
    const known = isKnownType(node.concept.entity.type);
    const color =
      mixedTypes || known
        ? typeColor(node.concept.entity.type)
        : 'var(--wiki-color-text-secondary)';
    const TypeIcon = typeIcon(node.concept.entity.type);
    const picked = selectedConceptKey === node.key;
    const relationTotal =
      node.concept.relationCount ?? degree.get(node.key) ?? 0;
    const attributeTotal =
      node.concept.attributeCount ?? attributeCounts.get(node.key) ?? 0;
    return (
      <button
        key={node.key}
        ref={(element: HTMLButtonElement | null): void => {
          if (element) nodeElements.current.set(node.key, element);
          else nodeElements.current.delete(node.key);
        }}
        type="button"
        className={cn(
          'absolute flex flex-col overflow-hidden rounded-lg border bg-card p-0 text-left text-foreground shadow-sm transition-opacity focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
          (node.topic || picked) &&
            'border-primary shadow-md ring-2 ring-primary/30',
          dim && 'opacity-30',
        )}
        style={rectangleStyle(node)}
        aria-pressed={picked}
        data-topic={node.topic || undefined}
        onClick={(): void => clickConcept(node.concept)}
        onDoubleClick={(): void => doubleClickConcept(node.concept)}
        onKeyDown={(event: KeyboardEvent<HTMLButtonElement>): void =>
          keyConcept(event, node.concept)
        }
        onMouseEnter={(): void => enterNode(node.key)}
        onMouseLeave={leaveNode}
        onFocus={(): void => enterNode(node.key)}
        onBlur={leaveNode}
        title={`${node.concept.entity.label} · ${node.concept.document}`}
      >
        <span
          className="flex h-7 shrink-0 items-center gap-2 px-3 text-xs font-medium"
          style={{
            color,
            backgroundColor: `color-mix(in srgb, ${color} 12%, transparent)`,
          }}
        >
          <TypeIcon className="size-3.5" aria-hidden="true" />
          <span className="truncate">
            {ontologyTermLabel(node.concept.entity.type)}
          </span>
          {node.topic && exploration && (
            <span className="ml-auto truncate font-normal text-muted-foreground">
              {documentDisplayName(node.concept.document)}
            </span>
          )}
        </span>
        <strong className="flex min-h-0 flex-1 items-center truncate px-3 font-semibold">
          <span className="truncate">{node.concept.entity.label}</span>
        </strong>
        {/* 시안 카드: 속성 이름 · 값 줄(카드 높이에 들어가는 만큼) */}
        {attributeRows(node).map(
          ([name, value]: [string, string], index: number): JSX.Element => (
            <span
              key={`${name}:${index}`}
              className="flex h-6 shrink-0 items-center justify-between gap-2 border-t px-3 text-xs"
            >
              <span className="truncate text-muted-foreground">{name}</span>
              <span className="truncate font-mono">{value}</span>
            </span>
          ),
        )}
        <span className="flex h-7 shrink-0 items-center gap-3 border-t bg-muted/30 px-3 text-xs text-muted-foreground">
          <span className="flex items-center gap-1">
            <Network className="size-3" aria-hidden="true" />
            관계 {relationTotal}
          </span>
          {documentCounts ? (
            <span className="flex items-center gap-1">
              <FileText className="size-3" aria-hidden="true" />
              문서 {documentCounts.get(node.concept.entity.label) ?? 1}
            </span>
          ) : (
            <span className="flex items-center gap-1">
              <ListTree className="size-3" aria-hidden="true" />
              속성 {attributeTotal}
            </span>
          )}
        </span>
      </button>
    );
  }

  const appliedHidden = hiddenOrigins.length + hiddenTypes.length;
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
            isPanning ? 'cursor-grabbing' : 'cursor-grab',
          )}
          tabIndex={0}
          role="group"
          aria-label="그래프 이동 영역. 방향키, 빈 곳 드래그, 두 손가락 스크롤로 이동하고 핀치로 확대·축소"
          onMouseDown={preventSelection}
          onPointerDown={startPan}
          onPointerMove={movePan}
          onPointerUp={stopPan}
          onPointerCancel={stopPan}
          onLostPointerCapture={stopPan}
          onKeyDown={moveByKeyboard}
          onFocusCapture={revealFocusedControl}
        >
          <div
            className="absolute left-1/2 top-1/2 origin-center"
            style={{
              width: layout.width,
              height: layout.height,
              transform: exploration
                ? `translate(${position.x}px, ${position.y}px) scale(${zoom}) translate(${-anchor.x - anchor.width / 2}px, ${-anchor.y - anchor.height / 2}px)`
                : `translate(calc(-50% + ${position.x}px), calc(-50% + ${position.y}px)) scale(${zoom})`,
              transformOrigin: exploration ? '0 0' : undefined,
            }}
          >
            <svg
              className="pointer-events-none absolute inset-0 size-full overflow-visible"
              viewBox={`0 0 ${layout.width} ${layout.height}`}
            >
              <defs>
                {origins.map((origin: Origin): JSX.Element => (
                  <marker
                    key={origin}
                    id={`${marker}-${origin}`}
                    viewBox="0 0 10 10"
                    refX="9"
                    refY="5"
                    markerWidth="7"
                    markerHeight="7"
                    orient="auto"
                  >
                    <path d="M0 0L10 5L0 10z" fill={originStroke[origin]} />
                  </marker>
                ))}
              </defs>
              {layout.edges.map((edge: LayoutEdge): JSX.Element => {
                const state = states.get(edge.key);
                const on = state?.on ?? true;
                const strong =
                  hoverEdge === edge.key || selectedKey === edge.key;
                return (
                  <g key={edge.key}>
                    <path
                      d={edge.path}
                      fill="none"
                      stroke={originStroke[edge.assertion.origin]}
                      strokeOpacity={on ? (edge.far ? 0.55 : 1) : 0.15}
                      strokeWidth={strong ? 3 : 2}
                      strokeDasharray={
                        edge.assertion.origin === 'candidate'
                          ? '6 4'
                          : undefined
                      }
                      markerEnd={`url(#${marker}-${edge.assertion.origin})`}
                    />
                    <path
                      d={edge.path}
                      fill="none"
                      stroke="transparent"
                      strokeWidth={14}
                      className="pointer-events-auto cursor-pointer"
                      data-hit="true"
                      onMouseEnter={(): void => enterEdge(edge.key)}
                      onMouseLeave={leaveEdge}
                      onClick={(): void => onSelectAssertion(edge.assertion)}
                    />
                  </g>
                );
              })}
            </svg>
            {layout.nodes.map(renderConcept)}
            {layout.edges.map((edge: LayoutEdge): JSX.Element => {
              const state = states.get(edge.key);
              const show = state?.show ?? true;
              const selected = selectedKey === edge.key;
              const origin = edge.assertion.origin;
              const OriginIcon = originIcons[origin];
              return (
                <div
                  key={edge.key}
                  className={cn(
                    'absolute -translate-x-1/2 -translate-y-1/2',
                    selected ? 'z-20' : 'z-10',
                    !show && 'invisible',
                    state?.on === false && 'opacity-20',
                  )}
                  style={{
                    left: edge.pill.x + edge.pill.width / 2,
                    top: edge.pill.y + edge.pill.height / 2,
                  }}
                >
                  <button
                    data-slot="edge-pill"
                    type="button"
                    className={cn(
                      'flex max-w-40 items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-xs font-medium shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                      originChip[origin],
                      (selected || hoverEdge === edge.key) &&
                        'ring-2 ring-ring/40',
                    )}
                    aria-pressed={selected}
                    tabIndex={show ? 0 : -1}
                    title={
                      edge.assertion.description ??
                      `${edge.assertion.label} · ${originLabels[origin]}`
                    }
                    aria-label={
                      edge.assertion.description ?? edge.assertion.label
                    }
                    onClick={(): void => onSelectAssertion(edge.assertion)}
                    onMouseEnter={(): void => enterEdge(edge.key)}
                    onMouseLeave={leaveEdge}
                  >
                    <OriginIcon
                      className="size-3 shrink-0"
                      aria-hidden="true"
                    />
                    <span className="truncate">{edge.assertion.label}</span>
                  </button>
                  {selected && edgePopover && (
                    <div className="absolute left-1/2 top-full z-30 mt-2 grid w-64 -translate-x-1/2 gap-2 rounded-lg border bg-popover p-3 text-sm text-popover-foreground shadow-lg">
                      {edgePopover(edge.assertion)}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* 왼쪽 위: 중심과 보이는 범위 (시안 OE-02 · 03). 문서 지도 전체 보기에는 없습니다(시안 OD-01). */}
        <div
          className="absolute left-4 top-4 flex flex-wrap items-start gap-2"
          style={{
            right: 16 + coveredRight,
            display: overview ? 'none' : undefined,
          }}
        >
          <div
            className="flex max-w-full flex-wrap items-center gap-2 rounded-lg border bg-popover p-1.5 pl-3 text-sm shadow-md"
            aria-label="지도 중심"
            role="group"
          >
            <span className="flex min-w-0 items-center gap-1">
              <span className="shrink-0">중심</span>
              {heading}
            </span>
            <span
              className="flex items-center rounded-md border"
              role="group"
              aria-label="보이는 범위"
            >
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="한 단계 줄이기"
                disabled={depth <= 1}
                onClick={(): void => changeDepth(1)}
              >
                <Minus />
              </Button>
              <span
                className="w-14 text-center tabular-nums"
                aria-live="polite"
              >
                {depth}단계
              </span>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="한 단계 넓히기"
                disabled={depth >= 2}
                onClick={(): void => changeDepth(2)}
              >
                <Plus />
              </Button>
            </span>
            <ToggleGroup
              type="single"
              variant="segmented"
              className="[&>*]:text-xs"
              aria-label="관계 방향"
              value={direction}
              onValueChange={(value: string): void => {
                if (value === 'in' || value === 'out' || value === 'all')
                  changeDirection(value);
              }}
            >
              <ToggleGroupItem value="in">들어오는</ToggleGroupItem>
              <ToggleGroupItem value="out">나가는</ToggleGroupItem>
              <ToggleGroupItem value="all">모두</ToggleGroupItem>
            </ToggleGroup>
            {hiddenCount > 0 && (
              <span className="text-xs text-muted-foreground">
                {depth === 1
                  ? `나머지 ${hiddenCount}개 숨김`
                  : '2단계는 흐리게'}
              </span>
            )}
            {exploration?.onPrevious && (
              <Button
                variant="ghost"
                size="icon-sm"
                disabled={!exploration.previousName}
                aria-label={
                  exploration.previousName
                    ? `이전 개념 ${exploration.previousName}으로 돌아가기`
                    : '이전 개념으로 돌아가기'
                }
                title={
                  exploration.previousName
                    ? `${exploration.previousName}으로 돌아가기`
                    : '이전 개념으로 돌아가기'
                }
                onClick={exploration.onPrevious}
              >
                <ArrowLeft />
              </Button>
            )}
            {exploration && (
              <Button
                variant="ghost"
                size="sm"
                onClick={exploration.onSearch}
                aria-label="개념 추가"
              >
                <Plus />
                개념 추가
              </Button>
            )}
            {exploration?.toolbar}
            {documentMap && (
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="중심 풀고 문서 전체 보기"
                title="문서 전체 보기"
                onClick={documentMap.onLeaveFocus}
              >
                <X />
              </Button>
            )}
          </div>
        </div>

        {/* 왼쪽 아래: 보기 · 누르면 숨김 (시안 OE-01). 문서 지도에는 없습니다(시안 OD-01). */}
        <div
          style={documentMap ? { display: 'none' } : undefined}
          className="absolute bottom-4 left-4 grid max-w-[min(420px,calc(100%-2rem))] gap-2 rounded-lg border bg-popover p-3 text-xs shadow-md"
        >
          <span className="font-medium">
            보기 · 누르면 숨김
            {appliedHidden > 0 && (
              <span className="font-normal text-muted-foreground">
                {' '}
                · {appliedHidden}개 숨김
              </span>
            )}
          </span>
          {presentTypes.length > 1 && (
            <div
              className="flex flex-wrap gap-1"
              role="group"
              aria-label="유형으로 걸러 보기"
            >
              {presentTypes.map((type: string): JSX.Element => {
                const TypeIcon = typeIcon(type);
                const off = hiddenTypes.includes(type);
                return (
                  <button
                    data-slot="map-control"
                    key={type}
                    type="button"
                    aria-pressed={!off}
                    className={cn(
                      'flex items-center gap-1 rounded-full border px-2 py-0.5 hover:bg-accent',
                      off && 'text-muted-foreground line-through',
                    )}
                    onClick={(): void => toggleType(type)}
                  >
                    <TypeIcon
                      className="size-3"
                      style={off ? undefined : { color: typeColor(type) }}
                      aria-hidden="true"
                    />
                    {ontologyTermLabel(type)}
                    <span className="text-muted-foreground">
                      {typeCounts.get(type) ?? 0}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
          <div
            className="flex flex-wrap gap-1"
            role="group"
            aria-label="선 종류로 걸러 보기"
          >
            {origins.map((origin: Origin): JSX.Element => {
              const off = hiddenOrigins.includes(origin);
              return (
                <button
                  data-slot="map-control"
                  key={origin}
                  type="button"
                  aria-pressed={!off}
                  className={cn(
                    'flex items-center gap-1 rounded-full border px-2 py-0.5',
                    off
                      ? 'text-muted-foreground line-through'
                      : originChip[origin],
                  )}
                  onClick={(): void => toggleOrigin(origin)}
                >
                  {off ? (
                    <EyeOff className="size-3" aria-hidden="true" />
                  ) : (
                    <Eye className="size-3" aria-hidden="true" />
                  )}
                  {originLabels[origin]}
                </button>
              );
            })}
          </div>
          {layout.relationCounts.length > 1 && (
            <div
              className="flex flex-wrap items-center gap-1"
              role="group"
              aria-label="관계 이름으로 걸러 보기"
            >
              <span className="mr-1 text-muted-foreground">관계 종류</span>
              {layout.relationCounts.map((item: RelationCount): JSX.Element => (
                <button
                  data-slot="map-control"
                  key={item.label}
                  type="button"
                  aria-pressed={relations.includes(item.label)}
                  className={cn(
                    'flex items-center gap-1 rounded-full border px-2 py-0.5 hover:bg-accent',
                    relations.includes(item.label) &&
                      'border-primary/50 bg-primary-soft text-primary',
                  )}
                  onClick={(): void => toggleRelation(item.label)}
                >
                  {item.label}
                  <small className="text-muted-foreground">{item.count}</small>
                </button>
              ))}
              {relations.length > 0 && (
                <button
                  data-slot="map-control"
                  type="button"
                  className="px-1 text-primary hover:underline"
                  onClick={clearRelations}
                >
                  선택 풀기
                </button>
              )}
            </div>
          )}
          {layout.unresolvedCount > 0 && appliedHidden === 0 && (
            <span className="text-muted-foreground">
              끝점 미확인 {layout.unresolvedCount}개
            </span>
          )}
        </div>

        {/* 문서 지도 배율: ‘− 110% +’ (시안 OD-01) */}
        {documentMap && (
          <div
            className="absolute bottom-4 flex items-center gap-1 rounded-lg border bg-background p-1 shadow-sm"
            style={{ right: 16 + coveredRight }}
          >
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="그래프 축소"
              onClick={(): void => changeZoom(zoom - 0.1)}
            >
              <Minus />
            </Button>
            <span
              className="w-12 text-center text-sm tabular-nums"
              aria-label={`그래프 배율 ${Math.round(zoom * 100)}%`}
            >
              {Math.round(zoom * 100)}%
            </span>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="그래프 확대"
              onClick={(): void => changeZoom(zoom + 0.1)}
            >
              <Plus />
            </Button>
          </div>
        )}
        {/* 오른쪽 아래: 배율 (시안 OE-01) */}
        <div
          className="absolute bottom-4 flex items-center gap-2 rounded-lg border bg-popover p-1.5 shadow-md"
          style={{
            right: 16 + coveredRight,
            display: documentMap ? 'none' : undefined,
          }}
        >
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="그래프 축소"
            onClick={(): void => changeZoom(zoom - 0.1)}
          >
            <Minus />
          </Button>
          <input
            type="range"
            min={10}
            max={maxZoom * 100}
            step={5}
            value={Math.round(zoom * 100)}
            aria-label="그래프 배율"
            className="h-1.5 w-24 cursor-pointer accent-primary"
            onChange={(event: ChangeEvent<HTMLInputElement>): void =>
              changeZoom(Number(event.target.value) / 100)
            }
          />
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="그래프 확대"
            onClick={(): void => changeZoom(zoom + 0.1)}
          >
            <Plus />
          </Button>
          <button
            data-slot="map-control"
            type="button"
            className="w-11 rounded-sm text-right text-xs tabular-nums hover:text-primary"
            aria-label={`그래프 배율 ${Math.round(zoom * 100)}%, 누르면 100%`}
            title="누르면 100%"
            onClick={(): void => changeZoom(1)}
          >
            {Math.round(zoom * 100)}%
          </button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="화면에 맞춤"
            title="화면에 맞춤"
            onClick={(): void =>
              setView({ x: 0, y: 0, zoom: 1, fit: true, fitAll: true })
            }
          >
            <Maximize />
          </Button>
        </div>

        {layout.edges.length === 0 && (
          <div
            className="pointer-events-none absolute inset-x-0 top-1/2 mt-16 grid justify-items-center gap-1 text-center text-sm"
            role="status"
          >
            <strong className="font-medium">
              {relations.length > 0 || appliedHidden > 0 || direction !== 'all'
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
