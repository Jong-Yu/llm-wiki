import type {
  MapEdge,
  MapConcept,
  OntologyCanvasGraph,
} from './ontologyMap.types';

export type MapRectangle = {
  x: number;
  y: number;
  width: number;
  height: number;
};
export type LayoutNode = MapRectangle & {
  key: string;
  concept: MapConcept;
  /** 선택 개념은 0, 들어오는 쪽은 음수, 나가는 쪽은 양수 열입니다. */
  column: number;
  topic: boolean;
  /** 직접 이어진 개념보다 한 단계 더 먼 이웃입니다. */
  far?: boolean;
};
export type LayoutEdge = {
  key: string;
  assertion: MapEdge;
  from: string;
  to: string;
  path: string;
  /** 관계 이름 알약은 바깥쪽 개념 카드 바로 앞에 놓습니다. */
  pill: MapRectangle;
  /** 선택 개념에서 한 단계 더 떨어진 관계는 옅게 그립니다. */
  far: boolean;
};
export type OntologyLayout = {
  width: number;
  height: number;
  topic: LayoutNode;
  nodes: LayoutNode[];
  edges: LayoutEdge[];
};
export type OntologyDepth = 1 | 2;

const nodeWidth = 220;
const nodeHeight = 100;
const rowGap = 130;
const columnGap = 150;
const pillHeight = 22;
const pillMaxWidth = 144;

export const attributeRowHeight = 24;
/** 속성 줄이 없는 카드 높이입니다. */
export const cardBaseHeight = nodeHeight;
/** 카드에 보이는 속성 줄 수의 상한입니다(시안 OD-01 카드: 속성 줄 · 관계 · 문서). */
const maxAttributeRows = 3;
const cardGap = rowGap - nodeHeight;

/** 개념별 카드 높이: 기본 카드에 속성 줄(최대 3)을 더합니다. */
function cardHeights(graph: OntologyCanvasGraph): (key: string) => number {
  const rows = new Map<string, number>();
  for (const { collection, subject } of graph.assertions)
    if (collection === 'attributes')
      rows.set(subject, (rows.get(subject) ?? 0) + 1);
  return (key: string): number =>
    nodeHeight +
    Math.min(maxAttributeRows, rows.get(key) ?? 0) * attributeRowHeight;
}

/** 한 열의 카드를 높이대로 쌓아 가운데 맞춘 위쪽 좌표를 돌려줍니다. */
function stackColumn(
  keys: string[],
  heightOf: (key: string) => number,
  centerY: number,
): Map<string, number> {
  const total =
    keys.reduce((sum: number, key: string): number => sum + heightOf(key), 0) +
    Math.max(0, keys.length - 1) * cardGap;
  const tops = new Map<string, number>();
  let y = centerY - total / 2;
  for (const key of keys) {
    tops.set(key, y);
    y += heightOf(key) + cardGap;
  }
  return tops;
}

/** 가장 높은 열에 맞춘 지도 높이입니다. */
function layoutHeight(
  columns: Iterable<string[]>,
  heightOf: (key: string) => number,
): number {
  let tallest = 0;
  for (const keys of columns)
    tallest = Math.max(
      tallest,
      keys.reduce(
        (sum: number, key: string): number => sum + heightOf(key),
        0,
      ) +
        Math.max(0, keys.length - 1) * cardGap,
    );
  return Math.max(420, tallest + 90);
}

type DrawnEdge = MapEdge & { object: string };

/** 속성을 제외하고 양쪽 끝이 모두 개념으로 확인되는 관계만 지도에 그립니다. */
function drawableAssertions(graph: OntologyCanvasGraph): DrawnEdge[] {
  const keys = new Set(
    graph.concepts.map((concept: MapConcept): string => concept.key),
  );
  return graph.assertions.filter(
    (assertion: MapEdge): assertion is DrawnEdge =>
      assertion.collection !== 'attributes' &&
      assertion.object !== null &&
      keys.has(assertion.subject) &&
      keys.has(assertion.object),
  );
}

/** 알약 글자 수에 맞춰 폭을 정하되 인접한 카드 사이 통로를 넘지 않게 제한합니다. */
function pillWidth(label: string): number {
  return Math.min(pillMaxWidth, 42 + label.length * 12);
}

