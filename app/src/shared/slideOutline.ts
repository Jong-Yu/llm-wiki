import type { OutlineBlock } from './markdownOutline';

/** 한글·전각 글자는 두 칸으로 세어 열 너비를 정합니다. */
export function displayWidth(text: string): number {
  let width = 0;
  for (const char of text) width += /[ᄀ-ᇿ㄰-㆏가-힯　-鿿＀-￯]/.test(char) ? 2 : 1;
  return width;
}

type Slide = {
  title: string;
  titleLayout?: 'compact' | 'full';
  blocks: OutlineBlock[];
  tableColumnWidths?: number[];
  tableCaption?: string;
};

const MAX_LINES = 11;
export const SLIDE_BODY = { w: 8.8, h: 3.9, margin: 0, paraSpaceAfter: 6 };
export const SLIDE_SUBTITLE = {
  w: 8.6,
  h: 1,
  margin: 0,
  fontSize: 18,
  lineSpacing: 22.5,
};
const MAX_TABLE_ROWS = 8;
const MAX_TABLE_COLUMNS = 8;
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
type TablePage = { rows: string[][]; widths: number[]; caption?: string };

// PowerPoint 16:9(10 × 5.625인치)에서 제목 아래 표 영역과 셀 여백을 내보내기와 공유합니다.
export const SLIDE_TABLE = {
  width: 9,
  top: 1.3,
  height: 4,
  fontSize: 13,
  marginX: 0.1,
  marginY: 0.05,
  lineHeight: 0.29,
};

export const SLIDE_HEADING = {
  width: 9,
  height: 0.8,
  fullHeight: 4.9,
  fontSize: 26,
  compactSize: 18,
  lineSpacing: 1.25,
};

/** Office가 글꼴을 대체해도 들어가도록, 조합 문자 묶음의 인쇄 글자마다 전각 폭과 여유를 둡니다. */
function cellTextWidth(cluster: string): number {
  if (cluster === ' ') return 0.5;
  const printable = cluster
    .normalize('NFC')
    .replace(/[\p{Mark}\p{Format}\p{Emoji_Modifier}]/gu, '');
  return Math.max(1, Array.from(printable).length) * 1.2;
}

/** 물리 열 너비를 em 단위로 환산합니다. 줄 경계에서도 원래 문자 묶음과 공백을 보존합니다. */
function wrapText(text: string, width: number, fontSize: number): string[] {
  const capacity = (width * 72) / fontSize;
  const lines: string[] = [];
  for (const paragraph of text.split('\n')) {
    const chars = Array.from(
      graphemes.segment(paragraph),
      (part: Intl.SegmentData): string => part.segment,
    );
    if (!chars.length) lines.push('');
    let start = 0;
    while (start < chars.length) {
      let end = start;
      let lastSpace = start;
      let used = 0;
      while (end < chars.length) {
        const char = chars[end]!;
        const weight = cellTextWidth(char);
        if (end > start && used + weight > capacity) break;
        used += weight;
        end += 1;
        if (/\s/.test(char)) lastSpace = end;
      }
      if (end < chars.length && lastSpace > start) end = lastSpace;
      lines.push(chars.slice(start, end).join(''));
      start = end;
    }
  }
  return lines;
}

/** PptxGenJS와 PowerPoint가 같은 최소 행 높이를 사용하도록 인치로 계산합니다. */
export function slideRowHeight(cells: string[]): number {
  return (
    2 * SLIDE_TABLE.marginY +
    cells.reduce(
      (lines: number, cell: string): number =>
        Math.max(lines, cell.split('\n').length),
      1,
    ) *
      SLIDE_TABLE.lineHeight
  );
}

