import { app, dialog } from 'electron';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

/** 모든 앱 패키지(S-1-15-2-1)에 읽기·실행만 허용합니다. Program Files의 기본 권한과 같습니다. */
const PACKAGE_READ_GRANT = '*S-1-15-2-1:(OI)(CI)(RX)';

function icacls(...options: string[]): boolean {
  const result = spawnSync(
    join(process.env.SystemRoot ?? 'C:\\Windows', 'System32/icacls.exe'),
    options,
    { stdio: 'ignore', windowsHide: true, timeout: 120_000 },
  );
  return result.status === 0;
}

/** 특정 앱 패키지의 권한만 있고 전체 앱 패키지의 권한이 없으면 Windows가 샌드박스의 읽기를 거부합니다. */
export function blocksSandbox(descriptor: string): boolean {
  return (
    /;S-1-15-2-\d+-[\d-]+\)/.test(descriptor) &&
    !/\(A;[^()]*;(?:AC|S-1-15-2-1|S-1-15-2-2)\)/.test(descriptor)
  );
}

/** 표시 언어와 무관한 SDDL로 읽습니다. 확인하지 못하면 정상으로 보고 시작을 막지 않습니다. */
function sandboxBlocked(file: string): boolean {
  let work: string | undefined;
  try {
    work = mkdtempSync(join(tmpdir(), 'llm-wiki-access-'));
    const saved = join(work, 'acl.txt');
    return (
      icacls(file, '/save', saved) &&
      blocksSandbox(readFileSync(saved, 'utf16le'))
    );
  } catch {
    return false;
  } finally {
    if (work) rmSync(work, { recursive: true, force: true });
  }
}

/**
 * 다른 프로그램이 상위 폴더에 남긴 권한을 물려받으면 Electron이 창 없이 종료합니다.
 * Electron의 검사보다 먼저 끝나야 하므로 진입점에서 동기로 실행합니다.
 */
export function ensureInstallFolderAccess(): boolean {
  if (process.platform !== 'win32' || !app.isPackaged) return true;
  const folder = dirname(process.execPath);
  const file = join(folder, 'icudtl.dat');
  if (!sandboxBlocked(file)) return true;
  icacls(folder, '/grant', PACKAGE_READ_GRANT, '/Q');
  if (!sandboxBlocked(file)) return true;
  dialog.showErrorBox(
    'LLM Wiki를 열지 못했습니다',
    `앱 폴더의 Windows 접근 권한 때문에 앱을 시작할 수 없고, 자동으로 고치지도 못했습니다.\n\n${folder}\n\nZIP을 다른 위치의 새 폴더에 다시 풀어 실행해 주세요. 폴더를 옮기면 권한도 따라갈 수 있으니 새로 풀어야 합니다. 저장된 자료와 설정은 그대로 있습니다.`,
  );
  return false;
}
