import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { RECENT_ACCOUNT_LIMIT } from '@contracts/connection.contract';

const MAX_NAME = 160;
const MAX_SERVER_URL = 2048;
// 현재 계정과 최근 목록의 UTF-16 단위당 JSON 이스케이프 최대 6바이트, 계정별 키·시각 여유분입니다.
const MAX_PREFERENCES_BYTES =
  (RECENT_ACCOUNT_LIMIT + 1) * (6 * (MAX_NAME + MAX_SERVER_URL) + 256);
const identity = {
  name: z.string().min(1).max(MAX_NAME),
  serverUrl: z.string().min(1).max(MAX_SERVER_URL),
};
const accountSchema = z.strictObject({
  lastLoginAt: z.iso.datetime().optional(),
  ...identity,
});
const preferencesSchema = z.strictObject({
  version: z.literal(1),
  ...identity,
  autoRestore: z.boolean(),
  /** 최근 로그인한 계정(최근 것부터). 이 항목이 없는 옛 파일도 그대로 읽습니다. */
  recent: z.array(accountSchema).max(RECENT_ACCOUNT_LIMIT).optional(),
});
export type AccountPreferences = z.infer<typeof preferencesSchema>;
type Account = z.infer<typeof accountSchema>;

/** 지금 계정을 맨 앞에 두고 같은 이름·주소는 한 번만 남겨 최대 5개로 자릅니다. */
export function mergeRecentAccounts(
  current: Account,
  previous: readonly Account[],
): Account[] {
  const seen = new Set<string>();
  const merged: Account[] = [];
  for (const account of [current, ...previous]) {
    const key = JSON.stringify([account.name, account.serverUrl]);
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push({
      name: account.name,
      serverUrl: account.serverUrl,
      ...(account.lastLoginAt ? { lastLoginAt: account.lastLoginAt } : {}),
    });
  }
  return merged.slice(0, RECENT_ACCOUNT_LIMIT);
}

/** 이름·주소·최근 로그인 시각과 자동 복원 허용만 저장합니다. 토큰은 이 파일에 들어갈 수 없습니다. */
export class AccountPreferencesStore {
  #queue: Promise<unknown> = Promise.resolve();
  readonly directory: string;
  constructor(directory: string) {
    this.directory = directory;
  }

  /** 손상·링크 파일은 덮어쓰지 않고 복원을 차단합니다. */
  async load(): Promise<AccountPreferences | null> {
    try {
      const directory = await lstat(this.directory);
      if (
        !directory.isDirectory() ||
        directory.isSymbolicLink() ||
        (process.platform !== 'win32' &&
          ((directory.mode & 0o077) !== 0 ||
            directory.uid !== process.getuid?.()))
      )
        throw new Error('account_storage_unavailable');
      const path = join(this.directory, 'account.json');
      const info = await lstat(path);
      if (
        !info.isFile() ||
        info.isSymbolicLink() ||
        info.nlink !== 1 ||
        info.size > MAX_PREFERENCES_BYTES ||
        (process.platform !== 'win32' &&
          ((info.mode & 0o077) !== 0 || info.uid !== process.getuid?.()))
      )
        throw new Error('account_storage_unavailable');
      const file = await open(
        path,
        constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0),
      );
      try {
        const after = await file.stat();
        if (
          after.ino !== info.ino ||
          after.dev !== info.dev ||
          after.size > MAX_PREFERENCES_BYTES
        )
          throw new Error('account_storage_changed');
        const bytes = Buffer.alloc(MAX_PREFERENCES_BYTES + 1);
        const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
        if (bytesRead > MAX_PREFERENCES_BYTES)
          throw new Error('account_storage_unavailable');
        return preferencesSchema.parse(
          JSON.parse(bytes.subarray(0, bytesRead).toString('utf8')),
        );
      } finally {
        await file.close();
      }
    } catch (error: unknown) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
        return null;
      throw new Error('account_storage_unavailable');
    }
  }

  /**
   * 로그아웃 차단 기록을 원자적으로 확정하고 늦은 로그인 저장은 버립니다.
   * 최근 계정은 entry.recent가 있으면 그것을, 없으면 저장된 목록을 그대로 둡니다.
   */
  save(entry: AccountPreferences, current: () => boolean): Promise<boolean> {
    const task = this.#queue.then(async (): Promise<boolean> => {
      let temporary: string | null = null;
      try {
        await mkdir(this.directory, { recursive: true, mode: 0o700 });
        const info = await lstat(this.directory);
        if (
          !info.isDirectory() ||
          info.isSymbolicLink() ||
          (process.platform !== 'win32' &&
            ((info.mode & 0o077) !== 0 || info.uid !== process.getuid?.()))
        )
          return false;
        const existing = await this.load();
        if (!current()) return false;
        const recent = (entry.recent ?? existing?.recent ?? []).slice(
          0,
          RECENT_ACCOUNT_LIMIT,
        );
        const serialized = JSON.stringify(
          preferencesSchema.parse({ ...entry, recent }),
        );
        if (Buffer.byteLength(serialized) > MAX_PREFERENCES_BYTES) return false;
        temporary = join(this.directory, `.account-${randomUUID()}.tmp`);
        const file = await open(temporary, 'wx', 0o600);
        try {
          await file.writeFile(serialized);
          await file.sync();
        } finally {
          await file.close();
        }
        if (!current()) return false;
        await rename(temporary, join(this.directory, 'account.json'));
        temporary = null;
        if (process.platform !== 'win32') {
          const directory = await open(this.directory, 'r');
          try {
            await directory.sync();
          } finally {
            await directory.close();
          }
        }
        return true;
      } catch {
        return false;
      } finally {
        if (temporary) await unlink(temporary).catch((): void => {});
      }
    });
    this.#queue = task;
    return task;
  }
}