/** 이미 배치한 카드 사이의 모든 관계를 그리고 같은 통로의 판단 단추를 분리합니다. */
function documentEdges(
  assertions: DrawnEdge[],
  placed: ReadonlyMap<string, LayoutNode>,
  focused: boolean,
  width: number,
  height: number,
): Pick<OntologyLayout, 'edges' | 'width' | 'height'> {
  const edges: LayoutEdge[] = [];
  const lanes = new Map<number, Set<number>>();
  for (const assertion of assertions) {
    const a = placed.get(assertion.subject);
    const b = placed.get(assertion.object);
    if (!a || !b) continue;
    const sameColumn = a.column === b.column;
    const self = a.key === b.key;
    const x1 = a.x + (a.column <= b.column ? a.width : 0);
    const x2 = b.x + (a.column >= b.column ? b.width : 0);
    const y1 = a.y + (self ? 18 : a.height / 2);
    const y2 = b.y + (self ? 48 : b.height / 2);
    const middle = sameColumn ? x1 + columnGap / 2 : (x1 + x2) / 2;
    // 중심 보기의 알약은 바깥 카드 쪽 높이를 유지하고 역방향도 같은 기준으로 놓습니다.
    const t =
      !focused || sameColumn
        ? 0.5
        : Math.abs(a.column) > Math.abs(b.column)
          ? 0.2
          : 0.8;
    const base = y1 + (y2 - y1) * t * t * (3 - 2 * t);
    // 왕복·병렬 관계와 같은 열의 고리도 통로를 같이 쓰므로 이미 쓴 높이를 피합니다.
    const used = lanes.get(middle) ?? new Set<number>();
    lanes.set(middle, used);
    let pillY = base;
    while (used.has(Math.round(pillY))) pillY += 36;
    for (let dy = -pillHeight; dy <= pillHeight; dy++)
      used.add(Math.round(pillY) + dy);
    // 두 제어점 이동량의 3/4만큼 곡선의 중점도 알약과 함께 내려갑니다.
    const offset = ((pillY - base) * 4) / 3;
    // 같은 열은 카드 오른쪽으로 휘어 곡선 중앙이 알약을 지납니다.
    const bend = sameColumn ? x1 + (columnGap * 2) / 3 : middle;
    const c1 = y1 + offset - (sameColumn ? 45 : 0);
    const c2 = y2 + offset + (sameColumn ? 45 : 0);
    const w = pillWidth(assertion.label);
    edges.push({
      key: assertion.key,
      assertion,
      from: a.key,
      to: b.key,
      path: `M${x1} ${y1} C${bend} ${c1} ${bend} ${c2} ${x2} ${y2}`,
      pill: {
        x: middle - w / 2,
        y: pillY - pillHeight / 2,
        width: w,
        height: pillHeight,
      },
      far: focused && !a.topic && !b.topic,
    });
    width = Math.max(width, middle + w / 2 + 20);
    height = Math.max(height, c1 + 20, c2 + 20, pillY + pillHeight / 2 + 20);
  }
  return { edges, width, height };
}

type Links = ReadonlyMap<string, string[]>;

/** 관계의 한쪽 끝에서 반대쪽 끝을 찾는 표입니다. */
function linksFrom(edges: DrawnEdge[], end: 'subject' | 'object'): Links {
  const links = new Map<string, string[]>();
  const other = end === 'subject' ? 'object' : 'subject';
  for (const edge of edges) {
    const found = links.get(edge[end]);
    if (found) found.push(edge[other]);
    else links.set(edge[end], [edge[other]]);
  }
  return links;
}

/** 시작 개념에서 관계를 따라가며 아직 열이 없는 개념을 한 걸음마다 옆 열에 둡니다. */
function spreadColumns(
  column: Map<string, number>,
  starts: string[],
  links: Links,
  step: 1 | -1,
  depth: number,
): void {
  let frontier = starts;
  for (let walked = 0; walked < depth && frontier.length > 0; walked++) {
    const next: string[] = [];
    for (const key of frontier)
      for (const other of links.get(key) ?? []) {
        if (column.has(other)) continue;
        column.set(other, (column.get(key) ?? 0) + step);
        next.push(other);
      }
    frontier = next;
  }
}

/** 같은 열의 카드를 이어진 카드들의 평균 순서로 정렬해 선이 서로 덜 꼬이게 합니다. */
function orderColumns(
  column: ReadonlyMap<string, number>,
  edges: DrawnEdge[],
): Map<number, string[]> {
  const columns = new Map<number, string[]>();
  for (const [key, index] of column) {
    const keys = columns.get(index);
    if (keys) keys.push(key);
    else columns.set(index, [key]);
  }
  const order = new Map<string, number>();
  const remember = (keys: string[]): void =>
    keys.forEach((key: string, index: number): void => {
      order.set(key, index);
    });
  for (const keys of columns.values()) remember(keys);
  const outgoing = linksFrom(edges, 'subject');
  const incoming = linksFrom(edges, 'object');
  const barycenter = (key: string): number => {
    // 자기 자신을 잇는 관계는 한 번만 셉니다.
    const others = [
      ...(outgoing.get(key) ?? []),
      ...(incoming.get(key) ?? []).filter(
        (other: string): boolean => other !== key,
      ),
    ];
    if (others.length === 0) return order.get(key) ?? 0;
    let sum = 0;
    for (const other of others) sum += order.get(other) ?? 0;
    return sum / others.length;
  };
  for (let round = 0; round < 5; round++)
    for (const keys of columns.values()) {
      const centers = new Map(
        keys.map((key: string): [string, number] => [key, barycenter(key)]),
      );
      keys.sort(
        (a: string, b: string): number =>
          (centers.get(a) ?? 0) - (centers.get(b) ?? 0),
      );
      remember(keys);
    }
  return columns;
}

