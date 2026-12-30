import { DocxDocument } from '@silurus/ooxml/docx';
import { fontResolver, PptxPresentation } from '@silurus/ooxml/pptx';
import { chartEx } from '@silurus/ooxml/chart-ex';
import { math } from '@silurus/ooxml/math';
import { regionMap } from '@silurus/ooxml/region-map';
import { threeD } from '@silurus/ooxml/three-d';
import { tiff } from '@silurus/ooxml/tiff';
import { XlsxSheetViewer, XlsxWorkbook } from '@silurus/ooxml/xlsx';
import type {
  OfficeFormat,
  OfficePageImage,
  OfficeViewer,
} from '@contracts/officeViewer.contract';
import { koreanFonts } from './fonts';
import { SHEET_HEIGHT, SHEET_WIDTH, sheetPages } from './sheetPages';
import type { Grid, SheetView } from './sheetPages';

type Draw = (page: number, width: number) => Promise<OfficePageImage>;
type SheetPage = { sheet: number; view: SheetView };
const FIRST_VIEW = { row: 1, col: 1, rows: 1, cols: 1, width: SHEET_WIDTH };

/** 비트맵을 흰 바탕의 PNG(base64)로 바꾸고 비트맵 메모리를 바로 돌려줍니다. */
function encode(bitmap: ImageBitmap): string {
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('office_canvas_unavailable');
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(bitmap, 0, 0);
  bitmap.close();
  return canvas.toDataURL('image/png').split(',')[1];
}

/** 지금 연 시트의 줄·열 시작 위치를 그리기 도구에서 읽습니다. */
function gridOf(
  viewer: Pick<XlsxSheetViewer, 'getCellViewportRect'>,
  rightToLeft: boolean,
): Grid {
  const rect = (
    row: number,
    col: number,
  ): { x: number; y: number; width: number; height: number } => {
    const found = viewer.getCellViewportRect({ row, col });
    if (!found) throw new Error('office_sheet_layout_unavailable');
    return found;
  };
  return {
    row: (index: number): number => {
      if (index <= 1_048_576) return rect(index, 1).y;
      const end = rect(1_048_576, 1);
      return end.y + end.height;
    },
    col: (index: number): number => {
      const at = rect(1, Math.min(index, 16_384));
      const start = rightToLeft ? -(at.x + at.width) : at.x;
      return index <= 16_384 ? start : start + at.width;
    },
  };
}

/** 빈 시트를 빼고 모든 시트의 화면 순서를 만듭니다. 모두 비었으면 처음 보이는 시트 한 장을 보입니다. */
async function listSheetPages(book: XlsxWorkbook): Promise<SheetPage[]> {
  const visible = Array.from(
    { length: book.sheetCount },
    (_value: unknown, sheet: number): number => sheet,
  ).filter((sheet: number): boolean => !book.isHidden(sheet));
  if (!visible.length) throw new Error('office_sheet_missing');
  const canvas = document.createElement('canvas');
  canvas.style.cssText = 'width:640px;height:480px';
  document.body.append(canvas);
  const viewer = XlsxSheetViewer.fromWorkbook(canvas, book);
  const pages: SheetPage[] = [];
  try {
    for (const sheet of visible) {
      const content = await book.getWorksheet(sheet);
      // 차트만 있는 시트와 읽지 못한 시트에는 칸이 없어 한 장으로 그립니다.
      if (content.isChartSheet || content.isDialogSheet || content.parseError) {
        pages.push({ sheet, view: FIRST_VIEW });
        continue;
      }
      await viewer.goToSheet(sheet);
      for (const view of sheetPages(
        content,
        gridOf(viewer, content.rightToLeft === true),
      ))
        pages.push({ sheet, view });
    }
  } finally {
    viewer.destroy();
    canvas.remove();
  }
  return pages.length ? pages : [{ sheet: visible[0], view: FIRST_VIEW }];
}

/** 앱 본체가 준 문서 하나를 열고 쪽 수와 쪽 그리기를 준비합니다. */
async function load(
  format: OfficeFormat,
): Promise<{ pageCount: number; draw: Draw }> {
  const response = await fetch('/document');
  if (!response.ok) throw new Error('office_document_missing');
  const bytes = await response.arrayBuffer();
  const options = {
    cjkFallback: 'kr',
    regionalFormat: 'ko-KR',
    fonts: [fontResolver(koreanFonts)],
    math,
    tiff,
    chartEx,
    threeD,
    regionMap,
  } as const;
  if (format === 'xlsx') {
    const book = await XlsxWorkbook.load(bytes, options);
    const pages = await listSheetPages(book);
    return {
      pageCount: pages.length,
      draw: async (page: number, width: number): Promise<OfficePageImage> => {
        const { sheet, view } = pages[page - 1];
        return {
          png: encode(
            // 화면을 채우는 만큼 이어지는 칸도 함께 그립니다.
            await book.renderViewportToBitmap(
              sheet,
              {
                row: view.row,
                col: view.col,
                rows: view.rows + 60,
                cols: view.cols + 30,
              },
              {
                width: view.width,
                height: SHEET_HEIGHT,
                dpr: width / view.width,
              },
            ),
          ),
          label: book.sheetNames[sheet],
        };
      },
    };
  }
  if (format === 'pptx') {
    const slides = await PptxPresentation.load(bytes, options);
    await slides.waitUntilLayoutComplete();
    return {
      pageCount: slides.slideCount,
      draw: async (page: number, width: number): Promise<OfficePageImage> => ({
        png: encode(
          await slides.renderSlideToBitmap(page - 1, { width, dpr: 1 }),
        ),
      }),
    };
  }
  const pages = await DocxDocument.load(bytes, options);
  return {
    pageCount: pages.pageCount,
    draw: async (page: number, width: number): Promise<OfficePageImage> => ({
      png: encode(await pages.renderPageToBitmap(page - 1, { width, dpr: 1 })),
    }),
  };
}

let opened: { draw: Draw } | null = null;
const viewer: OfficeViewer = {
  open: async (format: OfficeFormat): Promise<number> => {
    const loaded = await load(format);
    opened = loaded;
    return loaded.pageCount;
  },
  render: async (page: number, width: number): Promise<OfficePageImage> => {
    if (!opened) throw new Error('office_document_missing');
    return opened.draw(page, width);
  },
};
window.officeViewer = viewer;
