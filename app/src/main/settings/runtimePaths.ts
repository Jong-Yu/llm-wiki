import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { access, realpath, stat } from 'node:fs/promises';
import { delimiter, dirname, isAbsolute, join, normalize } from 'node:path';
import type {
  RuntimePathCandidate,
  RuntimePathKind,
  RuntimePathOptions,
  RuntimeSettings,
} from '@contracts/runtime.contract';
import { findAiExecutables } from '../backend/personalAi';
import type { BundledRuntimePaths } from './bundledRuntime';
import { withMacToolPaths } from './runtimeDiagnostics';

export type ChoosePath = (
  kind: RuntimePathKind,
  hint?: string,
) => Promise<string | null>;
type Entry = { candidate: RuntimePathCandidate; identity: string };
type Language = '한국어' | '영어';

/** 기기에 설치된 실제 언어 파일을 읽을 수 있을 때만 해당 언어를 표시합니다. */
async function languages(directory: string): Promise<Language[]> {
  const result: Language[] = [];
  for (const code of ['kor', 'eng']) {
    try {
      const file = join(directory, code + '.traineddata');
      const info = await stat(file);
      if (!info.isFile() || !info.size) continue;
      await access(file, constants.R_OK);
      result.push(code === 'kor' ? '한국어' : '영어');
    } catch {
      /* 없는 언어를 지원한다고 표시하지 않습니다. */
    }
  }
  return result;
}

/** 프로그램을 호출하지 않고 필요한 파일·권한과 설치 폴더에 명시된 버전만 확인합니다. */
async function inspect(
  kind: RuntimePathKind,
  path: string,
  settings: RuntimeSettings,
): Promise<Entry | null> {
  if (!isAbsolute(path) || path.length > 4096) return null;
  try {
    const directory = kind === 'root' || kind === 'tessdata';
    const actual = await realpath(path);
    const info = await stat(actual);
    if (directory ? !info.isDirectory() : !info.isFile()) return null;
    await access(
      actual,
      directory || process.platform === 'win32'
        ? constants.R_OK
        : constants.X_OK,
    );
    if (kind === 'root') {
      const doctor = join(actual, 'tools', 'runtime_doctor.py');
      if (!(await stat(doctor)).isFile()) return null;
      await access(doctor, constants.R_OK);
    }
    const candidate: RuntimePathCandidate = {
      id: randomUUID(),
      path,
      recommended: false,
    };
    // 실행 파일명에 든 숫자나 상위 임의 경로는 버전으로 해석하지 않습니다.
    const version = actual.match(
      /[/\\](?:Cellar[/\\][^/\\]+|versions)[/\\]v?(\d+\.\d+(?:\.\d+){0,2})(?:_\d+)?[/\\](?:bin|sbin)[/\\][^/\\]+$/iu,
    )?.[1];
    if (version && version.length <= 60 && !directory)
      candidate.version = version;
    if (kind === 'tessdata' || kind === 'tesseract') {
      const folder =
        kind === 'tessdata'
          ? actual
          : settings.tessdata ||
            join(dirname(actual), '..', 'share', 'tessdata');
      const found = await languages(folder);
      if (kind === 'tessdata' && !found.length) return null;
      if (found.length) candidate.languages = found;
    }
    return {
      candidate,
      identity: JSON.stringify([
        actual,
        info.dev,
        info.ino,
        info.size,
        info.mtimeMs,
      ]),
    };
  } catch {
    return null;
  }
}

/** 기존 설정, 앱에 동봉한 경로, 늘 쓰는 설치 위치 외에는 자동 탐색하지 않습니다. */
async function locations(
  kind: RuntimePathKind,
  settings: RuntimeSettings,
  bundled: BundledRuntimePaths | null,
): Promise<string[]> {
  const paths = [settings[kind]];
  if (kind === 'codex' || kind === 'claude') {
    paths.push(...(await findAiExecutables(kind)));
  } else {
    if (bundled) paths.push(bundled[kind]);
    if (kind === 'python' && isAbsolute(settings.root)) {
      paths.push(
        join(
          settings.root,
          process.platform === 'win32'
            ? '.venv/Scripts/python.exe'
            : '.venv/bin/python',
        ),
      );
    }
    if (kind === 'tesseract') {
      for (const item of withMacToolPaths(process.env.PATH).split(delimiter)) {
        const folder = item.replace(/^"(.*)"$/u, '$1');
        if (isAbsolute(folder))
          paths.push(
            join(
              folder,
              process.platform === 'win32' ? 'tesseract.exe' : 'tesseract',
            ),
          );
      }
    }
    if (kind === 'tessdata' && isAbsolute(settings.tesseract)) {
      const folder = dirname(settings.tesseract);
      paths.push(join(folder, 'tessdata'), join(folder, '../share/tessdata'));
    }
  }
  return [
    ...new Set(paths.filter((path: string): boolean => isAbsolute(path))),
  ];
}