/** 열마다 카드를 가운데 맞춰 쌓고 놓인 카드 사이의 관계를 모두 그립니다. */
function placeColumns(
  graph: OntologyCanvasGraph,
  columns: ReadonlyMap<number, string[]>,
  edges: DrawnEdge[],
  focus: MapConcept | null,
): OntologyLayout {
  const byKey = new Map(
    graph.concepts.map((concept: MapConcept): [string, MapConcept] => [
      concept.key,
      concept,
    ]),
  );
  const indexes = [...columns.keys()].sort(
    (a: number, b: number): number => a - b,
  );
  const low = indexes[0] ?? 0;
  const high = indexes[indexes.length - 1] ?? 0;
  const span = nodeWidth + columnGap;
  const heightOf = cardHeights(graph);
  const height = layoutHeight(columns.values(), heightOf);
  const width = 40 + (high - low) * span + nodeWidth;
  const centerY = height / 2;
  const nodes: LayoutNode[] = [];
  const placed = new Map<string, LayoutNode>();
  for (const index of indexes) {
    const keys = columns.get(index) ?? [];
    const tops = stackColumn(keys, heightOf, centerY);
    for (const key of keys) {
      const concept = byKey.get(key);
      if (!concept) continue;
      const node: LayoutNode = {
        key,
        concept,
        column: index,
        topic: key === focus?.key,
        x: 20 + (index - low) * span,
        y: tops.get(key) ?? 0,
        width: nodeWidth,
        height: heightOf(key),
      };
      nodes.push(node);
      placed.set(key, node);
    }
  }
  const topic: LayoutNode = (focus ? placed.get(focus.key) : nodes[0]) ?? {
    key: focus?.key ?? '',
    concept: focus ?? graph.concepts[0],
    column: 0,
    topic: focus !== null,
    x: 20,
    y: centerY - nodeHeight / 2,
    width: nodeWidth,
    height: nodeHeight,
  };
  if (focus && !placed.has(focus.key)) nodes.push(topic);
  return {
    ...documentEdges(edges, placed, focus !== null, width, height),
    topic,
    nodes,
  };
}

/** 선택 개념에서 들어오는 쪽은 왼쪽 열, 나가는 쪽은 오른쪽 열로 접지 않고 전부 펼칩니다. */
export function buildOntologyLayout(
  graph: OntologyCanvasGraph,
  focus: MapConcept,
  depth: OntologyDepth,
): OntologyLayout {
  const edges = drawableAssertions(graph);
  const column = new Map<string, number>([[focus.key, 0]]);
  spreadColumns(column, [focus.key], linksFrom(edges, 'subject'), 1, depth);
  spreadColumns(column, [focus.key], linksFrom(edges, 'object'), -1, depth);
  // 바로 옆 열로 나가는 관계만 카드 순서를 정하는 데 씁니다.
  const adjacent = edges.filter((edge: DrawnEdge): boolean => {
    const from = column.get(edge.subject);
    const to = column.get(edge.object);
    return from !== undefined && to !== undefined && to - from === 1;
  });
  return placeColumns(graph, orderColumns(column, adjacent), edges, focus);
}

/**
 * 문서 지도 첫 화면(시안 OD-01): 고른 중심 없이 문서의 개념을 모두 펼칩니다.
 * 들어오는 관계가 없는 개념에서 시작해 관계를 따라 가장 짧은 걸음 수로 열을 나눕니다.
 * 열이 좁아 문서 개념이 한 화면에 들어오고, 같은 출발점의 대상은 한 열에 쌓입니다.
 */
export function buildOverviewLayout(
  graph: OntologyCanvasGraph,
): OntologyLayout {
  const edges = drawableAssertions(graph);
  const targets = new Set<string>();
  for (const { subject, object } of edges)
    if (object !== subject) targets.add(object);
  const outgoing = linksFrom(edges, 'subject');
  const column = new Map<string, number>();
  const visit = (starts: string[]): void => {
    for (const key of starts) column.set(key, 0);
    spreadColumns(column, starts, outgoing, 1, Infinity);
  };
  visit(
    graph.concepts
      .map((concept: MapConcept): string => concept.key)
      .filter((key: string): boolean => !targets.has(key)),
  );
  // 순환으로만 이어진 개념은 남은 것 중 첫 개념에서 다시 시작합니다.
  for (const concept of graph.concepts)
    if (!column.has(concept.key)) visit([concept.key]);
  return placeColumns(graph, orderColumns(column, edges), edges, null);
}
