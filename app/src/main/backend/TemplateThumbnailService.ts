import { extname } from 'node:path';
import { officeFormatSchema } from '@contracts/officeViewer.contract';
import { openOfficeDocument } from './OfficeDocument';
import type { OpenOfficeDocument } from './OfficeDocument';

const MAX_THUMBNAIL_BYTES = 2 * 1024 * 1024;
const WIDTH = 480;

/**
 * 템플릿 양식(Word·엑셀·PPT)의 첫 장 그림을 원본 미리보기와 같은 숨은 창에서 만듭니다.
 * 만들지 못하면 그림 없이 저장하도록 null을 돌려줍니다.
 */
export class TemplateThumbnailService {
  readonly #open: OpenOfficeDocument;
  #queue: Promise<void> = Promise.resolve();

  constructor(open: OpenOfficeDocument = openOfficeDocument) {
    this.#open = open;
  }

  /** 큰 양식 여러 개를 동시에 열지 않도록 한 번에 하나씩 만듭니다. */
  make(filename: string, bytes: Uint8Array): Promise<Uint8Array | null> {
    const result = this.#queue.then((): Promise<Uint8Array | null> =>
      this.#make(filename, bytes),
    );
    this.#queue = result.then(
      (): void => {},
      (): void => {},
    );
    return result;
  }

  async #make(filename: string, bytes: Uint8Array): Promise<Uint8Array | null> {
    const format = officeFormatSchema.safeParse(
      extname(filename).slice(1).toLowerCase(),
    );
    if (!format.success) return null;
    try {
      const document = await this.#open(format.data, bytes);
      try {
        const { png } = await document.render(1, WIDTH);
        return png.byteLength <= MAX_THUMBNAIL_BYTES
          ? Uint8Array.from(png)
          : null;
      } finally {
        document.close();
      }
    } catch {
      return null;
    }
  }
}
