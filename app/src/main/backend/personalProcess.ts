import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { StringDecoder } from 'node:string_decoder';
import {
  lstat,
  mkdir,
  mkdtemp,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { z } from 'zod';
import { AI_NETWORK_ENVIRONMENT } from '../settings/aiNetworkEnvironment';
import type { AiActivity } from '@contracts/aiSessions.contract';
import { aiEffortSchema } from '@contracts/runtime.contract';

export type PersonalRuntime = { projectRoot: string; python: string };
export type LocalExecution = {
  directory: string;
  workDirectory: string;
};
export type PrivateExecution = LocalExecution & {
  tokenFile: string;
  cleanupAuth: () => Promise<void>;
};

type ActivityRun<Context> = {
  context: Context;
  activity: AiActivity;
  stopping: boolean;
};

/** 현재 연결의 공개 활동만 복사하며 프로세스·인증 정보와 실행 상태는 소유 서비스에 남깁니다. */
export function runningActivities<Context>(
  runs: Iterable<ActivityRun<Context>>,
  isCurrent: (context: Context) => boolean,
): AiActivity[] {
  return [...runs]
    .filter((run: ActivityRun<Context>): boolean => isCurrent(run.context))
    .map((run: ActivityRun<Context>): AiActivity => ({
      ...run.activity,
      status: run.stopping ? 'stopping' : 'running',
    }));
}

/** 저장 설정이 적용된 공통 환경에서 개인 실행기 경로를 같은 우선순위로 고릅니다. */
export function personalRuntimePaths(
  fixed: Partial<PersonalRuntime> = {},
): PersonalRuntime {
  const projectRoot =
    fixed.projectRoot ||
    process.env.WIKI_CLIENT_ROOT ||
    process.env.WIKI_ANALYSIS_PROJECT_ROOT ||
    resolve(import.meta.dirname, '../../..');
  return {
    projectRoot,
    python:
      fixed.python ||
      process.env.WIKI_CLIENT_PYTHON ||
      process.env.WIKI_PYTHON ||
      process.env.WIKI_ANALYSIS_PYTHON ||
      join(
        projectRoot,
        process.platform === 'win32'
          ? '.venv/Scripts/python.exe'
          : '.venv/bin/python',
      ),
  };
}

const ownedProcesses = new WeakSet<ChildProcess>();
const closedProcesses = new WeakSet<ChildProcess>();
const stoppingProcesses = new WeakMap<ChildProcess, Promise<void>>();
const readyRuntimes = new Set<string>();
const capabilitiesSchema = z.object({
  private_files: z.literal(true),
  process_tree: z.literal(true),
  platform: z.literal('win32'),
  mechanism: z.literal('windows_job_and_dacl'),
});
const runtimeProbeSchema = capabilitiesSchema.extend({
  runtime_ready: z.literal(true),
  probe: z.literal('private_file_and_process_tree'),
});
const preparationSchema = capabilitiesSchema.extend({
  probe: z.literal('job_assignment_and_private_file'),
});

/** 보호 도우미의 제한된 JSON만 읽고 원문 오류나 비밀을 호출자에게 전달하지 않습니다. */
async function bridgeJson(
  runtime: PersonalRuntime,
  args: string[],
  input?: string,
): Promise<unknown> {
  const child = spawn(
    runtime.python,
    ['-B', '-m', 'core.runtime.desktop_bridge', ...args],
    {
      cwd: runtime.projectRoot,
      env: personalEnvironment(),
      shell: false,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    },
  );
  return new Promise<unknown>(
    (done: (value: unknown) => void, fail: (error: Error) => void): void => {
      let output = '';
      let rejected = false;
      const timer = setTimeout((): void => {
        rejected = true;
        child.kill('SIGKILL');
      }, 10_000);
      child.stdout.on('data', (chunk: Buffer): void => {
        if (output.length + chunk.length > 16384) {
          rejected = true;
          child.kill('SIGKILL');
        } else output += chunk.toString('utf8');
      });
      child.stderr.resume();
      child.stdin.on('error', (): void => {});
      child.on('error', (): void => {
        clearTimeout(timer);
        fail(new Error('private_runtime_unavailable'));
      });
      child.on('close', (code: number | null): void => {
        clearTimeout(timer);
        if (rejected || code !== 0) {
          fail(new Error('private_runtime_unavailable'));
          return;
        }
        try {
          done(JSON.parse(output));
        } catch {
          fail(new Error('private_runtime_invalid'));
        }
      });
      child.stdin.end(input);
    },
  );
}

/** 현재 Windows의 실제 파일/Job 검사를 요구하며 별도 앱 배포 인증과 구분합니다. */
export async function assertPersonalRuntime(
  runtime: PersonalRuntime,
): Promise<void> {
  if (process.platform !== 'win32') return;
  const result = z
    .object({ ok: z.literal(true), capabilities: runtimeProbeSchema })
    .safeParse(await bridgeJson(runtime, ['probe']));
  if (!result.success) throw new Error('windows_runtime_unverified');
}

/** 비밀은 argv/env에 넣지 않고 실행에 필요한 위치·언어 설정만 전달합니다. */
export function personalEnvironment(): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = {};
  const allowed = new Set([
    'PATH',
    'HOME',
    'CODEX_HOME',
    'CLAUDE_CONFIG_DIR',
    'USER',
    'LOGNAME',
    'LANG',
    'LC_ALL',
    'TMPDIR',
    'TMP',
    'TEMP',
    'XDG_CONFIG_HOME',
    'USERPROFILE',
    'APPDATA',
    'LOCALAPPDATA',
    'PROGRAMFILES',
    'PROGRAMFILES(X86)',
    'PROGRAMW6432',
    'SYSTEMROOT',
    'WINDIR',
    'COMSPEC',
    'PATHEXT',
    // AI에 붙일 PPT 쪽 그림을 그리는 앱 명령입니다. 비밀 값은 없습니다.
    'WIKI_OFFICE_PAGES_COMMAND',
    ...AI_NETWORK_ENVIRONMENT.map((name: string): string => name.toUpperCase()),
  ]);
  for (const [name, value] of Object.entries(process.env))
    if (allowed.has(name.toUpperCase()) && value !== undefined)
      environment[name] = value;
  environment.PYTHONUNBUFFERED = '1';
  environment.PYTHONUTF8 = '1';
  return environment;
}

