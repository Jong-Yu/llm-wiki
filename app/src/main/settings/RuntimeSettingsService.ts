import { randomUUID, createHash } from 'node:crypto';
import {
  lstat,
  readFile,
  mkdir,
  mkdtemp,
  open,
  realpath,
  rename,
  rm,
  unlink,
  writeFile,
  access,
  readdir,
} from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, normalize } from 'node:path';
import { z } from 'zod';
import { discoverAiExecutable } from '../backend/personalAi';
import { RuntimePathPicker } from './runtimePaths';
import type { ChoosePath, Entry as PathEntry } from './runtimePaths';
import type { BundledRuntimePaths } from './bundledRuntime';
import {
  diagnoseOcr,
  diagnoseRuntime,
  runClaudeDiagnostic,
  runRuntimeJson,
  withMacToolPaths,
} from './runtimeDiagnostics';
import { checkCliLogin, openCliLoginTerminal } from './cliLogin';
import {
  DEFAULT_AI_MODEL,
  aiCliEventSchema,
  aiModelSchema,
  aiProviderSchema,
  isAiRuntimePreparationFailure,
  storedRuntimeSettingsSchema,
  runtimePathKindSchema,
  aiEffortSchema,
  DEFAULT_AI_EFFORT,
} from '@contracts/runtime.contract';
import type {
  RuntimeSettings,
  RuntimeSnapshot,
  ChangedRuntimePath,
  RuntimePathCandidate,
  RuntimeCheck,
  CliConnection,
  DiagnosticReport,
  RuntimePathKind,
  AiProvider,
} from '@contracts/runtime.contract';

// 모델 필드가 없는 옛 파일은 읽을 때 default로 보충하며 저장 전까지 파일을 바꾸지 않습니다.
const fileSchema = z.union([
  z
    .object({
      version: z.literal(2),
      settings: storedRuntimeSettingsSchema,
    })
    .strict(),
  z
    .object({
      version: z.literal(1),
      settings: storedRuntimeSettingsSchema.omit({
        provider: true,
        claude: true,
      }),
    })
    .strict()
    .transform(
      (value: {
        version: 1;
        settings: Omit<RuntimeSettings, 'provider' | 'claude'>;
      }): { version: 2; settings: RuntimeSettings } => ({
        version: 2,
        settings: { ...value.settings, provider: 'codex', claude: 'claude' },
      }),
    ),
]);
type FindCli = (provider: AiProvider) => Promise<string | null>;
/** 저장한 보고서를 운영체제 기본 앱으로 엽니다. 실패하면 오류 문구, 성공하면 빈 문자열을 돌려줍니다. */
type OpenReport = (path: string) => Promise<string>;
/** 운영체제에 맞춰 경로를 비교합니다. Windows는 대소문자를 구분하지 않습니다. */
function samePath(
  first: string,
  second: string,
  platform: NodeJS.Platform,
): boolean {
  const value = (path: string): string =>
    platform === 'win32' ? normalize(path).toLowerCase() : normalize(path);
  return value(first) === value(second);
}
/**
 * 저장된 실행기가 다른 앱 사본(예: 이전 포터블 폴더)에 들어 있던 실행기이면 지금 앱에 든 실행기로 바꾼 설정을 돌려줍니다(D-144).
 * 사용자가 직접 고른 외부 실행기(개발 폴더의 .venv 등)와 이미 같은 실행기를 쓰는 설정에는 null을 돌려줍니다.
 */
export function withCurrentBundledRuntime(
  settings: RuntimeSettings,
  bundled: BundledRuntimePaths | null,
  platform: NodeJS.Platform = process.platform,
): RuntimeSettings | null {
  if (!bundled || !settings.root) return null;
  const root = settings.root;
  const bundleRoot =
    basename(root) === 'personal-runtime' &&
    basename(dirname(root)) === 'resources';
  if (
    !bundleRoot ||
    samePath(root, bundled.root, platform) ||
    !samePath(settings.python, join(root, 'python/python.exe'), platform)
  )
    return null;
  return {
    ...settings,
    root: bundled.root,
    python: bundled.python,
  };
}
/** 같은 제공자의 자동 로그인 확인 사이 최소 간격입니다. */
const AUTO_CHECK_INTERVAL_MS = 30_000;
const LOGIN_POLL_INTERVAL_MS = 5_000;
const aiVerificationSchema = z
  .object({
    version: z.literal(1),
    key: z.string().regex(/^[a-f0-9]{64}$/u),
    verifiedAt: z.iso.datetime(),
  })
  .strict();
type AiVerification = z.infer<typeof aiVerificationSchema>;
/** 실제 호출에 사용한 제공자·모델·실행 경로가 같을 때만 이전 성공 기록을 재사용합니다. */
function verificationKey(settings: RuntimeSettings): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        settings.provider,
        settings.models[settings.provider],
        settings[settings.provider],
        settings.root,
        settings.python,
      ]),
    )
    .digest('hex');
}
/** 설정 파일의 전체 기준을 고정해 다른 인스턴스의 변경을 덮어쓰지 않습니다. */
function digest(bytes: Buffer | null): string | null {
  return bytes ? createHash('sha256').update(bytes).digest('hex') : null;
}
/** 잠금 정리 오류가 파일 교체 결과나 원래 저장 오류를 덮지 않게 합니다. */
async function releaseLock(lock: FileHandle, path: string): Promise<void> {
  try {
    await lock.close();
  } catch {
    console.warn('실행 설정 잠금 파일을 닫지 못했습니다.');
  }
  try {
    await unlink(path);
  } catch {
    console.warn(
      '실행 설정 잠금 파일을 삭제하지 못했습니다. 다음 저장이 차단될 수 있습니다.',
    );
  }
}
const STALE_VERIFICATION_WARNING =
  ' 이전 성공 기록을 지우지 못해 재시작하면 지난 확인 시각이 표시될 수 있습니다.';