/** 표 머리글을 반복하고 한 쪽보다 높은 행은 각 셀의 남은 줄을 다음 쪽에 이어 씁니다. */
function paginateRows(rows: string[][]): TablePage[] {
  // 행 수에 관계없이 함수 인수 한도를 넘기지 않고 열별 최장 너비를 한 번에 구합니다.
  const longest = [1];
  for (const row of rows) {
    row.forEach((cell: string, column: number): void => {
      longest[column] = Math.max(longest[column] ?? 1, displayWidth(cell));
    });
  }
  const count = longest.length;
  const weights = longest.map(Math.sqrt);
  const total = weights.reduce((sum: number, w: number): number => sum + w, 0);
  const baseWidth = 0.7;
  const widths = weights.map(
    (w: number): number =>
      baseWidth + ((SLIDE_TABLE.width - baseWidth * count) * w) / total,
  );
  const wrapped = (row: string[]): string[][] =>
    widths.map((width: number, i: number): string[] =>
      wrapText(
        row[i] ?? '',
        width - 2 * SLIDE_TABLE.marginX,
        SLIDE_TABLE.fontSize,
      ),
    );
  const slices = (cells: string[][], maxLines: number): string[][] => {
    const result: string[][] = [];
    const length = cells.reduce(
      (lines: number, cell: string[]): number => Math.max(lines, cell.length),
      1,
    );
    for (let start = 0; start < length; start += maxLines)
      result.push(
        cells.map((cell: string[]): string =>
          cell.slice(start, start + maxLines).join('\n'),
        ),
      );
    return result;
  };
  const maxLines = (height: number): number =>
    Math.max(
      1,
      Math.floor((height - 2 * SLIDE_TABLE.marginY) / SLIDE_TABLE.lineHeight),
    );
  const pages: TablePage[] = [];
  const headerCells = wrapped(rows[0] ?? []);
  const maxHeaderLines = maxLines(SLIDE_TABLE.height - slideRowHeight(['']));
  const longHeader = headerCells.some(
    (cell: string[]): boolean => cell.length > maxHeaderLines,
  );
  // 머리글 전용 장에 전문을 싣고, 본문 장의 절반 이상을 데이터 행에 남깁니다.
  const headerParts = slices(
    headerCells,
    longHeader ? maxLines(SLIDE_TABLE.height / 2) : maxHeaderLines,
  );
  const header = headerParts[0] ?? [];
  if (longHeader) {
    headerParts.forEach((part: string[], index: number): void => {
      pages.push({
        rows: [part],
        widths,
        caption: `표 머리글 ${index + 1}/${headerParts.length}`,
      });
    });
  }
  const caption = longHeader ? '머리글 첫 부분 반복' : undefined;
  let page = [header];
  const headerHeight = slideRowHeight(header);
  let height = headerHeight;
  for (const row of rows.slice(1)) {
    for (const part of slices(
      wrapped(row),
      maxLines(SLIDE_TABLE.height - headerHeight),
    )) {
      const rowHeight = slideRowHeight(part);
      if (
        page.length > 1 &&
        (height + rowHeight > SLIDE_TABLE.height ||
          page.length > MAX_TABLE_ROWS)
      ) {
        pages.push({ rows: page, widths, caption });
        page = [header];
        height = headerHeight;
      }
      page.push(part);
      height += rowHeight;
    }
  }
  if (page.length > 1 || !pages.length)
    pages.push({ rows: page, widths, caption });
  return pages;
}

/** 넓은 표는 원래 열 순서로 나누고, 다음 구간에 첫 열을 다시 실어 같은 행을 찾게 합니다. */
function tablePages(rows: string[][]): TablePage[] {
  const count = rows.reduce(
    (max: number, row: string[]): number => Math.max(max, row.length),
    0,
  );
  if (count <= MAX_TABLE_COLUMNS) return paginateRows(rows);
  const pages: TablePage[] = [];
  for (let start = 1; start < count; start += MAX_TABLE_COLUMNS - 1) {
    const end = Math.min(count, start + MAX_TABLE_COLUMNS - 1);
    const columns = rows.map((row: string[]): string[] => [
      row[0] ?? '',
      ...row.slice(start, end),
    ]);
    const first = start === 1 ? 1 : start + 1;
    const range = first === end ? String(first) : `${first}–${end}`;
    const columnLabel = `전체 ${count}열 중 ${range}열${start === 1 ? '' : ' · 첫 열 반복'}`;
    for (const page of paginateRows(columns)) {
      pages.push({
        ...page,
        caption: page.caption
          ? `${columnLabel} · ${page.caption}`
          : columnLabel,
      });
    }
  }
  return pages;
}

type TextBlock = Exclude<OutlineBlock, { kind: 'table' }>;

/** 실제 출력과 페이지 계산에 같은 글자 크기와 줄 간격(포인트)을 씁니다. */
export function bodyTextStyle(block: TextBlock): {
  fontSize: number;
  lineSpacing: number;
} {
  const fontSize =
    block.kind === 'heading'
      ? 18
      : block.kind === 'code' || block.kind === 'diagram'
        ? 12
        : 16;
  return { fontSize, lineSpacing: fontSize * 1.25 };
}

/** 목록은 PptxGenJS의 단계별 기본 들여쓰기 27포인트를 제외합니다. */
function bodyLines(block: TextBlock): string[] {
  const indent =
    block.kind === 'item' ? (Math.min(block.level, 4) + 1) * 27 : 0;
  return wrapText(
    block.text,
    SLIDE_BODY.w - indent / 72,
    bodyTextStyle(block).fontSize,
  );
}

