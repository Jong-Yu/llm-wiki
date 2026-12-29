import { app } from 'electron';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { openOfficeDocument } from './backend/OfficeDocument';

const FLAG = '--render-office-pages=';
const requestSchema = z.strictObject({
  original: z.string(),
  directory: z.string(),
  numbers: z.array(z.number().int().min(1)).max(100),
  width: z.number().int().min(100).max(4000),
});

/** 개인 실행기가 이 앱을 그리기 도구로 부를 때 쓰는 명령입니다. 개발 중에는 앱 폴더도 함께 넘깁니다. */
export function officePagesCommand(): string {
  return JSON.stringify(
    app.isPackaged ? [process.execPath] : [process.execPath, app.getAppPath()],
  );
}

/** 그리기 요청 파일의 위치입니다. 일반 실행이면 null입니다. */
export function officePagesRequest(): string | null {
  return (
    process.argv
      .find((value: string): boolean => value.startsWith(FLAG))
      ?.slice(FLAG.length) ?? null
  );
}

/**
 * 창과 앱 설정을 열지 않고 PPTX의 고른 쪽만 PNG로 남깁니다.
 * 결과는 같은 폴더의 result.json에 적고, 켜져 있는 앱과 설정 폴더를 나누지 않습니다.
 */
export async function renderOfficePages(requestFile: string): Promise<void> {
  // 기다리기 전에 정해야 켜져 있는 앱의 설정을 열지 않습니다.
  const profile = join(dirname(requestFile), 'viewer-profile');
  app.setPath('userData', profile);
  app.setPath('sessionData', profile);
  const request = requestSchema.parse(
    JSON.parse(await readFile(requestFile, 'utf8')),
  );
  if (process.platform === 'darwin') app.setActivationPolicy('prohibited');
  await app.whenReady();
  const document = await openOfficeDocument(
    'pptx',
    await readFile(request.original),
  );
  try {
    for (const number of request.numbers) {
      if (number > document.pageCount) continue;
      const { png } = await document.render(number, request.width);
      await writeFile(join(request.directory, `${number}.png`), png, {
        mode: 0o600,
        flag: 'wx',
      });
    }
    await writeFile(
      join(request.directory, 'result.json'),
      JSON.stringify({ pageCount: document.pageCount }),
      { mode: 0o600, flag: 'wx' },
    );
  } finally {
    document.close();
  }
}
