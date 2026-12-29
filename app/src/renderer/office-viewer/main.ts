import { DocxDocument } from '@silurus/ooxml/docx';
import { fontResolver, PptxPresentation } from '@silurus/ooxml/pptx';
import { XlsxWorkbook } from '@silurus/ooxml/xlsx';
import type { ViewportRange } from '@silurus/ooxml/xlsx';
import type {
  OfficeFormat,
  OfficePageImage,
  OfficeViewer,
} from '@contracts/officeViewer.contract';
import { koreanFonts } from './fonts';
import { SHEET_HEIGHT, SHEET_WIDTH, sheetPages } from './sheetPages';

type Draw = (page: number, width: number) => Promise<OfficePageImage>;
type SheetPage = { sheet: number; view: ViewportRange };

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

/** 빈 시트를 빼고 모든 시트의 화면 순서를 만듭니다. 모두 비었으면 첫 시트 한 장을 보입니다. */
async function listSheetPages(book: XlsxWorkbook): Promise<SheetPage[]> {
  const pages: SheetPage[] = [];
  for (let sheet = 0; sheet < book.sheetCount; sheet += 1)
    if (!book.isHidden(sheet))
      for (const view of sheetPages(await book.getWorksheet(sheet)))
        pages.push({ sheet, view });
  return pages.length
    ? pages
    : [{ sheet: 0, view: { row: 1, col: 1, rows: 1, cols: 1 } }];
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
    fonts: [fontResolver(koreanFonts)],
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
              { ...view, rows: view.rows + 60, cols: view.cols + 30 },
              {
                width: SHEET_WIDTH,
                height: SHEET_HEIGHT,
                dpr: width / SHEET_WIDTH,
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