/** 기존 경로의 공개 권한을 조용히 고치거나 symlink를 따라 비밀을 쓰지 않습니다. */
async function privatePosixRoot(path: string): Promise<string> {
  const absolute = resolve(path);
  let ancestor = absolute;
  for (;;) {
    try {
      const info = await lstat(ancestor);
      if (!info.isDirectory() || info.isSymbolicLink())
        throw new Error('unsafe_private_path');
    } catch (error: unknown) {
      if (
        !(error instanceof Error && 'code' in error && error.code === 'ENOENT')
      )
        throw error;
    }
    const parent = dirname(ancestor);
    if (parent === ancestor) break;
    ancestor = parent;
  }
  await mkdir(absolute, { recursive: true, mode: 0o700 });
  const info = await lstat(absolute);
  if (
    !info.isDirectory() ||
    info.isSymbolicLink() ||
    (info.mode & 0o077) !== 0 ||
    info.uid !== process.getuid?.()
  )
    throw new Error('private_directory_required');
  return realpath(absolute);
}

/** 인증이 필요 없는 도구도 동일한 폴더 보호와 프로세스 감독을 거칩니다. */
export function createLocalExecution(
  runtime: PersonalRuntime,
  privateRoot: string,
): Promise<LocalExecution> {
  return prepareExecution(runtime, privateRoot, null);
}

/** 로컬 실행은 인증 파일을 만들지 않고 보호된 작업 경로만 반환합니다. */
async function prepareExecution(
  runtime: PersonalRuntime,
  privateRoot: string,
  token: string | null,
): Promise<LocalExecution> {
  if (process.platform === 'win32') {
    await assertPersonalRuntime(runtime);
    const name = `exec-${randomUUID()}`;
    const directory = resolve(privateRoot, name);
    const auth = join(directory, 'auth');
    const args = ['prepare', '--root', privateRoot, '--name', name];
    if (token === null) args.push('--local');
    try {
      const result = z
        .object({
          ok: z.literal(true),
          directory: z.string(),
          token_file: token === null ? z.null() : z.string(),
          work_directory: z.string(),
          capabilities: preparationSchema,
        })
        .parse(await bridgeJson(runtime, args, token ?? undefined));
      if (
        resolve(result.directory) !== directory ||
        (result.token_file !== null &&
          resolve(result.token_file) !== join(auth, 'token')) ||
        resolve(result.work_directory) !== join(directory, 'work')
      )
        throw new Error('private_runtime_path_mismatch');
      readyRuntimes.add(JSON.stringify(runtime));
      return { directory, workDirectory: result.work_directory };
    } catch (error: unknown) {
      // 실패해도 이번 요청의 인증 경로만 정리하며 작업 자료나 기존 디렉터리를 지우지 않습니다.
      if (token !== null)
        await rm(auth, { recursive: true, force: true }).catch((): void => {});
      throw error;
    }
  }
  const root = await privatePosixRoot(privateRoot);
  const directory = await mkdtemp(join(root, 'exec-'));
  const auth = join(directory, 'auth');
  const workDirectory = join(directory, 'work');
  try {
    await mkdir(workDirectory, { mode: 0o700 });
    if (token === null) return { directory, workDirectory };
    await mkdir(auth, { mode: 0o700 });
    await writeFile(join(auth, 'token'), token, { mode: 0o600, flag: 'wx' });
  } catch (error: unknown) {
    await rm(auth, { recursive: true, force: true }).catch((): void => {});
    throw error;
  }
  return { directory, workDirectory };
}