/** 설정 창의 이번 후보만 기억합니다. 입력한 문자열은 새 파일이나 실행 명령으로 사용하지 않습니다. */
export class RuntimePathPicker {
  #entries: Entry[] = [];
  #kind: RuntimePathKind | null = null;

  /** 성공한 저장이나 되돌리기 뒤에 이전 후보를 다시 쓸 수 없게 합니다. */
  close(): void {
    this.#kind = null;
    this.#entries = [];
  }
  /** 위치 변경을 열 때 이전 후보 식별자를 폐기합니다. */
  async list(
    kind: RuntimePathKind,
    settings: RuntimeSettings,
    bundled: BundledRuntimePaths | null,
  ): Promise<RuntimePathOptions> {
    this.#kind = kind;
    this.#entries = [];
    const paths = await locations(kind, settings, bundled);
    for (const path of paths) {
      const entry = await inspect(kind, path, settings);
      if (
        entry &&
        !this.#entries.some(
          (other: Entry): boolean => other.identity === entry.identity,
        )
      )
        this.#entries.push(entry);
      if (this.#entries.length >= 31) break;
    }
    return this.#view(kind);
  }

  /** 알려진 후보는 바로 대조하고, 새 경로는 반드시 OS에서 사용자가 고른 값만 점검합니다. */
  async browse(
    kind: RuntimePathKind,
    settings: RuntimeSettings,
    choose: ChoosePath,
    hint?: string,
  ): Promise<RuntimePathOptions> {
    if (this.#kind !== kind) throw new Error('path_session_expired');
    if (
      hint &&
      (!isAbsolute(hint) ||
        (process.platform === 'win32' && !/^[a-z]:[/\\]/iu.test(hint)))
    )
      return this.#view(kind, undefined, '이 PC의 전체 경로를 입력해 주세요.');
    const known =
      hint &&
      this.#entries.find(
        (item: Entry): boolean =>
          normalize(item.candidate.path) === normalize(hint),
      );
    const path = known ? known.candidate.path : await choose(kind, hint);
    if (!path) return this.#view(kind, undefined, '위치 선택을 취소했습니다.');
    const entry = await inspect(kind, path, settings);
    if (!entry)
      return this.#view(
        kind,
        undefined,
        '필요한 파일이나 접근 권한을 확인할 수 없습니다. 다른 위치를 선택해 주세요.',
      );
    this.#entries = [
      entry,
      ...this.#entries.filter(
        (old: Entry): boolean => old.candidate.path !== path,
      ),
    ].slice(0, 32);
    return this.#view(kind, entry.candidate.id, '위치 점검 통과');
  }

  /** 저장 직전에도 이번에 고른 파일과 같은 대상인지 다시 확인합니다. */
  async resolve(
    kind: RuntimePathKind,
    id: string,
    settings: RuntimeSettings,
  ): Promise<RuntimePathCandidate> {
    const item = this.#entries.find(
      (row: Entry): boolean => row.candidate.id === id,
    );
    if (!item || kind !== this.#kind) throw new Error('path_session_expired');
    const verified = await inspect(kind, item.candidate.path, settings);
    if (!verified || item.identity !== verified.identity)
      throw new Error('path_changed');
    return verified.candidate;
  }

  /** 실제로 한글과 영어를 모두 찾은 후보가 하나일 때에만 추천합니다. */
  #view(
    kind: RuntimePathKind,
    selected?: string,
    message?: string,
  ): RuntimePathOptions {
    const supported = this.#entries.filter(
      (entry: Entry): boolean => entry.candidate.languages?.length === 2,
    );
    const candidates = this.#entries.map(
      (entry: Entry): RuntimePathCandidate => ({
        ...entry.candidate,
        recommended: supported.length === 1 && supported[0] === entry,
      }),
    );
    return { kind, candidates, selected, message };
  }
}
