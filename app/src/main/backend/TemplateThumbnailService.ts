import { readFile, rm, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { z } from 'zod';
import {
  assertPersonalRuntime,
  createPrivateExecution,
  personalRuntimePaths,
  runPersonalCommand,
} from './personalProcess';
import type { PersonalRuntime } from './personalProcess';

const OFFICE = new Set(['docx', 'xlsx', 'pptx']);
const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const MAX_THUMBNAIL_BYTES = 2 * 1024 * 1024;
const WIDTH = 480;
const outputSchema = z.object({ ok: z.literal(true) });
type Options = {
  workRoot: string;
  runtime?: PersonalRuntime;
  /** 큰 그림을 갤러리 크기로 줄입니다. 기본은 Electron nativeImage입니다. */
  resize?: (png: Buffer) => Promise<Buffer>;
};

/** Electron 안에서만 쓰는 기본 줄이기. 줄이지 못하면 원래 그림을 둡니다. */
async function resizeWithElectron(png: Buffer): Promise<Buffer> {
  const { nativeImage } = await import('electron');
  const image = nativeImage.createFromBuffer(png);
  if (image.isEmpty() || image.getSize().width <= WIDTH) return png;
  return image.resize({ width: WIDTH, quality: 'good' }).toPNG();
}

/**
 * 템플릿 양식(Word·엑셀·PPT)의 첫 장 그림을 이 PC의 LibreOffice로 만듭니다.
 * 원본 미리보기와 같은 실행기를 쓰며, 만들지 못하면 그림 없이 저장하도록 null을 돌려줍니다.
 */
export class TemplateThumbnailService {
  readonly #options: Options;
  #queue: Promise<void> = Promise.resolve();

  constructor(options: Options) {
    this.#options = options;
  }

  /** 같은 실행 폴더를 쓰지 않도록 한 번에 하나씩 만듭니다. */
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
    const format = extname(filename).slice(1).toLowerCase();
    if (!OFFICE.has(format)) return null;
    const runtime = this.#options.runtime ?? personalRuntimePaths();
    try {
      await assertPersonalRuntime(runtime);
    } catch {
      return null;
    }
    const execution = await createPrivateExecution(
      runtime,
      this.#options.workRoot,
      '',
    );
    try {
      await execution.cleanupAuth();
      await writeFile(
        join(execution.workDirectory, `source.${format}`),
        bytes,
        { mode: 0o600, flag: 'wx' },
      );
      for (const operation of ['prepare', 'render'])
        if (
          !(await this.#run(
            runtime,
            execution.workDirectory,
            format,
            operation,
          ))
        )
          return null;
      const png = await readFile(join(execution.workDirectory, 'page.png'));
      if (!png.subarray(0, 8).equals(PNG)) return null;
      const small = await (this.#options.resize ?? resizeWithElectron)(png);
      return small.subarray(0, 8).equals(PNG) &&
        small.byteLength <= MAX_THUMBNAIL_BYTES
        ? Uint8Array.from(small)
        : null;
    } catch {
      return null;
    } finally {
      await rm(execution.directory, { recursive: true, force: true });
    }
  }

  /** 실행기에는 로컬 작업 폴더와 형식·쪽 번호만 넘깁니다. */
  async #run(
    runtime: PersonalRuntime,
    work: string,
    format: string,
    operation: string,
  ): Promise<boolean> {
    const result = await runPersonalCommand(
      runtime,
      [
        '-B',
        '-m',
        'tools.source_preview_cli',
        operation,
        '--work-dir',
        work,
        '--format',
        format,
        '--page',
        '1',
      ],
      { maxBytes: 16384, timeoutMs: 120_000 },
    );
    if (result.timedOut || result.tooLarge || result.exitCode !== 0)
      return false;
    try {
      return outputSchema.safeParse(JSON.parse(result.output)).success;
    } catch {
      return false;
    }
  }
}
