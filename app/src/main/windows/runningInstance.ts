import { rmSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { z } from 'zod';

const instanceSchema = z.object({
  pid: z.number().int().positive(),
  version: z.string().min(1).max(40),
});

/** 실행 중인 앱의 버전을 남깁니다. 보조 표시이므로 실패해도 시작을 막지 않습니다. */
export async function recordRunningInstance(
  path: string,
  version: string,
): Promise<void> {
  await writeFile(path, JSON.stringify({ pid: process.pid, version })).catch(
    (): void => {},
  );
}

/** 정상 종료 때 지워, 기록을 남기지 않는 이전 버전을 같은 버전으로 오인하지 않게 합니다. */
export function clearRunningInstance(path: string): void {
  try {
    rmSync(path, { force: true });
  } catch {
    /* 남은 기록은 프로세스 번호로 걸러집니다. */
  }
}

/** 먼저 켜진 앱이 같은 버전일 때만 true입니다. 기록이 없거나 끝난 프로세스의 기록이면 다른 버전으로 봅니다. */
export async function isSameVersionRunning(
  path: string,
  version: string,
): Promise<boolean> {
  try {
    const running = instanceSchema.parse(
      JSON.parse(await readFile(path, 'utf8')),
    );
    process.kill(running.pid, 0);
    return running.version === version;
  } catch {
    return false;
  }
}