/** H1과 첫 문단은 표지로, 나머지는 H2마다 절로 나눕니다. 첫 H2 앞의 글은 '개요' 절이 됩니다. */
function coverAndSections(
  blocks: OutlineBlock[],
  fallbackTitle: string,
): { title: string; subtitle: string; sections: Slide[] } {
  let title = fallbackTitle;
  let index = 0;
  const first = blocks[0];
  if (first?.kind === 'heading' && first.level === 1) {
    title = first.text || fallbackTitle;
    index = 1;
  }
  const sections: Slide[] = [];
  let current: Slide | null = null;
  const cover: OutlineBlock[] = [];
  for (; index < blocks.length; index += 1) {
    const block = blocks[index];
    if (!block) break;
    if (block.kind === 'heading' && block.level <= 2) {
      current = { title: block.text, blocks: [] };
      sections.push(current);
    } else if (current) current.blocks.push(block);
    else cover.push(block);
  }
  let subtitle = '';
  const opening = cover.find(
    (value: OutlineBlock): boolean => value.kind === 'paragraph',
  );
  if (opening?.kind === 'paragraph') {
    const { w, h, fontSize, lineSpacing } = SLIDE_SUBTITLE;
    const lines = wrapText(opening.text, w, fontSize);
    if (lines.length * lineSpacing <= h * 72) {
      subtitle = lines.join('\n');
      cover.splice(cover.indexOf(opening), 1);
    }
  }
  if (cover.length) sections.unshift({ title: '개요', blocks: cover });
  return { title, subtitle, sections };
}

/** 한 절을 여러 장으로 나눕니다. 이어지는 장에는 "(계속)"을, 표와 그림에는 별도 장을 씁니다. */
function sectionSlides(section: Slide): Slide[] {
  const slides: Slide[] = [];
  // 표와 제목의 영역을 분리합니다. 두 줄에도 안 들어가는 절 제목은 전문을 먼저 싣습니다.
  const { width, height, fullHeight, fontSize, compactSize, lineSpacing } =
    SLIDE_HEADING;
  const suffix = ' (계속)';
  let label = section.title;
  const compactLines = wrapText(label + suffix, width, compactSize);
  if (compactLines.length * compactSize * lineSpacing > height * 72) {
    const fullLines = wrapText(label, width, fontSize);
    const perPage = Math.floor((fullHeight * 72) / (fontSize * lineSpacing));
    for (let start = 0; start < fullLines.length; start += perPage)
      slides.push({
        title: fullLines.slice(start, start + perPage).join('\n'),
        titleLayout: 'full',
        blocks: [],
      });
    label = fullLines[0]!.trimEnd() + '…';
  }
  const heading = (
    continued: boolean,
  ): Pick<Slide, 'title' | 'titleLayout'> => {
    const text = continued ? label + suffix : label;
    if (wrapText(text, width, fontSize).length === 1) return { title: text };
    return {
      title: wrapText(text, width, compactSize).join('\n'),
      titleLayout: 'compact',
    };
  };
  let page: OutlineBlock[] = [];
  let lines = 0;
  let usedHeight = 0;
  let part = 0;
  const flush = (table?: TablePage): void => {
    if (!page.length) return;
    slides.push({
      ...heading(part > 0),
      blocks: page,
      ...(table
        ? {
            tableColumnWidths: table.widths,
            tableCaption: table.caption,
          }
        : {}),
    });
    part += 1;
    page = [];
    lines = 0;
    usedHeight = 0;
  };
  if (!section.blocks.length) {
    if (label === section.title) slides.push({ ...heading(false), blocks: [] });
    return slides;
  }
  for (const block of section.blocks) {
    if (block.kind === 'table') {
      flush();
      for (const table of tablePages(block.rows)) {
        page = [{ kind: 'table', rows: table.rows }];
        flush(table);
      }
      continue;
    }
    if (block.kind === 'diagram') {
      flush();
      page = [block];
      flush();
      continue;
    }
    const wrapped = bodyLines(block);
    const step = bodyTextStyle(block).lineSpacing + SLIDE_BODY.paraSpaceAfter;
    const perPage = Math.min(MAX_LINES, Math.floor((SLIDE_BODY.h * 72) / step));
    for (let start = 0; start < wrapped.length; start += perPage) {
      const chunk = wrapped.slice(start, start + perPage);
      const size = chunk.length * step;
      if (
        start > 0 ||
        lines + chunk.length > MAX_LINES ||
        usedHeight + size > SLIDE_BODY.h * 72
      )
        flush();
      // 목록의 강제 줄바꿈은 새 번호를 만들므로 한 쪽 안에서는 자동 줄바꿈을 씁니다.
      page.push({
        ...block,
        text: chunk.join(block.kind === 'item' ? '' : '\n'),
      });
      lines += chunk.length;
      usedHeight += size;
    }
  }
  flush();
  return slides;
}

/**
 * 제목(H1)은 표지, H2는 슬라이드, H3 이하는 슬라이드 안의 굵은 줄입니다.
 * 내용이 많으면 같은 제목에 "(계속)"을 붙여 슬라이드를 나누고, 표는 셀 줄 수와 행 높이에 맞춰 별도 슬라이드에 둡니다.
 */
export function slidesFrom(
  blocks: OutlineBlock[],
  fallbackTitle: string,
): { title: string; subtitle: string; slides: Slide[] } {
  const { title, subtitle, sections } = coverAndSections(blocks, fallbackTitle);
  return { title, subtitle, slides: sections.flatMap(sectionSlides) };
}
