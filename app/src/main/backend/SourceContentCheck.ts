import { createHash } from 'node:crypto';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import type { SourceFormat } from '@contracts/documents.contract';
import { aiArguments, personalAi } from './personalAi';
import {
  assertPersonalRuntime,
  createPrivateExecution,
  personalRuntimePaths,
  runPersonalCommand,
} from './personalProcess';
import type { PersonalRuntime } from './personalProcess';

/** 등록 뒤의 변환도 같은 값을 써야 올리기 전에 읽은 결과를 다시 쓸 수 있습니다. */
const OCR = { mode: 'auto', language: 'kor+eng' } as const;
/** 변환 상한 30분에 AI 그림 읽기와 정리 여유를 더한 시간입니다. */
const CHECK_TIMEOUT_MS = 45 * 60_000;
const resultSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), masked: z.boolean() }),
  z.object({ ok: z.literal(false), code: z.string() }),
]);

export type SourceCheckResult =
  | { state: 'clean' }
  | { state: 'masked'; content: Buffer };
export type CheckSourceContent = (
  file: { filename: string; format: SourceFormat; bytes: Buffer },
  signal: AbortSignal,
) => Promise<SourceCheckResult>;

/** 값이 없던 파일을 읽은 결과입니다. 앱이 켜져 있는 동안 등록 뒤 변환이 한 번 가져갑니다. */
const readings = new Map<string, string>();

/** 같은 바이트를 이미 읽은 폴더를 돌려줍니다. 없으면 변환기가 처음부터 읽습니다. */
export function checkedReading(sourceSha256: string): string | undefined {
  return readings.get(sourceSha256);
}

/** 변환이 결과를 옮겨 담은 뒤에는 이 확인이 만든 폴더만 지웁니다. */
export async function releaseCheckedReading(
  sourceSha256: string,
): Promise<void> {
  const directory = readings.get(sourceSha256);
  if (!directory) return;
  readings.delete(sourceSha256);
  await rm(join(directory, '..'), { recursive: true, force: true });
}

/** 파일을 서버로 보내기 전에 이 PC에서 읽어 비밀번호·인증키·주민등록번호가 있는지 확인합니다. 확인하지 못하면 오류입니다. */
export function createSourceContentCheck(options: {
  workRoot: string;
  runtime?: PersonalRuntime;
}): CheckSourceContent {
  // 확인 도중 앱이 꺼졌다면 가리기 전의 글이 남아 있을 수 있어, 이 확인만 쓰는 폴더를 켤 때 비웁니다.
  const emptied = rm(options.workRoot, { recursive: true, force: true }).catch(
    (): void => {},
  );
  return async (
    file: Parameters<CheckSourceContent>[0],
    signal: AbortSignal,
  ): Promise<SourceCheckResult> => {
    const runtime = options.runtime ?? personalRuntimePaths();
    await emptied;
    await assertPersonalRuntime(runtime);
    const execution = await createPrivateExecution(
      runtime,
      options.workRoot,
      '',
    );
    const work = execution.workDirectory;
    const cancelFile = join(execution.directory, 'cancel');
    // 변환기가 자기 자식까지 끝낼 수 있게 신호보다 취소 파일을 먼저 남깁니다.
    const cancel = (): void => {
      void writeFile(cancelFile, '', { mode: 0o600 }).catch((): void => {});
    };
    signal.addEventListener('abort', cancel);
    let keep = false;
    try {
      await execution.cleanupAuth();
      const original = join(work, `original.${file.format}`);
      await writeFile(original, file.bytes, { mode: 0o600, flag: 'wx' });
      const run = await runPersonalCommand(
        runtime,
        [
          '-B',
          '-m',
          'tools.source_check_cli',
          '--file',
          original,
          '--format',
          file.format,
          `--filename=${file.filename}`,
          '--cancel-file',
          cancelFile,
          '--ocr',
          OCR.mode,
          '--ocr-language',
          OCR.language,
          ...aiArguments(await personalAi('analysis')),
        ],
        {
          maxBytes: 16384,
          timeoutMs: CHECK_TIMEOUT_MS,
          terminateGraceMs: 10_000,
          signal,
        },
      );
      if (run.timedOut) throw new Error('conversion_timeout');
      if (run.tooLarge) throw new Error('source_check_failed');
      const result = resultSchema.parse(JSON.parse(run.output));
      if (!result.ok) throw new Error(result.code);
      if (result.masked)
        return {
          state: 'masked',
          content: await readFile(join(work, 'masked.md')),
        };
      const sourceSha256 = createHash('sha256')
        .update(file.bytes)
        .digest('hex');
      await releaseCheckedReading(sourceSha256);
      readings.set(sourceSha256, work);
      keep = true;
      return { state: 'clean' };
    } finally {
      signal.removeEventListener('abort', cancel);
      if (!keep)
        await rm(execution.directory, { recursive: true, force: true });
    }
  };
}
