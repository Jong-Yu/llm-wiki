import { constants } from 'node:fs';
import type { Stats } from 'node:fs';
import { lstat, open } from 'node:fs/promises';

/** 보호 조건을 어긴 경우와 읽는 사이에 파일이 바뀐 경우를 구분합니다. */
export type PrivateFileProblem = 'unsafe' | 'changed';

/** 운영체제 파일 오류의 코드만 판별합니다. */
export function hasFileCode(error: unknown, code: string): boolean {
  return error instanceof Error && 'code' in error && error.code === code;
}

/** Windows는 폴더 보호 기능이 따로 확인하므로 그 밖에서만 소유자·권한을 봅니다. */
function ownedOnly(info: Stats): boolean {
  return (
    process.platform === 'win32' ||
    ((info.mode & 0o077) === 0 && info.uid === process.getuid?.())
  );
}

/** 링크가 아니고 본인만 접근하는 폴더인지 봅니다. 권한은 바꾸지 않습니다. */
export function isPrivateDirectory(info: Stats): boolean {
  return info.isDirectory() && !info.isSymbolicLink() && ownedOnly(info);
}

/** 본인만 접근하는 일반 파일 하나를 제한된 크기까지만 읽습니다. 링크와 중간 교체는 거부합니다. */
export async function readPrivateFile(
  path: string,
  maxBytes: number,
  failure: (problem: PrivateFileProblem) => Error,
): Promise<Buffer> {
  const before = await lstat(path);
  if (
    !before.isFile() ||
    before.isSymbolicLink() ||
    before.nlink !== 1 ||
    before.size > maxBytes ||
    !ownedOnly(before)
  )
    throw failure('unsafe');
  const file = await open(
    path,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0),
  );
  try {
    const after = await file.stat();
    if (
      after.ino !== before.ino ||
      after.dev !== before.dev ||
      after.size !== before.size ||
      after.nlink !== 1
    )
      throw failure('changed');
    const bytes = Buffer.alloc(before.size + 1);
    let length = 0;
    while (length < bytes.length) {
      const { bytesRead } = await file.read(
        bytes,
        length,
        bytes.length - length,
        length,
      );
      if (!bytesRead) break;
      length += bytesRead;
    }
    if (length !== before.size) throw failure('changed');
    return bytes.subarray(0, length);
  } finally {
    await file.close();
  }
}