const aiTestResultSchema = z.object({
  ok: z.boolean(),
  error: z
    .object({ code: z.string(), event: z.unknown().optional() })
    .optional(),
});

function providerName(provider: AiProvider): string {
  return provider === 'claude' ? 'Claude Code' : 'Codex';
}

/** 고정 질문 한 줄로 선택한 AI를 한 번 호출합니다. directory는 이번 호출 전용 빈 폴더입니다. */
async function callAiOnce(
  settings: RuntimeSettings,
  directory: string,
): Promise<z.infer<typeof aiTestResultSchema>> {
  const { provider } = settings;
  const model = settings.models[provider];
  const work = join(directory, 'work');
  const questionFile = join(directory, 'question.txt');
  await mkdir(work, { mode: 0o700 });
  await writeFile(questionFile, '연결 확인', { encoding: 'utf8', mode: 0o600 });
  return aiTestResultSchema.parse(
    await runRuntimeJson(
      settings.python,
      [
        '-B',
        '-m',
        'tools.search_terms_cli',
        '--work-dir',
        work,
        '--question-file',
        questionFile,
        '--ai-provider',
        provider,
        '--ai-cli',
        settings[provider],
        ...(model === DEFAULT_AI_MODEL ? [] : ['--ai-model', model]),
        '--ai-timeout',
        '45',
      ],
      settings,
    ),
  );
}

/** 호출 실패 코드에 맞춰 사용자가 할 일을 안내합니다. */
function testFailureMessage(code: string, provider: AiProvider): string {
  const name = providerName(provider);
  if (code === 'ai_cli_event_rejected')
    return `${name}가 앱이 허용하지 않는 동작(훅·하위 작업 등)을 보내 호출을 멈췄습니다. 문제 상세의 메시지 종류를 확인해 주세요.`;
  if (code === 'ai_cli_unavailable')
    return `${name} 실행 파일을 실행하지 못했습니다. 설치 위치를 ‘프로그램 위치 변경’에서 다시 선택해 주세요.`;
  if (isAiRuntimePreparationFailure(code))
    return `${name} 설치나 로그인 문제가 아니라 앱이 호출을 준비하는 단계(프로세스·작업 폴더 보호)에서 실패했습니다. 문제 상세의 오류 코드를 확인해 주세요.`;
  if (code === 'ai_rate_limited')
    return `${name}의 사용 한도에 도달했습니다. 한도가 풀린 뒤 다시 시험해 주세요.`;
  return `${name} 로그인은 확인됐지만 실제 호출에 실패했습니다. 터미널에서 ${provider}가 응답하는지 확인해 주세요.`;
}

/** 새 파일에 끝까지 쓴 뒤 이름을 바꿔, 도중에 멈춰도 기존 파일이 남습니다. */
async function replaceFile(
  temporary: string,
  destination: string,
  bytes: Buffer,
): Promise<void> {
  const file = await open(temporary, 'wx', 0o600);
  try {
    await file.writeFile(bytes);
    await file.sync();
  } finally {
    await file.close();
  }
  await rename(temporary, destination);
}

