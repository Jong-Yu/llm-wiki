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
export type RelationCount = { label: string; count: number };
export type OntologyLayout = {
  width: number;
  height: number;
  topic: LayoutNode;
  nodes: LayoutNode[];
  edges: LayoutEdge[];
  /** 관계 이름 걸러보기 선택과 무관하게 현재 범위에서 센 관계 이름별 개수입니다. */
  relationCounts: RelationCount[];
  /** 직접 연결된 관계 중 반대편 개념을 이 지도에서 찾지 못한 개수입니다. */
  unresolvedCount: number;
  /** 선택 개념에 직접 이어진 관계 개수입니다. */
  directCount: number;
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
export const maxAttributeRows = 3;
const cardGap = rowGap - nodeHeight;

/** 개념 카드 높이: 기본 카드에 속성 줄(최대 3)을 더합니다. */
function cardHeight(graph: OntologyCanvasGraph, key: string): number {
  let rows = 0;
  for (const assertion of graph.assertions)
    if (assertion.collection === 'attributes' && assertion.subject === key)
      rows++;
  return nodeHeight + Math.min(maxAttributeRows, rows) * attributeRowHeight;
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

/** 속성을 제외하고 양쪽 끝이 모두 개념으로 확인되는 관계만 지도에 그립니다. */
function drawableAssertions(graph: OntologyCanvasGraph): MapEdge[] {
  const keys = new Set(
    graph.concepts.map((concept: MapConcept): string => concept.key),
  );
  return graph.assertions.filter(
    (assertion: MapEdge): boolean =>
      assertion.collection !== 'attributes' &&
      assertion.object !== null &&
      keys.has(assertion.subject) &&
      keys.has(assertion.object),
  );
}

/** 같은 문서의 실제 개념 키만 연결하며 속성은 관계선으로 바꾸지 않습니다. */
export function connectedAssertions(
  graph: OntologyCanvasGraph,
  focus: MapConcept,
): MapEdge[] {
  return graph.assertions.filter(
    (assertion: MapEdge): boolean =>
      assertion.collection !== 'attributes' &&
      (assertion.subject === focus.key || assertion.object === focus.key),
  );
}

/** 알약 글자 수에 맞춰 폭을 정하되 인접한 카드 사이 통로를 넘지 않게 제한합니다. */
function pillWidth(label: string): number {
  return Math.min(pillMaxWidth, 42 + label.length * 12);
}

/** 이미 배치한 카드 사이의 모든 관계를 그리고 같은 통로의 판단 단추를 분리합니다. */
function documentEdges(
  assertions: MapEdge[],
  placed: ReadonlyMap<string, LayoutNode>,
  focused: boolean,
  width: number,
  height: number,
): Pick<OntologyLayout, 'edges' | 'width' | 'height'> {
  const edges: LayoutEdge[] = [];
  const lanes = new Map<number, Set<number>>();
  for (const assertion of assertions) {
    const a = placed.get(assertion.subject);
    const b =
      assertion.object === null ? undefined : placed.get(assertion.object);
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

/**
 * 선택 개념에서 들어오는 쪽은 왼쪽 열, 나가는 쪽은 오른쪽 열로 넓혀 갑니다.
 * 접지 않고 전부 펼치며, 관계 이름을 고르면 그 관계로 이어진 개념만 남기고 다시 배치합니다.
 */
export function buildOntologyLayout(
  graph: OntologyCanvasGraph,
  focus: MapConcept,
  depth: OntologyDepth,
  relations: ReadonlySet<string>,
): OntologyLayout {
  const byKey = new Map(
    graph.concepts.map((concept: MapConcept): [string, MapConcept] => [
      concept.key,
      concept,
    ]),
  );
  const all = drawableAssertions(graph);
  const allowed = (assertion: MapEdge): boolean =>
    relations.size === 0 || relations.has(assertion.label);
  const column = new Map<string, number>([[focus.key, 0]]);
  for (const direction of [1, -1]) {
    let frontier: string[] = [focus.key];
    for (let step = 1; step <= depth; step++) {
      const next: string[] = [];
      for (const key of frontier) {
        for (const assertion of all) {
          if (!allowed(assertion)) continue;
          const other =
            direction > 0
              ? assertion.subject === key
                ? assertion.object
                : null
              : assertion.object === key
                ? assertion.subject
                : null;
          if (other !== null && !column.has(other)) {
            column.set(other, direction * step);
            next.push(other);
          }
        }
      }
      frontier = next;
    }
  }
  const orderingEdges = all.filter((assertion: MapEdge): boolean => {
    if (!allowed(assertion) || assertion.object === null) return false;
    const from = column.get(assertion.subject);
    const to = column.get(assertion.object);
    return from !== undefined && to !== undefined && to - from === 1;
  });
  const columns = new Map<number, string[]>();
  for (const [key, index] of column) {
    columns.set(index, [...(columns.get(index) ?? []), key]);
  }
  const order = new Map<string, number>();
  for (const keys of columns.values())
    keys.forEach((key: string, index: number): void => {
      order.set(key, index);
    });
  // 연결된 카드들의 평균 순서로 정렬해 선이 서로 덜 꼬이게 합니다.
  const barycenter = (key: string): number => {
    let sum = 0;
    let count = 0;
    for (const assertion of orderingEdges) {
      const other =
        assertion.subject === key
          ? assertion.object
          : assertion.object === key
            ? assertion.subject
            : null;
      if (other === null) continue;
      sum += order.get(other) ?? 0;
      count++;
    }
    return count ? sum / count : (order.get(key) ?? 0);
  };
  for (let round = 0; round < 5; round++)
    for (const keys of columns.values()) {
      keys.sort(
        (a: string, b: string): number => barycenter(a) - barycenter(b),
      );
      keys.forEach((key: string, index: number): void => {
        order.set(key, index);
      });
    }
  const indexes = [...columns.keys()].sort(
    (a: number, b: number): number => a - b,
  );
  const low = indexes[0] ?? 0;
  const high = indexes[indexes.length - 1] ?? 0;
  const span = nodeWidth + columnGap;
  const heightOf = (key: string): number => cardHeight(graph, key);
  const height = layoutHeight(columns.values(), heightOf);
  const width = 40 + (high - low) * span + nodeWidth;
  const centerY = height / 2;
  const nodes: LayoutNode[] = [];
  const placed = new Map<string, LayoutNode>();
  for (const index of indexes) {
    const keys = columns.get(index) ?? [];
    const tops = stackColumn(keys, heightOf, centerY);
    keys.forEach((key: string): void => {
      const concept = byKey.get(key);
      if (!concept) return;
      const node: LayoutNode = {
        key,
        concept,
        column: index,
        topic: key === focus.key,
        x: 20 + (index - low) * span,
        y: tops.get(key) ?? 0,
        width: nodeWidth,
        height: heightOf(key),
      };
      nodes.push(node);
      placed.set(key, node);
    });
  }
  const layout = documentEdges(
    all.filter(allowed),
    placed,
    true,
    width,
    height,
  );
  // 관계 이름별 개수는 걸러보기 전 기준이라 선택을 바꿔도 숫자가 변하지 않습니다.
  const unfiltered = new Map<string, number>();
  if (relations.size === 0) {
    for (const { assertion } of layout.edges)
      unfiltered.set(
        assertion.label,
        (unfiltered.get(assertion.label) ?? 0) + 1,
      );
  } else {
    const wide = buildOntologyLayout(graph, focus, depth, new Set());
    for (const item of wide.relationCounts)
      unfiltered.set(item.label, item.count);
  }
  const relationCounts: RelationCount[] = [...unfiltered]
    .map(([label, count]: [string, number]): RelationCount => ({
      label,
      count,
    }))
    .sort((a: RelationCount, b: RelationCount): number => b.count - a.count);
  const direct = connectedAssertions(graph, focus);
  const topic: LayoutNode = placed.get(focus.key) ?? {
    key: focus.key,
    concept: focus,
    column: 0,
    topic: true,
    x: 20,
    y: centerY - nodeHeight / 2,
    width: nodeWidth,
    height: nodeHeight,
  };
  if (!placed.has(focus.key)) nodes.push(topic);
  return {
    ...layout,
    topic,
    nodes,
    relationCounts,
    unresolvedCount: direct.filter(
      (assertion: MapEdge): boolean =>
        assertion.object === null ||
        !byKey.has(assertion.object) ||
        !byKey.has(assertion.subject),
    ).length,
    directCount: direct.length,
  };
}

/**
 * 문서 지도 첫 화면(시안 OD-01): 고른 중심 없이 문서의 개념을 모두 펼칩니다.
 * 관계를 따라 앞에서 뒤로 열을 나누고(가장 긴 경로), 열 안에서는 이어진 카드끼리 가깝게 둡니다.
 */
export function buildOverviewLayout(
  graph: OntologyCanvasGraph,
  relations: ReadonlySet<string>,
): OntologyLayout {
  const all = drawableAssertions(graph).filter(
    (assertion: MapEdge): boolean =>
      relations.size === 0 || relations.has(assertion.label),
  );
  // 들어오는 관계가 없는 개념에서 시작해 관계를 따라 가장 짧은 걸음 수로 열을 나눕니다.
  // 열이 좁아 문서 개념이 한 화면에 들어오고, 같은 출발점의 대상은 한 열에 쌓입니다.
  const incoming = new Set<string>();
  for (const assertion of all)
    if (assertion.object !== null && assertion.object !== assertion.subject)
      incoming.add(assertion.object);
  const column = new Map<string, number>();
  const visit = (starts: string[]): void => {
    let frontier = starts;
    for (const key of starts) column.set(key, column.get(key) ?? 0);
    while (frontier.length > 0) {
      const next: string[] = [];
      for (const key of frontier)
        for (const assertion of all) {
          if (assertion.subject !== key || assertion.object === null) continue;
          if (column.has(assertion.object)) continue;
          column.set(assertion.object, (column.get(key) ?? 0) + 1);
          next.push(assertion.object);
        }
      frontier = next;
    }
  };
  visit(
    graph.concepts
      .map((concept: MapConcept): string => concept.key)
      .filter((key: string): boolean => !incoming.has(key)),
  );
  // 순환으로만 이어진 개념은 남은 것 중 첫 개념에서 다시 시작합니다.
  for (const concept of graph.concepts)
    if (!column.has(concept.key)) visit([concept.key]);
  const columns = new Map<number, string[]>();
  for (const [key, index] of column)
    columns.set(index, [...(columns.get(index) ?? []), key]);
  const order = new Map<string, number>();
  for (const keys of columns.values())
    keys.forEach((key: string, index: number): void => {
      order.set(key, index);
    });
  const barycenter = (key: string): number => {
    let sum = 0;
    let count = 0;
    for (const assertion of all) {
      const other =
        assertion.subject === key
          ? assertion.object
          : assertion.object === key
            ? assertion.subject
            : null;
      if (other === null) continue;
      sum += order.get(other) ?? 0;
      count++;
    }
    return count ? sum / count : (order.get(key) ?? 0);
  };
  for (let round = 0; round < 5; round++)
    for (const keys of columns.values()) {
      keys.sort(
        (a: string, b: string): number => barycenter(a) - barycenter(b),
      );
      keys.forEach((key: string, index: number): void => {
        order.set(key, index);
      });
    }
  const byKey = new Map(
    graph.concepts.map((concept: MapConcept): [string, MapConcept] => [
      concept.key,
      concept,
    ]),
  );
  const indexes = [...columns.keys()].sort(
    (a: number, b: number): number => a - b,
  );
  const span = nodeWidth + columnGap;
  const heightOf = (key: string): number => cardHeight(graph, key);
  const height = layoutHeight(columns.values(), heightOf);
  const width = 40 + Math.max(0, indexes.length - 1) * span + nodeWidth;
  const centerY = height / 2;
  const nodes: LayoutNode[] = [];
  const placed = new Map<string, LayoutNode>();
  indexes.forEach((index: number, position: number): void => {
    const keys = columns.get(index) ?? [];
    const tops = stackColumn(keys, heightOf, centerY);
    keys.forEach((key: string): void => {
      const concept = byKey.get(key);
      if (!concept) return;
      const node: LayoutNode = {
        key,
        concept,
        column: position,
        topic: false,
        x: 20 + position * span,
        y: tops.get(key) ?? 0,
        width: nodeWidth,
        height: heightOf(key),
      };
      nodes.push(node);
      placed.set(key, node);
    });
  });
  const layout = documentEdges(all, placed, false, width, height);
  const counts = new Map<string, number>();
  for (const { assertion } of layout.edges)
    counts.set(assertion.label, (counts.get(assertion.label) ?? 0) + 1);
  const topic: LayoutNode = nodes[0] ?? {
    key: '',
    concept: graph.concepts[0],
    column: 0,
    topic: false,
    x: 20,
    y: centerY - nodeHeight / 2,
    width: nodeWidth,
    height: nodeHeight,
  };
  return {
    ...layout,
    topic,
    nodes,
    relationCounts: [...counts]
      .map(([label, count]: [string, number]): RelationCount => ({
        label,
        count,
      }))
      .sort((a: RelationCount, b: RelationCount): number => b.count - a.count),
    unresolvedCount: 0,
    directCount: layout.edges.length,
  };
}