/** 실행별 작업 자료는 보존하고 이번에 생성한 인증 디렉터리만 삭제합니다. */
export async function createPrivateExecution(
  runtime: PersonalRuntime,
  privateRoot: string,
  token: string,
): Promise<PrivateExecution> {
  const execution = await prepareExecution(runtime, privateRoot, token);
  const auth = join(execution.directory, 'auth');
  return {
    ...execution,
    tokenFile: join(auth, 'token'),
    cleanupAuth: async (): Promise<void> => {
      await rm(auth, { recursive: true, force: true });
    },
  };
}

/** main이 생성한 프로세스만 독립 그룹으로 등록합니다. 셸 명령이나 임의 PID는 받지 않습니다. */
export function spawnPersonalProcess(
  runtime: PersonalRuntime,
  args: string[],
): ChildProcess {
  if (
    process.platform === 'win32' &&
    !readyRuntimes.has(JSON.stringify(runtime))
  )
    throw new Error('windows_runtime_unverified');
  const command =
    process.platform === 'win32'
      ? [
          '-B',
          '-m',
          'core.runtime.desktop_bridge',
          'launch',
          '--parent-pid',
          String(process.pid),
          '--',
          ...args,
        ]
      : args;
  const environment = personalEnvironment();
  // 질문 작업자에만 선택한 생각 깊이를 전달하고 미설정이면 제공자 기본값을 유지합니다.
  const moduleFlag = args.indexOf('-m');
  if (moduleFlag >= 0 && args[moduleFlag + 1] === 'tools.question_cli') {
    const effort = aiEffortSchema.safeParse(process.env.WIKI_AI_EFFORT);
    if (effort.success) environment.WIKI_AI_EFFORT = effort.data;
  }
  const child = spawn(runtime.python, command, {
    cwd: runtime.projectRoot,
    env: environment,
    shell: false,
    detached: process.platform !== 'win32',
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  ownedProcesses.add(child);
  child.once('close', (): void => {
    closedProcesses.add(child);
  });
  child.stdin?.on('error', (): void => {});
  return child;
}

type PersonalOutputOptions = {
  maxBytes: number;
  timeoutMs: number;
  terminateGraceMs?: number;
  signal?: AbortSignal;
};

type ProcessObserver = {
  onEvent?: (event: unknown) => void;
  onError?: () => void;
  onClose: (code: number | null, stderr: string) => void;
  cleanup: () => Promise<void>;
  onCleanupError: () => void;
  onFinished: () => void;
};

/** JSONL은 완성된 한 줄만 해석하고 과도한 줄·잘못된 원문은 공개하지 않습니다. */
function observeJsonLines(
  child: ChildProcess,
  onEvent: (event: unknown) => void,
): void {
  const decoder = new StringDecoder('utf8');
  let buffer = '';
  let discard = false;
  child.stdout?.on('data', (chunk: Buffer): void => {
    buffer += decoder.write(chunk);
    for (;;) {
      const index = buffer.indexOf('\n');
      if (index < 0) break;
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + 1);
      if (!discard && line.length <= 1024 * 1024) {
        try {
          onEvent(JSON.parse(line));
        } catch {
          /* CLI 원문과 잘못된 이벤트는 오류 안내에 반사하지 않습니다. */
        }
      }
      discard = false;
    }
    if (buffer.length > 1024 * 1024) {
      buffer = '';
      discard = true;
    }
  });
}

/** 종료·협력 취소·인증 정리의 순서를 공유하며 업무별 상태 투영은 호출자가 맡습니다. */
export function observePersonalProcess(
  child: ChildProcess,
  observer: ProcessObserver,
): Promise<void> {
  if (observer.onEvent) observeJsonLines(child, observer.onEvent);
  else child.stdout?.resume();
  // 종료 직전 닫힌 stdin에 쓰는 취소 명령이 앱의 미처리 오류가 되지 않게 합니다.
  child.stdin?.on('error', (): void => {});
  let stderr = '';
  child.stderr?.on('data', (chunk: Buffer): void => {
    if (stderr.length < 4096)
      stderr += chunk.toString('utf8').slice(0, 4096 - stderr.length);
  });
  return new Promise<void>((done: () => void): void => {
    child.once('error', (): void => observer.onError?.());
    child.once('close', (code: number | null): void => {
      observer.onClose(code, stderr);
      void Promise.resolve()
        .then(observer.cleanup)
        .catch(observer.onCleanupError)
        .finally((): void => {
          observer.onFinished();
          done();
        });
    });
  });
}
type PersonalOutput = {
  output: string;
  exitCode: number | null;
  timedOut: boolean;
  tooLarge: boolean;
};

/** 한 번 응답하는 개인 도구의 UTF-8 출력·시간·취소 한도를 같은 프로세스 경계에서 관리합니다. */
export async function runPersonalCommand(
  runtime: PersonalRuntime,
  args: string[],
  options: PersonalOutputOptions,
): Promise<PersonalOutput> {
  if (options.signal?.aborted) throw new Error('personal_command_aborted');
  const terminateGraceMs = options.terminateGraceMs ?? 1_000;
  if (
    !Number.isInteger(terminateGraceMs) ||
    terminateGraceMs < 1_000 ||
    terminateGraceMs > 10_000
  )
    throw new Error('invalid_termination_grace');
  const child = spawnPersonalProcess(runtime, args);
  const decoder = new StringDecoder('utf8');
  let output = '';
  let bytes = 0;
  let timedOut = false;
  const closed = new Promise<void>((done: () => void): void => {
    child.once('close', done);
    child.once('error', done);
  });
  const stop = (): void => {
    // 멈춘 결과는 아래에서 기다리는 종료 이벤트로만 판단합니다.
    void stopPersonalProcess(child, closed, terminateGraceMs).catch(
      (): void => {},
    );
  };
  child.stdout?.on('data', (chunk: Buffer): void => {
    bytes += chunk.length;
    if (bytes <= options.maxBytes) output += decoder.write(chunk);
    else stop();
  });
  child.stderr?.resume();
  options.signal?.addEventListener('abort', stop);
  const timer = setTimeout((): void => {
    timedOut = true;
    stop();
  }, options.timeoutMs);
  try {
    if (options.signal?.aborted) stop();
    await closed;
    if (options.signal?.aborted) throw new Error('personal_command_aborted');
    return {
      output: output + decoder.end(),
      exitCode: child.exitCode,
      timedOut,
      tooLarge: bytes > options.maxBytes,
    };
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', stop);
  }
}

/** 종료된 PID를 재사용하지 않으며 이 helper가 시작한 그룹에만 신호를 보냅니다. */
function signalOwned(child: ChildProcess, signal: NodeJS.Signals): void {
  if (
    !ownedProcesses.has(child) ||
    closedProcesses.has(child) ||
    (process.platform === 'win32' &&
      (child.exitCode !== null || child.signalCode !== null))
  )
    return;
  try {
    if (process.platform !== 'win32' && child.pid)
      process.kill(-child.pid, signal);
    else child.kill(signal);
  } catch {
    /* 이미 종료한 프로세스에는 다시 신호를 보내지 않습니다. */
  }
}

/** 협력 취소 후 제한 시간 안에 자기 프로세스 트리를 회수하며 중복 취소는 하나로 합칩니다. */
export function stopPersonalProcess(
  child: ChildProcess,
  closed: Promise<void>,
  graceMs: number = 10_000,
): Promise<void> {
  const existing = stoppingProcesses.get(child);
  if (existing) return existing;
  if (!ownedProcesses.has(child))
    return Promise.reject(new Error('unowned_process'));
  const stopping = (async (): Promise<void> => {
    if (child.stdin?.writable) {
      child.stdin.write(
        '{"type":"cancel"}\n',
        (error: Error | null | undefined): void => {
          if (error) signalOwned(child, 'SIGTERM');
        },
      );
    } else signalOwned(child, 'SIGTERM');
    // stdin은 감독 프로세스의 부모 수명 통로이므로 취소 직후 닫지 않습니다.
    const timer = setTimeout(
      (): void => signalOwned(child, 'SIGKILL'),
      graceMs,
    );
    timer.unref();
    try {
      await closed;
    } finally {
      clearTimeout(timer);
    }
  })();
  stoppingProcesses.set(child, stopping);
  return stopping;
}