/** 비밀이 아닌 실행 설정만 저장합니다. 경로는 앱을 다시 열 때, 모델·생각 깊이·연결한 제공자는 저장 직후부터 적용됩니다. */
export class RuntimeSettingsService {
  readonly #directory: string;
  readonly #choose: ChoosePath;
  readonly #paths = new RuntimePathPicker();
  readonly #checkedPaths = new Map<RuntimePathKind, PathEntry>();
  readonly #initialVersions = new Map<RuntimePathKind, string>();
  readonly #findCli: FindCli;
  #settings: RuntimeSettings;
  #initial: RuntimeSettings;
  #revision: string | null = null;
  #savedSettings: RuntimeSettings | null = null;
  #issue: string | null = null;
  #checks: RuntimeCheck[] = [];
  #connection: CliConnection | null = null;
  #verifiedSettingsKey: string | null = null;
  #verification: AiVerification | null = null;
  #verificationRevision: string | null = null;
  #verificationWritable = true;
  #diagnostic: DiagnosticReport | null = null;
  readonly #bundled: BundledRuntimePaths | null;
  readonly #openReport: OpenReport;
  #busy = false;
  #writes: Promise<unknown> = Promise.resolve();
  #autoCheck: { provider: AiProvider; at: number } | null = null;
  constructor(
    directory: string,
    defaultRoot: string,
    choose: ChoosePath,
    bundled: BundledRuntimePaths | null = null,
    findCli: FindCli = discoverAiExecutable,
    openReport: OpenReport = async (): Promise<string> => '',
  ) {
    this.#directory = directory;
    this.#choose = choose;
    this.#findCli = findCli;
    this.#bundled = bundled;
    this.#openReport = openReport;
    const explicitRoot =
      process.env.WIKI_CLIENT_ROOT || process.env.WIKI_ANALYSIS_PROJECT_ROOT;
    const root = explicitRoot || bundled?.root || defaultRoot;
    // 외부 프로젝트를 명시했으면 그 프로젝트의 Python을 기본값으로 사용합니다.
    const defaultPython =
      !explicitRoot && bundled
        ? bundled.python
        : root
          ? join(
              root,
              process.platform === 'win32'
                ? '.venv/Scripts/python.exe'
                : '.venv/bin/python',
            )
          : '';
    const provider = aiProviderSchema.safeParse(
      process.env.WIKI_AI_PROVIDER || 'codex',
    );
    if (!provider.success)
      this.#issue =
        'AI 제공자 설정을 확인해 주세요. Codex 또는 Claude Code를 선택할 수 있습니다.';
    this.#settings = {
      root,
      provider: provider.success ? provider.data : 'codex',
      python:
        process.env.WIKI_PYTHON ||
        process.env.WIKI_CLIENT_PYTHON ||
        process.env.WIKI_ANALYSIS_PYTHON ||
        defaultPython,
      codex: process.env.WIKI_ANALYSIS_CODEX_CLI || 'codex',
      claude: process.env.WIKI_CLAUDE_CLI || 'claude',
      tesseract: '',
      tessdata: '',
      models: { codex: DEFAULT_AI_MODEL, claude: DEFAULT_AI_MODEL },
      effort: DEFAULT_AI_EFFORT,
    };
    this.#initial = { ...this.#settings };
  }
  /** 기존 파일의 형식·링크·크기를 검사한 뒤 읽습니다. */
  async #bytes(name: string = 'runtime.json'): Promise<Buffer | null> {
    const path = join(this.#directory, name);
    try {
      const stat = await lstat(path);
      if (
        !stat.isFile() ||
        stat.isSymbolicLink() ||
        stat.nlink !== 1 ||
        stat.size > 32_768
      )
        throw new Error('invalid_settings');
      return await readFile(path);
    } catch (error: unknown) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
        return null;
      throw error;
    }
  }
  /** 앱 시작 전에 설정을 읽고 손상된 파일은 보존합니다. */
  async initialize(): Promise<void> {
    try {
      const bytes = await this.#bytes();
      this.#revision = digest(bytes);
      if (bytes) {
        this.#settings = fileSchema.parse(
          JSON.parse(bytes.toString('utf8')),
        ).settings;
        this.#issue = null;
        // 이전 앱 사본의 실행기 경로가 남아 있으면 이 앱의 실행기로 바꿔 저장합니다(D-144).
        // 진단 도구도 저장 파일을 읽으므로 저장에 성공한 때만 바꿉니다.
        const current = withCurrentBundledRuntime(
          this.#settings,
          this.#bundled,
        );
        if (current)
          try {
            await this.#writeSettings(current);
            this.#settings = current;
          } catch {
            // 저장하지 못하면 기존 설정을 그대로 씁니다. 사용자는 설정 화면에서 직접 고를 수 있습니다.
          }
      } else if (this.#issue) return;
      await this.#resolveDefaultCli('codex');
      await this.#resolveDefaultCli('claude');
      this.#initial = { ...this.#settings };
      if (bytes) this.#savedSettings = { ...this.#settings };
      this.applyEnvironment();
      // 구버전 앱·진단기가 읽는 runtime.json은 유지하고 비밀 없는 성공 기록만 따로 읽습니다.
      try {
        const verification = await this.#bytes('ai-verification.json');
        this.#verificationRevision = digest(verification);
        this.#verification = verification
          ? aiVerificationSchema.parse(
              JSON.parse(verification.toString('utf8')),
            )
          : null;
      } catch {
        // 보조 기록의 손상이 실행 설정 복원을 막거나 기존 파일 덮어쓰기로 이어지지 않게 합니다.
        this.#verificationWritable = false;
      }
    } catch {
      this.#issue = '저장 설정을 읽을 수 없습니다. 기존 파일을 보존했습니다.';
    }
  }
  /** 분석·질문·변환이 같은 설정을 사용하도록 시작할 때 환경변수를 한 번에 구성합니다. */
  applyEnvironment(): void {
    const value = this.#settings;
    process.env.WIKI_AI_PROVIDER = value.provider;
    process.env.WIKI_CLAUDE_CLI = value.claude;
    // 사용 중인 제공자의 모델만 실행기에 전달하며 제공자나 모델을 바꾸면 다시 지정합니다('default'면 인자를 넘기지 않음).
    process.env.WIKI_AI_MODEL = value.models[value.provider];
    if (value.effort) process.env.WIKI_AI_EFFORT = value.effort;
    else delete process.env.WIKI_AI_EFFORT;
    if (value.root) {
      process.env.WIKI_CLIENT_ROOT = value.root;
      process.env.WIKI_ANALYSIS_PROJECT_ROOT = value.root;
    }
    if (value.python)
      for (const key of [
        'WIKI_PYTHON',
        'WIKI_CLIENT_PYTHON',
        'WIKI_ANALYSIS_PYTHON',
      ])
        process.env[key] = value.python;
    if (value.codex)
      for (const key of [
        'WIKI_ANALYSIS_CODEX_CLI',
        'WIKI_QUESTION_CODEX_CLI',
        'WIKI_PROPOSAL_CODEX_CLI',
      ]) {
        // 저장한 공통 선택이 없으면 실행기별로 명시한 기존 설정을 보존합니다.
        if (this.#savedSettings !== null || !process.env[key])
          process.env[key] = value.codex;
      }
    process.env.PATH = withMacToolPaths(process.env.PATH);
  }
  /** 설정 복사본만 공개합니다. */
  snapshot(): RuntimeSnapshot {
    return {
      settings: { ...this.#settings, models: { ...this.#settings.models } },
      activeProvider: this.#initial.provider,
      activeModel: this.#initial.models[this.#initial.provider],
      restartRequired:
        this.#savedSettings !== null &&
        JSON.stringify(this.#initial) !== JSON.stringify(this.#savedSettings),
      saved:
        this.#savedSettings !== null &&
        JSON.stringify(this.#settings) === JSON.stringify(this.#savedSettings),
      issue: this.#issue,
      checks: [...this.#checks],
      changedPaths: this.#pendingPaths(),
      ...(this.#connection
        ? {
            cliConnection: {
              ...this.#connection,
              verifiedAt:
                this.#verifiedSettingsKey === verificationKey(this.#settings)
                  ? this.#connection.verifiedAt
                  : null,
            },
          }
        : {}),
      ...(this.#diagnostic
        ? { diagnosticReport: { ...this.#diagnostic } }
        : {}),
      platform: process.platform,
    };
  }
  /** 재시작 전까지 실제 실행 중인 위치와 다르게 저장된 항목을 따로 알립니다. */
  #pendingPaths(): ChangedRuntimePath[] {
    const result: ChangedRuntimePath[] = [];
    if (!this.#savedSettings) return result;
    for (const kind of runtimePathKindSchema.options) {
      const previous = this.#initial[kind];
      const saved = this.#savedSettings[kind];
      if (previous === saved) continue;
      const item = this.#checkedPaths.get(kind)?.candidate;
      const checked = item?.path === saved;
      result.push({
        kind,
        previous,
        saved,
        checked,
        previousVersion: this.#initialVersions.get(kind),
        version: checked ? item.version : undefined,
      });
    }
    return result;
  }

  /** 위치 목록과 선택 창은 경로 초안·저장 파일·진단을 바꾸지 않습니다. */
  async pathOptions(
    kind: RuntimePathKind,
    browse: boolean = false,
    hint?: string,
  ): Promise<RuntimeSnapshot> {
    if (this.#busy) throw new Error('busy');
    this.#busy = true;
    try {
      const pathOptions = browse
        ? await this.#paths.browse(kind, this.#choose, hint)
        : await this.#paths.list(kind, this.#settings, this.#bundled);
      const current = pathOptions.candidates.find(
        (item: RuntimePathCandidate): boolean =>
          item.path === this.#initial[kind],
      );
      if (current?.version) this.#initialVersions.set(kind, current.version);
      return { ...this.snapshot(), pathOptions };
    } finally {
      this.#busy = false;
    }
  }

  /** 파일 검사부터 메모리 반영까지 순서대로 처리하고 실패는 해당 요청에만 반환합니다. */
  #serialize<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.#writes.then(operation);
    this.#writes = result.catch((): void => {});
    return result;
  }

  /** 첫 설치의 필수 경로 쌍 외에는 한 줄만 원자 저장하고 다른 초안은 보존합니다. */
  async savePath(
    kind: RuntimePathKind,
    candidateId: string | null,
  ): Promise<RuntimeSnapshot> {
    if (this.#busy || this.#issue) throw new Error('settings_unavailable');
    this.#busy = true;
    try {
      // #busy로 새 저장을 막은 뒤 이미 접수한 변경까지 반영한 판본을 사용합니다.
      await this.#writes;
      const base = this.#savedSettings ?? this.#initial;
      const checked = candidateId
        ? await this.#paths.resolve(kind, candidateId)
        : null;
      if (!checked && base[kind] === this.#initial[kind])
        throw new Error('unchanged_path');
      const path = checked?.candidate.path ?? this.#initial[kind];
      const saved = { ...base, [kind]: path };
      let draft = false;
      if (
        checked &&
        !base.root &&
        !base.python &&
        (kind === 'root' || kind === 'python')
      ) {
        // 첫 선택은 메모리에만 두고 두 번째 선택 때 이전 후보도 다시 점검합니다.
        const other = kind === 'root' ? 'python' : 'root';
        const previous = this.#checkedPaths.get(other);
        if (previous && previous.candidate.path === this.#settings[other]) {
          await this.#paths.recheck(other, previous);
          saved[other] = previous.candidate.path;
        } else draft = true;
      }
      if (!draft) {
        await this.#writeSettings(saved);
        this.#savedSettings = saved;
      }
      this.#paths.close();
      this.#settings = { ...this.#settings, [kind]: path };
      this.#checks = [];
      if (checked) this.#checkedPaths.set(kind, checked);
      else this.#checkedPaths.delete(kind);
      if (
        kind === this.#settings.provider ||
        kind === 'root' ||
        kind === 'python'
      ) {
        this.#connection = null;
        this.#autoCheck = null;
        this.#verifiedSettingsKey = null;
      }
      return this.snapshot();
    } finally {
      this.#busy = false;
    }
  }

  /** 네이티브 선택 창에서 고른 경로만 사용합니다. */
  async choose(kind: RuntimePathKind): Promise<RuntimeSnapshot> {
    if (this.#busy) throw new Error('busy');
    const path = await this.#choose(kind);
    if (path) {
      this.#settings = { ...this.#settings, [kind]: path };
      this.#checks = [];
    }
    return this.snapshot();
  }
  /** 제공자 초안만 바꾸며 현재 실행 중인 프로세스 환경에는 적용하지 않습니다. */
  selectProvider(provider: AiProvider): RuntimeSnapshot {
    if (this.#busy) throw new Error('busy');
    this.#settings = {
      ...this.#settings,
      provider: aiProviderSchema.parse(provider),
    };
    this.#checks = [];
    this.#connection = null;
    return this.snapshot();
  }
  /**
   * 모델은 고르는 즉시 저장하고 다음 AI 실행부터 적용합니다. 제공자·경로의 저장 전 초안은 건드리지 않고
   * 저장된 설정(없으면 시작 설정)에 모델만 바꿔 씁니다.
   */
  async selectModel(
    provider: AiProvider,
    model: string,
  ): Promise<RuntimeSnapshot> {
    if (this.#busy || this.#issue) throw new Error('settings_unavailable');
    const name = aiProviderSchema.parse(provider);
    const value = aiModelSchema.parse(model);
    return this.#serialize(async (): Promise<RuntimeSnapshot> => {
      const base = this.#savedSettings ?? this.#initial;
      const saved = { ...base, models: { ...base.models, [name]: value } };
      await this.#writeSettings(saved);
      this.#savedSettings = saved;
      this.#settings = {
        ...this.#settings,
        models: { ...this.#settings.models, [name]: value },
      };
      // 이번 실행에 적용 중인 제공자의 모델이면 재시작 없이 새 실행부터 바로 씁니다.
      this.#initial = {
        ...this.#initial,
        models: { ...this.#initial.models, [name]: value },
      };
      if (this.#initial.provider === name) process.env.WIKI_AI_MODEL = value;
      return this.snapshot();
    });
  }
  /** 생각 깊이는 고르는 즉시 저장하고 다음 질문부터 씁니다(시안 CH-09, D-186). */
  async selectEffort(effort: string): Promise<RuntimeSnapshot> {
    if (this.#busy || this.#issue) throw new Error('settings_unavailable');
    const value = aiEffortSchema.parse(effort);
    return this.#serialize(async (): Promise<RuntimeSnapshot> => {
      const base = this.#savedSettings ?? this.#initial;
      const saved = { ...base, effort: value };
      await this.#writeSettings(saved);
      this.#savedSettings = saved;
      this.#settings = { ...this.#settings, effort: value };
      this.#initial = { ...this.#initial, effort: value };
      process.env.WIKI_AI_EFFORT = value;
      return this.snapshot();
    });
  }
  /**
   * 연결에 성공한 제공자를 바로 사용 제공자로 저장하고 다음 AI 실행부터 적용합니다.
   * 경로 초안은 건드리지 않고 시작 때 적용한 설정에 제공자만 바꿔 쓰며, 저장에 실패하면 초안으로 남겨 재시작 안내를 따릅니다.
   * 진행 중인 실행은 시작할 때의 환경을 유지하므로 영향을 받지 않습니다.
   */
  async #activateProvider(provider: AiProvider): Promise<void> {
    if (this.#issue || provider === this.#initial.provider) return;
    try {
      await this.#writes;
      const saved = {
        ...(this.#savedSettings ?? this.#initial),
        provider,
      };
      await this.#writeSettings(saved);
      this.#savedSettings = saved;
      this.#initial = { ...this.#initial, provider };
      process.env.WIKI_AI_PROVIDER = provider;
      process.env.WIKI_AI_MODEL = this.#initial.models[provider];
    } catch {
      // 저장하지 못하면 선택은 초안으로 남고, 설정 화면의 저장·재시작 안내가 그대로 적용됩니다.
    }
  }
  /** 연결 진행 상태를 제한된 문구로 기록합니다. */
  #setConnection(
    status: CliConnection['status'],
    message: string,
    code: string | null = null,
    verifiedAt: string | null = null,
    event: string | null = null,
  ): void {
    if (status === 'waiting_login')
      this.#autoCheck = { provider: this.#settings.provider, at: Date.now() };
    this.#verifiedSettingsKey = verifiedAt
      ? verificationKey(this.#settings)
      : null;
    this.#connection = {
      provider: this.#settings.provider,
      status,
      message,
      code,
      verifiedAt,
      ...(event ? { event } : {}),
    };
  }
  /** 현재 CLI 로그인 확인 뒤에만 같은 실행 설정의 지난 호출 성공 시각을 표시합니다. */
  #setLoggedIn(provider: AiProvider): void {
    const verifiedAt =
      this.#verification?.key === verificationKey(this.#settings)
        ? this.#verification.verifiedAt
        : null;
    this.#setConnection(
      'connected',
      `${provider === 'claude' ? 'Claude Code' : 'Codex'} 로그인이 확인되었습니다.`,
      null,
      verifiedAt,
    );
  }
  /** 실행 파일을 찾고 로그인되어 있지 않으면 사용자 터미널에서 로그인을 시작합니다. */
  async connectCli(): Promise<RuntimeSnapshot> {
    if (this.#busy) throw new Error('busy');
    this.#busy = true;
    try {
      const provider = this.#settings.provider;
      const name = provider === 'claude' ? 'Claude Code' : 'Codex';
      await this.#resolveDefaultCli(provider);
      const login = await checkCliLogin(provider, this.#settings[provider]);
      if (login.status === 'logged_in') {
        this.#setLoggedIn(provider);
        await this.#activateProvider(provider);
      } else if (login.status === 'logged_out') {
        try {
          await openCliLoginTerminal(provider, this.#settings[provider]);
          this.#setConnection(
            'waiting_login',
            `${name} 로그인 터미널을 열었습니다. 로그인을 마치면 앱이 자동으로 확인합니다.`,
          );
        } catch (error: unknown) {
          this.#setConnection(
            'error',
            '로그인 터미널을 열지 못했습니다. 터미널에서 직접 로그인한 뒤 다시 확인해 주세요.',
            error instanceof Error
              ? error.message
              : 'cli_login_terminal_unavailable',
          );
        }
      } else {
        this.#setConnection(
          'error',
          `${name} 실행 파일을 확인하지 못했습니다. ${name}를 설치했는지 확인하거나 ‘프로그램 위치 변경’에서 실행 파일을 선택해 주세요.`,
          login.code ?? null,
        );
      }
      return this.snapshot();
    } finally {
      this.#busy = false;
    }
  }
  /** 로그인 상태만 다시 읽으며 터미널을 새로 열지 않습니다. */
  async checkCliLogin(): Promise<RuntimeSnapshot> {
    if (this.#busy) throw new Error('busy');
    this.#busy = true;
    try {
      const provider = this.#settings.provider;
      const name = provider === 'claude' ? 'Claude Code' : 'Codex';
      const login = await checkCliLogin(provider, this.#settings[provider]);
      if (login.status === 'logged_in') {
        this.#setLoggedIn(provider);
        await this.#activateProvider(provider);
      } else if (login.status === 'logged_out')
        this.#setConnection(
          'waiting_login',
          `${name} 로그인을 기다리고 있습니다. 터미널에서 로그인을 마쳐 주세요.`,
        );
      else
        this.#setConnection(
          'error',
          `${name} 로그인 상태를 확인하지 못했습니다.`,
          login.code ?? null,
        );
      return this.snapshot();
    } finally {
      this.#busy = false;
    }
  }
  /**
   * 연결 전과 터미널 로그인 대기 중에만 간격을 두고 로그인 상태를 확인합니다.
   * 대기 중에는 터미널을 연 실행기를 그대로 쓰고 로그인 성공 전까지 대기를 유지합니다.
   */
  async refreshConnection(): Promise<RuntimeSnapshot> {
    const provider = this.#settings.provider;
    const connection = this.#connection;
    if (
      this.#busy ||
      (connection &&
        (connection.provider !== provider ||
          connection.status !== 'waiting_login'))
    )
      return this.snapshot();
    const interval = connection
      ? LOGIN_POLL_INTERVAL_MS
      : AUTO_CHECK_INTERVAL_MS;
    const recent =
      this.#autoCheck?.provider === provider &&
      Date.now() - this.#autoCheck.at < interval;
    if (recent) return this.snapshot();
    this.#busy = true;
    this.#autoCheck = { provider, at: Date.now() };
    try {
      if (!connection) await this.#resolveDefaultCli(provider);
      const login = await checkCliLogin(provider, this.#settings[provider]);
      // 확인하는 동안 제공자나 연결 기록이 바뀌었으면 결과를 버립니다.
      if (
        login.status === 'logged_in' &&
        this.#settings.provider === provider &&
        this.#connection === connection
      ) {
        this.#setLoggedIn(provider);
        await this.#activateProvider(provider);
      }
    } finally {
      this.#busy = false;
    }
    return this.snapshot();
  }
  /**
   * 로그인 확인과 별개로 선택한 AI를 짧게 한 번 호출해 실제로 응답하는지 봅니다.
   * 위키·서버·인증정보를 쓰지 않고 고정 질문 한 줄만 보내며, 결과는 연결 상태 문구에만 반영합니다.
   */
  async testAi(): Promise<RuntimeSnapshot> {
    if (this.#busy) throw new Error('busy');
    this.#busy = true;
    const provider = this.#settings.provider;
    const name = providerName(provider);
    let directory: string | null = null;
    try {
      // 호출에 쓸 모델과 확인 기록의 기준을 앞선 저장이 끝난 뒤 고정합니다.
      await this.#writes;
      await this.#resolveDefaultCli(provider);
      const settings = { ...this.#settings };
      // AI 어댑터는 심볼릭 링크를 지나는 폴더를 거부하므로 macOS의 /var → /private/var를 풀어 둡니다.
      directory = await mkdtemp(
        join(await realpath(tmpdir()), 'wiki-ai-test-'),
      );
      const raw = await callAiOnce(settings, directory);
      if (raw.ok) {
        await this.#activateProvider(provider);
        const verifiedAt = new Date().toISOString();
        const verification: AiVerification = {
          version: 1,
          key: verificationKey(settings),
          verifiedAt,
        };
        const saved =
          verification.key ===
            verificationKey(this.#savedSettings ?? this.#initial) &&
          (await this.#writeVerification(verification));
        this.#setConnection(
          'connected',
          saved
            ? `${name}를 실제로 호출해 응답을 확인했습니다.`
            : `${name}의 응답은 확인했지만 기록을 저장하지 못했습니다. 변경한 실행 설정을 저장한 뒤 다시 확인해 주세요.`,
          saved ? null : 'ai_verification_not_saved',
          verifiedAt,
        );
      } else {
        const cleared = await this.#clearVerification();
        const code = raw.error?.code ?? 'ai_test_failed';
        // 형식이 맞는 이름표만 보여 주고 다른 값은 버립니다.
        const event = aiCliEventSchema.safeParse(raw.error?.event);
        this.#setConnection(
          'error',
          testFailureMessage(code, provider) +
            (cleared ? '' : STALE_VERIFICATION_WARNING),
          code,
          null,
          event.success ? event.data : null,
        );
      }
    } catch {
      const cleared = await this.#clearVerification();
      this.#setConnection(
        'error',
        `${name}를 호출해 보지 못했습니다. Python·프로젝트 폴더 설정과 ${name} 설치를 확인해 주세요.` +
          (cleared ? '' : STALE_VERIFICATION_WARNING),
        'ai_test_unavailable',
      );
    } finally {
      if (directory)
        await rm(directory, { recursive: true, force: true }).catch(
          (): void => {},
        );
      this.#busy = false;
    }
    return this.snapshot();
  }
  /**
   * Windows Claude 호출을 한 번 관측하는 진단 도구(tools/claude_call_diagnostic.py)로 보고서를 저장하고 엽니다(D-143).
   * 보고서에는 경로·계정·응답 본문이 없습니다. 앱에 든 실행기가 있으면 그 진단 도구를 쓰고,
   * 진단 도구는 저장된 설정 파일의 실행 경로로 같은 호출을 재현합니다. 기존 보고서는 덮어쓰지 않습니다.
   */
  async diagnoseClaude(): Promise<RuntimeSnapshot> {
    if (this.#busy) throw new Error('busy');
    this.#busy = true;
    try {
      const root = this.#bundled?.root || this.#settings.root;
      const python = this.#bundled?.python || this.#settings.python;
      const directory = join(dirname(this.#directory), 'diagnostics');
      await mkdir(directory, { recursive: true, mode: 0o700 });
      const before = new Set(await readdir(directory));
      const code = await runClaudeDiagnostic(
        root,
        python,
        join(directory, 'claude-connection-report.txt'),
      );
      const created = (await readdir(directory)).filter(
        (name: string): boolean =>
          !before.has(name) &&
          /^claude-connection-report(-\d+)?\.txt$/u.test(name),
      );
      const report =
        created.length === 1 ? join(directory, created[0] ?? '') : null;
      if (report && (code === 0 || code === 1)) {
        const openError = await this.#openReport(report).catch(
          (): string => 'open_failed',
        );
        this.#diagnostic = {
          status: 'saved',
          message: `진단 보고서를 저장했습니다(${code === 0 ? '호출 성공' : '호출 실패 원인 기록'}). ${openError ? '보고서를 열지 못했으니 아래 위치에서 직접 열어 주세요.' : '열린 보고서를 그대로 전달해 주세요.'}`,
          path: report,
        };
      } else
        this.#diagnostic = {
          status: 'failed',
          message:
            '진단 보고서를 만들지 못했습니다. 문서 처리 프로그램 폴더와 Python 설정을 확인해 주세요.',
          path: null,
        };
    } catch {
      this.#diagnostic = {
        status: 'failed',
        message:
          '진단 도구를 실행하지 못했습니다. 문서 처리 프로그램 폴더와 Python 설정을 확인해 주세요.',
        path: null,
      };
    } finally {
      this.#busy = false;
    }
    return this.snapshot();
  }
  /** 로그인 대기 표시만 해제합니다. */
  cancelCliLogin(): RuntimeSnapshot {
    this.#connection = null;
    return this.snapshot();
  }
  /** 기본 명령일 때만 설치 위치를 찾아 직접 선택한 경로를 보존합니다. */
  async #resolveDefaultCli(provider: AiProvider): Promise<void> {
    if (this.#settings[provider] !== provider) return;
    const path = await this.#findCli(provider);
    if (path) this.#settings = { ...this.#settings, [provider]: path };
  }
  /** 사용자가 요청한 재검색 결과만 초안에 반영하며 저장·로그인은 실행하지 않습니다. */
  async discoverCli(): Promise<RuntimeSnapshot> {
    if (this.#busy) throw new Error('busy');
    this.#busy = true;
    try {
      const provider = this.#settings.provider;
      const name = provider === 'claude' ? 'Claude Code' : 'Codex';
      const path = await this.#findCli(provider);
      if (path) this.#settings = { ...this.#settings, [provider]: path };
      this.#checks = [
        {
          name: `${name} CLI 실행 파일`,
          status: path ? 'ok' : 'missing',
          detail: path
            ? '설치된 실행 파일을 찾았습니다. 실행 준비 확인으로 로그인을 확인하세요.'
            : '기본 설치 위치에서 찾지 못했습니다. 설치 후 다시 찾거나 ‘프로그램 위치 변경’에서 실행 파일을 선택하세요.',
        },
        {
          name: `${name} CLI·로그인`,
          status: 'not_run',
          detail:
            '실행 파일 검색만 완료했습니다. 로그인은 아직 확인하지 않았습니다.',
        },
      ];
      return this.snapshot();
    } finally {
      this.#busy = false;
    }
  }
  /** 기준 판본을 대조하고 원자 저장하며 진행 중 실행 환경을 유지합니다. */
  async save(): Promise<RuntimeSnapshot> {
    if (this.#busy || this.#issue) throw new Error('settings_unavailable');
    // 요청 뒤에 고른 초안은 제외하고 앞서 접수된 모델·생각 깊이만 합칩니다.
    const draft = this.#settings;
    return this.#serialize(async (): Promise<RuntimeSnapshot> => {
      const { models, effort } = this.#settings;
      const saved = { ...draft, models, effort };
      await this.#writeSettings(saved);
      this.#savedSettings = saved;
      return this.snapshot();
    });
  }
  /** 경로 검사 뒤 설정 파일을 원자적으로 바꿉니다. 저장 성공 뒤 판본만 갱신하고 메모리 상태는 호출자가 바꿉니다. */
  async #writeSettings(settings: RuntimeSettings): Promise<void> {
    // 경로만 검사합니다. 생각 깊이와 모델 이름은 경로가 아닙니다.
    for (const key of runtimePathKindSchema.options) {
      const value = settings[key];
      if (
        value &&
        !isAbsolute(value) &&
        !((key === 'codex' || key === 'claude') && value === key)
      )
        throw new Error('absolute_path_required');
    }
    if (!settings.root || !settings.python)
      throw new Error('runtime_paths_required');
    await access(join(settings.root, 'tools/runtime_doctor.py'));
    await access(settings.python);
    await mkdir(this.#directory, { recursive: true, mode: 0o700 });
    const info = await lstat(this.#directory);
    if (!info.isDirectory() || info.isSymbolicLink())
      throw new Error('invalid_directory');
    const lockPath = join(this.#directory, 'runtime.lock');
    const lock = await open(lockPath, 'wx', 0o600);
    const temporary = join(this.#directory, `.runtime-${randomUUID()}.tmp`);
    try {
      if (digest(await this.#bytes()) !== this.#revision)
        throw new Error('settings_conflict');
      const bytes = Buffer.from(JSON.stringify({ version: 2, settings }));
      await replaceFile(
        temporary,
        join(this.#directory, 'runtime.json'),
        bytes,
      );
      this.#revision = digest(bytes);
    } finally {
      await unlink(temporary).catch((): void => {});
      await releaseLock(lock, lockPath);
    }
  }
  /** 설정과 같은 잠금으로 성공 기록을 교체하며 다른 앱의 설정·기록 변경은 보존합니다. */
  async #writeVerification(value: AiVerification | null): Promise<boolean> {
    if (!this.#verificationWritable || this.#issue) return false;
    try {
      await mkdir(this.#directory, { recursive: true, mode: 0o700 });
      const info = await lstat(this.#directory);
      if (!info.isDirectory() || info.isSymbolicLink()) return false;
      const lockPath = join(this.#directory, 'runtime.lock');
      const lock = await open(lockPath, 'wx', 0o600);
      const temporary = join(
        this.#directory,
        `.verification-${randomUUID()}.tmp`,
      );
      const destination = join(this.#directory, 'ai-verification.json');
      try {
        if (
          digest(await this.#bytes()) !== this.#revision ||
          digest(await this.#bytes('ai-verification.json')) !==
            this.#verificationRevision
        )
          return false;
        const bytes = value ? Buffer.from(JSON.stringify(value)) : null;
        if (bytes) await replaceFile(temporary, destination, bytes);
        else if (this.#verificationRevision !== null) await unlink(destination);
        this.#verificationRevision = digest(bytes);
        this.#verification = value;
        return true;
      } finally {
        await unlink(temporary).catch((): void => {});
        await releaseLock(lock, lockPath);
      }
    } catch {
      return false;
    }
  }
  /** 새 호출이 실패하면 지난 성공을 다시 복원하지 않도록 기록을 해제합니다. */
  async #clearVerification(): Promise<boolean> {
    if (!this.#verification && this.#verificationRevision === null) return true;
    this.#verification = null;
    return this.#writeVerification(null);
  }
  /** 기존 읽기 전용 진단을 호출하며 모델·로그인·설치를 시작하지 않습니다. */
  async diagnose(): Promise<RuntimeSnapshot> {
    if (this.#busy) throw new Error('busy');
    this.#busy = true;
    try {
      // 앱을 연 뒤 CLI를 설치한 경우에도 파일 선택 없이 다시 찾습니다.
      await this.#resolveDefaultCli(this.#settings.provider);
      const settings = { ...this.#settings };
      this.#checks = await diagnoseRuntime(settings);
      const ocr = await diagnoseOcr(settings);
      this.#checks.push(ocr);
    } catch {
      this.#checks = [
        {
          name: '개인 실행 환경',
          status: 'error',
          detail:
            'Python 경로·프로젝트 폴더·의존성을 확인해 주세요. 설정과 기존 자료는 보존했습니다.',
        },
      ];
    } finally {
      this.#busy = false;
    }
    return this.snapshot();
  }
}
