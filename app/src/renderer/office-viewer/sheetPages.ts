import type { ViewportRange, Worksheet } from '@silurus/ooxml/xlsx';

/** 엑셀 화면 한 장의 기본 크기(CSS px)입니다. */
export const SHEET_WIDTH = 1280;
export const SHEET_HEIGHT = 900;
const HEADER_WIDTH = 50;
const HEADER_HEIGHT = 22;
/** 옆 빈 칸으로 넘쳐 쓴 글이 잘리지 않도록 오른쪽을 남겨 다음 장과 겹치게 합니다. */
const COLUMN_FILL = 0.85;
const LAST_ROW = 1_048_576;
const LAST_COL = 16_384;
const EMU_PER_PIXEL = 9525;
const MAX_PAGES = 100_000;

/** 줄이나 열이 시작하는 위치(px)입니다. 자동 줄 높이까지 반영한 그리기 도구의 값을 씁니다. */
export type Offset = (index: number) => number;
export type Grid = { row: Offset; col: Offset };
export type SheetView = ViewportRange & { width: number };
type Block = { start: number; count: number };
type Area = { top: number; left: number; bottom: number; right: number };
type Anchor = {
  fromCol: number;
  fromColOff: number;
  fromRow: number;
  fromRowOff: number;
  toCol: number;
  toColOff: number;
  toRow: number;
  toRowOff: number;
  anchorExtCx?: number;
  anchorExtCy?: number;
};

/** 조건을 만족하는 가장 큰 번호를 찾습니다. 하나도 없으면 low입니다. */
function last(
  low: number,
  high: number,
  fits: (index: number) => boolean,
): number {
  let from = low;
  let to = high;
  while (from < to) {
    const middle = Math.ceil((from + to) / 2);
    if (fits(middle)) from = middle;
    else to = middle - 1;
  }
  return from;
}

/**
 * 줄이나 열을 화면 한 장에 들어가는 만큼씩 나눕니다. 한 칸이 화면보다 커도 한 장은 차지합니다.
 * fill만큼만 채워 다음 장과 겹치되, 남은 전부가 한 장에 들어가면 거기서 끝냅니다.
 */
export function blocks(
  total: number,
  room: number,
  offset: Offset,
  fill: number = 1,
): Block[] {
  const result: Block[] = [];
  for (let start = 1; start <= total;) {
    const origin = offset(start);
    const end =
      offset(total + 1) - origin <= room
        ? total
        : last(
            start,
            total,
            (index: number): boolean =>
              offset(index + 1) - origin <= room * fill,
          );
    result.push({ start, count: end - start + 1 });
    start = end + 1;
  }
  return result;
}

/** 그림·도형·차트가 덮는 칸입니다. 끝은 끝 위치와 적힌 크기 가운데 먼 쪽입니다. */
function anchorArea(anchor: Anchor, grid: Grid): Area {
  const end = (
    offset: Offset,
    limit: number,
    from: number,
    size: number,
    to: number,
    toShift: number,
  ): number => {
    const edge = Math.max(
      offset(from) + size / EMU_PER_PIXEL,
      offset(to) + toShift / EMU_PER_PIXEL,
    );
    return last(from, limit, (index: number): boolean => offset(index) < edge);
  };
  const top = anchor.fromRow + 1;
  const left = anchor.fromCol + 1;
  return {
    top,
    left,
    bottom: end(
      grid.row,
      LAST_ROW,
      top,
      anchor.fromRowOff + (anchor.anchorExtCy ?? 0),
      anchor.toRow + 1,
      anchor.toRowOff,
    ),
    right: end(
      grid.col,
      LAST_COL,
      left,
      anchor.fromColOff + (anchor.anchorExtCx ?? 0),
      anchor.toCol + 1,
      anchor.toColOff,
    ),
  };
}

/** 값이 있는 칸과 그림·차트가 차지한 자리입니다. 서식만 있는 빈 칸은 세지 않습니다. */
function contents(sheet: Worksheet, grid: Grid): Area[] {
  const merges = new Map(
    sheet.mergeCells.map((merge: Area): [string, Area] => [
      `${merge.top}:${merge.left}`,
      merge,
    ]),
  );
  const areas: Area[] = [];
  for (const row of sheet.rows)
    for (const cell of row.cells) {
      if (cell.value.type === 'empty' && !cell.formula) continue;
      const merge = merges.get(`${cell.row}:${cell.col}`);
      // 시트 끝까지 합친 제목 때문에 빈 화면이 끝없이 생기지 않게 합니다.
      const drawn =
        merge &&
        grid.row(merge.bottom + 1) - grid.row(merge.top) <= SHEET_HEIGHT * 3 &&
        grid.col(merge.right + 1) - grid.col(merge.left) <= SHEET_WIDTH * 3;
      areas.push(
        drawn
          ? merge
          : {
              top: cell.row,
              left: cell.col,
              bottom: cell.row,
              right: cell.col,
            },
      );
    }
  const anchors: Anchor[] = [
    ...sheet.images,
    ...sheet.charts,
    ...(sheet.shapeGroups ?? []),
  ];
  // 숨긴 줄이나 열에만 있는 내용은 그려지지 않으므로 화면도 만들지 않습니다.
  return areas
    .concat(anchors.map((anchor: Anchor): Area => anchorArea(anchor, grid)))
    .filter(
      (area: Area): boolean =>
        grid.row(area.bottom + 1) > grid.row(area.top) &&
        grid.col(area.right + 1) > grid.col(area.left),
    );
}

/** 칸이 들어 있는 묶음의 순서입니다. */
function blockOf(list: Block[], index: number): number {
  return last(
    0,
    list.length - 1,
    (at: number): boolean => list[at].start <= index,
  );
}

/**
 * 시트 하나를 왼쪽 위부터 아래로, 그다음 오른쪽 순서의 화면으로 나눕니다.
 * 내용이 없는 화면은 빼며 빈 시트는 빈 목록입니다.
 */
export function sheetPages(sheet: Worksheet, grid: Grid): SheetView[] {
  const areas = contents(sheet, grid);
  if (!areas.length) return [];
  let bottom = 1;
  let right = 1;
  for (const area of areas) {
    bottom = Math.max(bottom, area.bottom);
    right = Math.max(right, area.right);
  }
  const rows = blocks(bottom, SHEET_HEIGHT - HEADER_HEIGHT, grid.row);
  const cols = blocks(right, SHEET_WIDTH - HEADER_WIDTH, grid.col, COLUMN_FILL);
  const filled = new Set<number>();
  for (const area of areas)
    for (
      let col = blockOf(cols, area.left);
      col <= blockOf(cols, area.right);
      col += 1
    )
      for (
        let row = blockOf(rows, area.top);
        row <= blockOf(rows, area.bottom);
        row += 1
      ) {
        filled.add(col * rows.length + row);
        if (filled.size > MAX_PAGES) throw new Error('office_too_many_pages');
      }
  return [...filled]
    .sort((a: number, b: number): number => a - b)
    .map((at: number): SheetView => {
      const row = rows[at % rows.length];
      const col = cols[Math.floor(at / rows.length)];
      // 열 하나가 화면보다 넓으면 그 화면만 넓게 그려 글이 잘리지 않게 합니다.
      const width =
        HEADER_WIDTH + grid.col(col.start + col.count) - grid.col(col.start);
      return {
        row: row.start,
        col: col.start,
        rows: row.count,
        cols: col.count,
        width: Math.max(SHEET_WIDTH, Math.ceil(width)),
      };
    });
}
