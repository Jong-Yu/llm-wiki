import type { ViewportRange, Worksheet } from '@silurus/ooxml/xlsx';

/** 엑셀 화면 한 장의 크기(CSS px)입니다. */
export const SHEET_WIDTH = 1280;
export const SHEET_HEIGHT = 900;
/** 실제 칸 크기가 계산과 조금 달라도 빠지는 칸이 없도록 화면 끝을 남겨 다음 장과 겹치게 합니다. */
const FILL = 0.85;

type Anchor = { toCol: number; toRow: number };
type Block = { start: number; count: number };

/** 값이 있는 칸과 그림·차트가 놓인 마지막 줄·열을 찾습니다. 서식만 있는 빈 칸은 세지 않습니다. */
function usedRange(sheet: Worksheet): { rows: number; cols: number } | null {
  let rows = 0;
  let cols = 0;
  for (const row of sheet.rows)
    for (const cell of row.cells)
      if (cell.value.type !== 'empty' || cell.formula) {
        rows = Math.max(rows, cell.row);
        cols = Math.max(cols, cell.col);
      }
  const anchors: Anchor[] = [
    ...sheet.images,
    ...sheet.charts,
    ...(sheet.shapeGroups ?? []),
  ];
  for (const anchor of anchors) {
    rows = Math.max(rows, anchor.toRow + 1);
    cols = Math.max(cols, anchor.toCol + 1);
  }
  return rows && cols ? { rows, cols } : null;
}

/** 줄이나 열을 화면 한 장에 들어가는 만큼씩 나눕니다. 한 칸이 화면보다 커도 한 장은 차지합니다. */
export function blocks(
  total: number,
  room: number,
  size: (index: number) => number,
): Block[] {
  const result: Block[] = [];
  let start = 1;
  let used = 0;
  for (let index = 1; index <= total; index += 1) {
    const next = size(index);
    if (index > start && used + next > room) {
      result.push({ start, count: index - start });
      start = index;
      used = 0;
    }
    used += next;
  }
  result.push({ start, count: total - start + 1 });
  return result;
}

/** 시트 하나를 왼쪽 위부터 아래로, 그다음 오른쪽 순서의 화면으로 나눕니다. 빈 시트는 빈 목록입니다. */
export function sheetPages(sheet: Worksheet): ViewportRange[] {
  const used = usedRange(sheet);
  if (!used) return [];
  const rowHeight = (index: number): number =>
    ((sheet.rowHeights[index] ?? sheet.defaultRowHeight) * 4) / 3;
  const colWidth = (index: number): number => {
    if (sheet.colHidden?.[index]) return 0;
    const range = sheet.colWidthRanges?.find(
      (item: { min: number; max: number }): boolean =>
        item.min <= index && index <= item.max,
    );
    return (
      (sheet.colWidths[index] ?? range?.width ?? sheet.defaultColWidth) * 7 + 5
    );
  };
  const rows = blocks(used.rows, SHEET_HEIGHT * FILL, rowHeight);
  const cols = blocks(used.cols, SHEET_WIDTH * FILL, colWidth);
  return cols.flatMap((col: Block): ViewportRange[] =>
    rows.map((row: Block): ViewportRange => ({
      row: row.start,
      col: col.start,
      rows: row.count,
      cols: col.count,
    })),
  );
}
