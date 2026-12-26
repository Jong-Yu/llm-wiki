import { aiArguments, personalAi } from './personalAi';
import { checkedReading, releaseCheckedReading } from './SourceContentCheck';
import { matchesExpectedScope } from './readApi';
import type { DocumentTaskService } from './DocumentTaskService';
import { sameAccessRevision } from '@contracts/connection.contract';
import type { ChildProcess } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { access, lstat, open, readdir, writeFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { isDeepStrictEqual } from 'node:util';
import { readConversionParts } from './sourceConversionParts';
import {
  conversionReportSchema,
  conversionSourceSchema,
  parseSourceConversionResult,
  sourceConversionRunSchema,
} from '@contracts/sourceConversion.contract';
import type {
  SourceConversionReadRequest,
  SourceConversionStartRequest,
  SourceConversionCancelRequest,
  SourceConversionRun,
  SourceConversionResult,
} from '@contracts/sourceConversion.contract';
import type { ConnectionService, AnalysisContext } from './ConnectionService';
import { apiFailure, readApiJson } from './readApi';
import type { ApiFailure } from './readApi';
import { readProcessJournal, writeProcessJournal } from './processRecovery';
import type { ProcessRecovery } from './processRecovery';
import type { RecoveryEntry } from '@contracts/recovery.contract';
import { z } from 'zod';
import {
  assertPersonalRuntime,
  createPrivateExecution,
  spawnPersonalProcess,
  stopPersonalProcess,
} from './personalProcess';
import type { PrivateExecution } from './personalProcess';
import {
  conversionCliEventSchema,
  conversionStoredSchema,
  conversionId,
  matchesConversionSource,
  conversionMessage,
} from './sourceConversionProtocol';

export type SourceConversionServiceOptions = {
  workRoot: string;
  projectRoot?: string;
  python?: string;
};
type StoredRun = {
  context: AnalysisContext;
  value: SourceConversionRun;
  cancelFile: string;
  submitted: boolean;
  taskId?: string;
  journal: RecoveryEntry | null;
  persistence: Promise<void>;
  confirmation?: Promise<void>;
  interruptedAfter?: string;
  resumeWorkDirectory?: string;
  reportSha256?: string;
};
type Running = {
  record: StoredRun;
  child: ChildProcess;
  childClosed: boolean;
  closed: Promise<void>;
};

/** 개인 변환기가 만든 일반 파일만 열고 공개 파일·링크·크기 초과는 거부합니다. */
async function privateReportFile(path: string, limit: number): Promise<Buffer> {
  const before = await lstat(path);
  if (
    !before.isFile() ||
    before.nlink !== 1 ||
    before.size > limit ||
    (process.platform !== 'win32' &&
      (before.uid !== process.getuid?.() || (before.mode & 0o077) !== 0))
  )
    throw new Error('unsafe_conversion_file');
  const file = await open(
    path,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0),
  );
  try {
    const info = await file.stat();
    if (
      info.ino !== before.ino ||
      info.dev !== before.dev ||
      info.size !== before.size
    )
      throw new Error('conversion_file_changed');
    return await file.readFile();
  } finally {
    await file.close();
  }
}

/** 경로가 없을 때만 미생성으로 보고 권한 오류나 링크는 재개하지 않습니다. */
async function privateReportDirectory(path: string): Promise<boolean> {
  const info = await lstat(path).catch((error: unknown): null => {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
      return null;
    throw error;
  });
  if (!info) return false;
  if (
    !info.isDirectory() ||
    (process.platform !== 'win32' &&
      (info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0))
  )
    throw new Error('unsafe_conversion_directory');
  return true;
}

/** 보고가 없는 경우와 보호·소유자·지문 대조에 실패한 경우를 구분합니다. */
async function localReportHash(
  root: string,
  record: StoredRun,
): Promise<string | null> {
  const { requestId, source } = record.value;
  const { active, selection } = record.context;
  if (!record.resumeWorkDirectory) return null;
  let work = root;
  for (const name of ['', ...record.resumeWorkDirectory.split('/')]) {
    work = join(work, name);
    if (!(await privateReportDirectory(work))) return null;
  }
  const matches = (await readdir(work)).filter((item: string): boolean =>
    item.startsWith(`conversion-${requestId}-`),
  );
  if (!matches.length) return null;
  if (matches.length !== 1 || !matches[0])
    throw new Error('ambiguous_conversion');
  const directory = join(work, matches[0]);
  if (!(await privateReportDirectory(directory))) return null;
  const files = await readdir(directory);
  if (!files.includes('report.json') && !files.includes('report-owner.json'))
    return null;
  const raw = await privateReportFile(
    join(directory, 'report.json'),
    128 * 1024 * 1024,
  );
  const hash = createHash('sha256').update(raw).digest('hex');
  const owner: unknown = JSON.parse(
    (
      await privateReportFile(join(directory, 'report-owner.json'), 16384)
    ).toString(),
  );
  const sourceRef = {
    source_id: source.sourceId,
    source_version: source.sourceVersion,
    source_sha256: source.sourceSha256,
    registration_revision: source.registrationRevision,
  };
  if (
    (record.reportSha256 && hash !== record.reportSha256) ||
    !isDeepStrictEqual(owner, {
      request_id: requestId,
      user_id: active.userId,
      tenant: selection.tenant,
      profile_id: selection.profile,
      source_ref: sourceRef,
      report_sha256: hash,
    })
  )
    throw new Error('conversion_owner_mismatch');
  const body: unknown = JSON.parse(raw.toString());
  const empty =
    z.object({ units: z.array(z.unknown()) }).parse(body).units.length === 0;
  const checkpoint = await privateReportFile(
    join(directory, empty ? 'attempt-conversion.json' : 'conversion.json'),
    128 * 1024 * 1024,
  );
  const conversion: unknown = JSON.parse(checkpoint.toString());
  const { method, complete, unread_ranges, warnings, units } =
    conversionReportSchema.parse(conversion);
  const state = z.object({ state: z.string() }).parse(conversion).state;
  if (
    (empty
      ? state !== 'failed' ||
        !warnings.some((value: string): boolean =>
          value.includes('conversion_attempt_no_text'),
        )
      : !['complete', 'partial'].includes(state)) ||
    !isDeepStrictEqual(body, {
      request_id: requestId,
      source_ref: sourceRef,
      profile: selection.profile,
      method,
      complete,
      unread_ranges,
      warnings,
      units: units.map((unit: (typeof units)[number]): unknown =>
        unit.location.kind === 'table_cells'
          ? unit
          : {
              ...unit,
              location: {
                start: null,
                end: null,
                sheet: null,
                cells: null,
                ...unit.location,
              },
            },
      ),
    })
  )
    throw new Error('conversion_report_mismatch');
  return hash;
}

/** 원본 판본과 권한 범위를 함께 고정합니다. */
function key(
  context: AnalysisContext,
  request: SourceConversionReadRequest,
): string {
  return JSON.stringify([
    context.generation,
    context.active.connectionId,
    context.active.userId,
    context.selection.tenant,
    context.selection.profile,
    context.active.accessRevision ?? context.active.policyRevision,
    request.sourceId,
    request.sourceVersion,
    request.sourceSha256,
    request.registrationRevision,
    request.taskId ?? null,
  ]);
}
/** 명시 실행만 개인 Python 변환기를 시작하고 저장 사실은 별도 GET으로 확인합니다. */
export class SourceConversionService {
  #connection: Pick<
    ConnectionService,
    | 'analysisContext'
    | 'isAnalysisCurrent'
    | 'onScopeChanged'
    | 'analysisAccessFailure'
  >;
  #options: SourceConversionServiceOptions;
  #recovery: ProcessRecovery | undefined;
  #tasks: DocumentTaskService | undefined;
  #runs = new Map<string, StoredRun>();
  #running: Running | null = null;
  #starting = false;
  #epoch = 0;
  #startSettled: Promise<void> = Promise.resolve();
  #finishStart: (() => void) | undefined;
  #requests = new Set<AbortController>();

  /** 연결 변경은 실행을 중단하지만 기존 원본·변환 파일은 보존합니다. */
  constructor(
    connection: Pick<
      ConnectionService,
      | 'analysisContext'
      | 'isAnalysisCurrent'
      | 'onScopeChanged'
      | 'analysisAccessFailure'
    >,
    options: SourceConversionServiceOptions,
    recovery?: ProcessRecovery,
    tasks?: DocumentTaskService,
  ) {
    this.#connection = connection;
    this.#options = options;
    this.#recovery = recovery;
    this.#tasks = tasks;
    connection.onScopeChanged((): void => {
      for (const request of this.#requests) request.abort();
      this.#runs.clear();
      void this.stop();
    });
  }

  /** 화면이 준비한 주체와 현재 서버 권한을 실행/조회 직전에 비교합니다. */
  async #context(
    request: SourceConversionReadRequest,
    write: boolean = false,
  ): Promise<AnalysisContext | ApiFailure> {
    const context = await this.#connection.analysisContext(
      request.connectionId,
      write,
    );
    if ('ok' in context) return context;
    if (!matchesExpectedScope(request.expectedScope, context))
      return apiFailure(
        'scope_changed',
        '원본을 선택한 작업 공간 또는 조회 설정이 변경되었습니다. 원본을 다시 선택해 주세요.',
      );
    return context;
  }

  /** 내부 경로/자식 프로세스를 공개 결과에 넣지 않습니다. */
  #result(record?: StoredRun): SourceConversionResult {
    return parseSourceConversionResult({
      ok: true,
      data: record?.value ?? null,
    });
  }

  /** 접수에서 실행으로 넘어가는 동안에도 같은 변환은 한 번만 셉니다. */
  get activeCount(): number {
    return this.#starting || this.#running ? 1 : 0;
  }

  /** 동일 미확정 요청은 새 변환/저장을 시작하지 않고 조회로 복구합니다. */
  async start(
    request: SourceConversionStartRequest,
  ): Promise<SourceConversionResult> {
    if (this.#starting || this.#running)
      return apiFailure(
        'conversion_busy',
        '이미 이 PC에서 변환 중입니다. 진행 중인 작업을 확인해 주세요.',
      );
    this.#starting = true;
    const epoch = this.#epoch;
    this.#startSettled = new Promise<void>((done: () => void): void => {
      this.#finishStart = done;
    });
    try {
      const context = await this.#context(request, true);
      if ('ok' in context) return context;
      if (request.taskId) {
        if (!this.#tasks) throw new Error('task_service_missing');
        await this.#tasks.assertConversion(context, request.taskId, request);
        // 새 작업 주소를 만들었다고 구 버전의 미확인 제출 보호를 우회하지 않습니다.
        const legacy = await this.#legacy(context, request);
        if (legacy?.value.receiptState === 'unconfirmed')
          await this.#confirm(legacy);
        if (legacy?.value.receiptState === 'unconfirmed')
          return apiFailure(
            'report_unconfirmed',
            '이 원본의 이전 변환 보고가 미확인 상태입니다. 기존 보고를 확인하기 전에는 새 변환을 시작하지 않습니다.',
          );
      }
      await this.#restore(context, request);
      const previous = this.#runs.get(key(context, request));
      const priorReceipt = previous?.value.receiptState;
      if (previous && priorReceipt === 'unconfirmed') {
        await this.#confirm(previous);
        if (
          previous.interruptedAfter &&
          previous.value.receiptState === 'not_submitted'
        )
          await this.#persist(previous);
        // 저장 계속 도중 기존 보고가 확인되면 같은 시도를 확정하고 변환기를 열지 않습니다.
        if (previous.value.receiptState === 'saved') {
          await this.#persist(previous);
          if (!this.#connection.isAnalysisCurrent(context))
            return apiFailure(
              'scope_changed',
              '조회 중 연결이 변경되었습니다.',
            );
          return this.#result(previous);
        }
      }
      if (
        previous?.value.receiptState === 'unconfirmed' &&
        !previous.value.canResumeUpload
      )
        return apiFailure(
          'report_unconfirmed',
          '이전 보고의 저장 상태를 먼저 확인해 주세요. 같은 보고를 자동 재전송하지 않습니다.',
        );
      if (previous?.interruptedAfter)
        throw new Error('recovery_attempt_mismatch');
      const projectRoot =
        this.#options.projectRoot ??
        process.env.WIKI_CLIENT_ROOT ??
        process.env.WIKI_ANALYSIS_PROJECT_ROOT ??
        resolve(import.meta.dirname, '../../..');
      const python =
        this.#options.python ??
        process.env.WIKI_CLIENT_PYTHON ??
        process.env.WIKI_PYTHON ??
        process.env.WIKI_ANALYSIS_PYTHON ??
        join(
          projectRoot,
          process.platform === 'win32'
            ? '.venv/Scripts/python.exe'
            : '.venv/bin/python',
        );
      try {
        await access(python);
        await access(join(projectRoot, 'tools/source_conversion_cli.py'));
        await assertPersonalRuntime({ projectRoot, python });
      } catch {
        return apiFailure(
          process.platform === 'win32'
            ? 'unsupported_platform'
            : 'converter_unavailable',
          process.platform === 'win32'
            ? 'Windows 개인 실행 환경의 파일 보호·프로세스 종료 진단에 실패했습니다. Python·pywin32 설치와 실행 경로를 확인해 주세요. 기존 변환 보고는 조회할 수 있습니다.'
            : '개인 PC 변환 실행기가 설치되지 않았습니다. Python 클라이언트 환경과 변환 의존성을 설치하고 실행 경로를 확인해 주세요.',
        );
      }
      const runtime = { projectRoot, python };
      const execution = await createPrivateExecution(
        runtime,
        this.#options.workRoot,
        context.token,
      );
      const resume =
        previous?.value.receiptState === 'unconfirmed' &&
        previous.value.canResumeUpload === true &&
        !!previous.resumeWorkDirectory;
      const record: StoredRun =
        resume && previous
          ? { ...previous }
          : {
              context,
              cancelFile: join(execution.directory, 'cancel'),
              submitted: false,
              taskId: request.taskId,
              journal: previous?.journal ?? null,
              persistence: Promise.resolve(),
              resumeWorkDirectory: relative(
                this.#options.workRoot,
                execution.workDirectory,
              ).replaceAll('\\', '/'),
              value: {
                requestId: randomUUID().replaceAll('-', ''),
                source: {
                  sourceId: request.sourceId,
                  sourceVersion: request.sourceVersion,
                  sourceSha256: request.sourceSha256,
                  registrationRevision: request.registrationRevision,
                },
                state: 'running',
                format: null,
                progress: null,
                report: null,
                receiptState: 'pending',
                reference: null,
                message: conversionMessage('running'),
                diagnosticCodes: [],
                cleanupWarning: false,
              },
            };
      if (resume) {
        record.context = context;
        record.cancelFile = join(execution.directory, 'cancel');
        record.submitted = true;
        record.value = {
          ...record.value,
          state: 'running',
          receiptState: 'pending',
          canResumeUpload: false,
          message: '보관한 문자 변환 결과의 저장을 이어가고 있습니다.',
        };
      }
      let prepared = false;
      try {
        record.journal = await this.#writeJournal(
          record,
          record.value,
          previous?.value.requestId ?? null,
        );
        prepared = true;
        if (
          epoch !== this.#epoch ||
          !this.#connection.isAnalysisCurrent(context)
        )
          throw new Error('scope_changed');
        const reading = resume
          ? undefined
          : checkedReading(request.sourceSha256);
        const args = [
          '-B',
          '-m',
          'tools.source_conversion_cli',
          '--server',
          context.active.serverUrl.replace(/\/api\/v1\/$/, ''),
          '--tenant',
          context.selection.tenant,
          '--profile',
          context.selection.profile,
          '--source-id',
          request.sourceId,
          '--source-version',
          request.sourceVersion,
          '--source-sha256',
          request.sourceSha256,
          '--registration-revision',
          request.registrationRevision,
          '--token-file',
          execution.tokenFile,
          '--work-dir',
          resume && record.resumeWorkDirectory
            ? join(
                this.#options.workRoot,
                ...record.resumeWorkDirectory.split('/'),
              )
            : execution.workDirectory,
          '--request-id',
          record.value.requestId,
          '--cancel-file',
          record.cancelFile,
          '--ocr',
          request.ocr,
          '--ocr-language',
          request.ocrLanguage,
          '--submit',
          // 올리기 전에 읽은 결과가 있으면 같은 파일을 다시 읽지 않습니다(D-212).
          ...(reading ? ['--checked', reading] : []),
          ...(resume
            ? [
                '--resume-report',
                ...(record.reportSha256
                  ? ['--report-sha256', record.reportSha256]
                  : []),
              ]
            : // 자신 없는 그림과 코드 그림은 고른 AI가 다시 읽습니다. AI를 쓰지 못해도 변환은 계속합니다(D-198).
              aiArguments(await personalAi('analysis'))),
        ];
        const child = spawnPersonalProcess(runtime, args);
        child.stderr?.resume();
        this.#runs.set(key(context, request), record);
        this.#observe(record, child, execution);
        // 완료된 예전 실행 표시만 제한합니다. 미확정 결과와 디스크의 원본은 보존합니다.
        if (this.#runs.size > 20) {
          const old = [...this.#runs].find(
            (entry: [string, StoredRun]): boolean =>
              entry[1] !== record &&
              entry[1].value.receiptState !== 'unconfirmed',
          );
          if (old) this.#runs.delete(old[0]);
        }
        return this.#result(record);
      } catch (error: unknown) {
        record.value.state = 'failed';
        record.value.receiptState = resume ? 'unconfirmed' : 'not_submitted';
        record.value.message =
          '변환 실행기를 시작하지 못했습니다. 원본은 보존됩니다.';
        record.value.diagnosticCodes = ['conversion_start_failed'];
        // 판본 충돌이나 용량 오류로 준비되지 않은 시도는 별도 쓰기로 추가하지 않습니다.
        if (prepared) {
          this.#runs.set(key(context, request), record);
          await this.#persist(record);
        }
        await execution.cleanupAuth().catch((): void => {
          record.value.cleanupWarning = true;
        });
        if (error instanceof Error && error.message === 'recovery_too_large')
          return apiFailure(
            'task_storage_full',
            '이 기기의 작업 기록 저장 공간이 가득 찼습니다. 기존 기록은 보존되며 변환은 시작하지 않았습니다.',
          );
        return apiFailure(
          'conversion_start_failed',
          '변환 실행기를 시작하지 못했습니다. 설치 경로와 현재 연결을 확인해 주세요.',
        );
      }
    } catch {
      return apiFailure(
        'conversion_start_failed',
        '변환 실행 환경의 설치·보호 기능을 확인하지 못했습니다. 기존 자료는 보존됩니다.',
      );
    } finally {
      this.#starting = false;
      this.#finishStart?.();
      this.#finishStart = undefined;
    }
  }

  /** 새 작업은 구 버전의 정확한 원본 guard만 찾고 다른 작업의 시도를 가져오지 않습니다. */
  async #legacy(
    context: AnalysisContext,
    request: SourceConversionReadRequest,
  ): Promise<StoredRun | null> {
    const entries = await readProcessJournal(
      this.#recovery,
      context,
      'pending-source-conversion',
    );
    const entry = entries.find(
      (item: RecoveryEntry): boolean =>
        item.key === `source:${request.sourceId}:${request.sourceVersion}`,
    );
    if (!entry) return null;
    const value = z
      .object({ source: conversionSourceSchema })
      .parse(JSON.parse(entry.payload));
    if (
      value.source.sourceId !== request.sourceId ||
      value.source.sourceVersion !== request.sourceVersion ||
      value.source.sourceSha256 !== request.sourceSha256 ||
      value.source.registrationRevision !== request.registrationRevision
    )
      return null;
    const legacyRequest = { ...request, taskId: undefined };
    await this.#restore(context, legacyRequest);
    return this.#runs.get(key(context, legacyRequest)) ?? null;
  }

  /** 작업의 요청 ID를 교체할 때는 직전 시도와 실행 기록의 판본을 함께 검사합니다. */
  async #writeJournal(
    record: StoredRun,
    value: SourceConversionRun,
    previousId?: string | null,
  ): Promise<RecoveryEntry | null> {
    const { context, taskId } = record;
    const payload = {
      requestId: value.requestId,
      source: value.source,
      snapshot: { ...value, report: null },
      resumeWorkDirectory: record.resumeWorkDirectory,
      reportSha256: record.reportSha256,
    };
    const revision = record.journal?.revision ?? null;
    if (taskId && previousId !== undefined) {
      if (!this.#tasks) throw new Error('task_service_missing');
      return this.#tasks.prepareConversion(
        context,
        taskId,
        value,
        previousId,
        JSON.stringify(payload),
        revision,
      );
    }
    return writeProcessJournal(
      taskId ? this.#tasks?.recovery : this.#recovery,
      context,
      'pending-source-conversion',
      taskId
        ? `task:${taskId}`
        : `source:${value.source.sourceId}:${value.source.sourceVersion}`,
      payload,
      revision,
    );
  }

  /** 본문 없는 현재 관측을 순서대로 보관하고 실패한 저장은 경고로 남깁니다. */
  #persist(record: StoredRun): Promise<void> {
    const value = structuredClone(record.value);
    record.persistence = record.persistence
      .then(async (): Promise<void> => {
        if (record.taskId && !record.interruptedAfter)
          await this.#tasks?.observeConversion(
            record.context,
            record.taskId,
            value,
          );
        record.journal = await this.#writeJournal(
          record,
          value,
          record.interruptedAfter,
        );
        record.interruptedAfter = undefined;
      })
      .catch((error: unknown): void => {
        record.value.historyWarning =
          error instanceof Error && error.message === 'recovery_too_large'
            ? '이 기기의 작업 기록 저장 공간이 가득 차 최신 진행을 보관하지 못했습니다. 원본·서버 결과는 보존되며 재시작 후 결과 확인이 필요합니다.'
            : '최신 작업 진행을 이 기기에 보관하지 못했습니다. 원본·서버 결과는 보존되며 재시작 후 결과 확인이 필요합니다.';
      });
    return record.persistence;
  }

  /** 제한된 JSONL만 해석하고 CLI의 경로·stderr·원본 바이트는 renderer에 노출하지 않습니다. */
  #observe(
    record: StoredRun,
    child: ChildProcess,
    execution: PrivateExecution,
  ): void {
    const decoder = new StringDecoder('utf8');
    let buffer = '';
    let terminal = false;
    let invalid = false;
    /** 한 완성 이벤트를 검사한 뒤 현재 실행 상태에 반영합니다. */
    const consume = (line: string): void => {
      if (!line.trim() || terminal || invalid) return;
      try {
        const event = conversionCliEventSchema.parse(JSON.parse(line));
        if (event.type === 'progress') {
          record.value.progress = {
            stage: event.stage,
            completed: event.completed,
            total: event.total,
            location: event.location,
          };
          if (event.stage === 'submit') record.submitted = true;
          void this.#persist(record);
        } else if (event.type === 'error') {
          record.value.diagnosticCodes = [event.error.code];
        } else {
          if (
            event.request_id !== record.value.requestId ||
            !matchesConversionSource(record.value.source, event.source_ref)
          )
            throw new Error('wrong_basis');
          terminal = true;
          if (event.report_sha256) record.reportSha256 = event.report_sha256;
          record.value.format = event.format;
          record.value.report = event.conversion;
          record.value.state =
            event.receipt.state === 'saved' ||
            event.receipt.state === 'unconfirmed'
              ? 'report_unconfirmed'
              : event.receipt.state === 'rejected'
                ? 'failed'
                : event.state;
          record.value.message = conversionMessage(
            record.value.state,
            record.value.report,
          );
          if (
            event.state === 'complete' &&
            event.receipt.state === 'not_submitted'
          )
            record.value.message =
              '이 PC에서 변환했지만 보고는 제출하지 않았습니다.';
          record.value.diagnosticCodes = [
            ...new Set([
              ...(event.conversion?.diagnostics.map(
                (diagnostic: { code: string }): string => diagnostic.code,
              ) ?? []),
              ...(event.receipt.error ? [event.receipt.error.code] : []),
              ...(event.error ? [event.error.code] : []),
            ]),
          ].slice(0, 100);
          // saved 자체는 개인 실행기 보고이며 main의 GET 대조 전에는 미확인입니다.
          record.value.receiptState =
            event.receipt.state === 'saved'
              ? 'unconfirmed'
              : event.receipt.state;
        }
      } catch {
        invalid = true;
        record.value.diagnosticCodes = ['invalid_converter_output'];
        void this.#signalCancel(record, child);
      }
    };
    child.stdout?.on('data', (chunk: Buffer): void => {
      if (invalid) return;
      buffer += decoder.write(chunk);
      // 보존한 20 MiB 전체 보고의 JSON escape와 진단 여유를 포함한 로컬 IPC 상한입니다.
      if (buffer.length > 128 * 1024 * 1024) {
        invalid = true;
        buffer = '';
        record.value.diagnosticCodes = ['converter_output_limit'];
        void this.#signalCancel(record, child);
        return;
      }
      let newline = buffer.indexOf('\n');
      while (newline >= 0) {
        consume(buffer.slice(0, newline));
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf('\n');
      }
    });
    const running: Running = {
      record,
      child,
      childClosed: false,
      closed: Promise.resolve(),
    };
    running.closed = new Promise<void>((done: () => void): void => {
      child.on('error', (): void => {
        record.value.diagnosticCodes = ['converter_unavailable'];
      });
      child.on('close', (): void => {
        running.childClosed = true;
        buffer += decoder.end();
        consume(buffer);
        if (!terminal) {
          record.value.state = record.submitted
            ? 'report_unconfirmed'
            : 'failed';
          record.value.receiptState = record.submitted
            ? 'unconfirmed'
            : 'not_submitted';
          record.value.message = conversionMessage(
            record.value.state,
            record.value.report,
          );
        }
        void execution
          .cleanupAuth()
          .catch((): void => {
            record.value.cleanupWarning = true;
          })
          .then(async (): Promise<void> => {
            if (
              this.#connection.isAnalysisCurrent(record.context) &&
              record.value.receiptState === 'unconfirmed'
            )
              await this.#confirm(record);
            await this.#persist(record);
            if (record.value.receiptState === 'saved')
              await releaseCheckedReading(record.value.source.sourceSha256);
          })
          .catch((): void => {
            record.value.cleanupWarning = true;
          })
          .finally((): void => {
            if (this.#running === running) this.#running = null;
            done();
          });
      });
    });
    this.#running = running;
  }

  /** 같은 시도의 동시 조회가 늦은 실패로 확정 결과를 덮지 않도록 한 요청을 공유합니다. */
  #confirm(record: StoredRun): Promise<void> {
    record.confirmation ??= this.#lookupReceipt(record).finally((): void => {
      record.confirmation = undefined;
    });
    return record.confirmation;
  }

  /** 보고 조회는 현재 권한·주체·고정 원본·구성 텍스트를 다시 검사하고 POST하지 않습니다. */
  async #lookupReceipt(record: StoredRun): Promise<void> {
    const context = record.context;
    if (!this.#connection.isAnalysisCurrent(context)) return;
    const controller = new AbortController();
    this.#requests.add(controller);
    record.value.canResumeUpload = false;
    try {
      const reportId = conversionId(
        context.selection.tenant,
        context.active.userId,
        record.value.requestId,
      );
      const url = new URL(
        `${context.active.serverUrl}tenants/${encodeURIComponent(context.selection.tenant)}/analysis-conversions/${reportId}`,
      );
      url.searchParams.set('profile', context.selection.profile);
      const response = await readApiJson(url.href, context.token, controller, {
        // 과거 단일 보고의 JSON 이스케이프 크기까지 읽되 새 부분 보고는 아래의 8 MiB를 지킵니다.
        maxResponseBytes: 32 * 1024 * 1024,
      });
      if (!this.#connection.isAnalysisCurrent(context)) return;
      if (!response.ok) {
        this.#connection.analysisAccessFailure(response);
        record.value.state = 'report_unconfirmed';
        if (
          response.error.status === 404 &&
          response.error.code === 'not_found' &&
          !record.value.reference
        ) {
          const hash = await localReportHash(this.#options.workRoot, record);
          if (!this.#connection.isAnalysisCurrent(context)) return;
          if (hash) {
            record.reportSha256 = hash;
            record.value.canResumeUpload = true;
          } else if (!record.submitted && !record.reportSha256) {
            record.value.state = 'failed';
            record.value.receiptState = 'not_submitted';
            record.value.message =
              '보고를 제출하기 전에 변환이 중단되었습니다. 보관한 원본에서 다시 변환해 주세요.';
            return;
          }
        }
        record.value.message = record.value.canResumeUpload
          ? '변환한 내용은 이 기기에 보관되어 있습니다. 저장 계속을 누르면 아직 저장하지 못한 부분만 이어서 보냅니다.'
          : conversionMessage('report_unconfirmed');
        return;
      }
      const { data } = conversionStoredSchema.parse(response.value);
      const manifest = data.manifest;
      const reference = {
        ...record.value.source,
        conversionId: reportId,
        conversionRevision: data.revision,
        requestId: record.value.requestId,
      };
      if (
        (record.value.reference &&
          !isDeepStrictEqual(record.value.reference, reference)) ||
        manifest.id !== reportId ||
        manifest.request_id !== record.value.requestId ||
        manifest.user_id !== context.active.userId ||
        manifest.tenant !== context.selection.tenant ||
        !matchesConversionSource(record.value.source, manifest.source_ref) ||
        data.access.user_id !== context.active.userId ||
        data.access.tenant !== context.selection.tenant ||
        data.access.profile_id !== context.selection.profile ||
        !sameAccessRevision(
          {
            policyRevision: data.access.policy_revision,
            accessRevision: data.access.access_revision,
          },
          context.active,
        )
      )
        throw new Error('invalid_receipt');
      const resolved = await readConversionParts(
        data,
        async (partId: string): Promise<unknown> => {
          const partUrl = new URL(
            `${context.active.serverUrl}tenants/${encodeURIComponent(context.selection.tenant)}/analysis-conversion-parts/${partId}`,
          );
          partUrl.searchParams.set('profile', context.selection.profile);
          const part = await readApiJson(
            partUrl.href,
            context.token,
            controller,
            { maxResponseBytes: 8 * 1024 * 1024 },
          );
          if (!part.ok || !this.#connection.isAnalysisCurrent(context))
            throw new Error('conversion_part_unavailable');
          return part.value;
        },
      );
      const report = conversionReportSchema.parse({
        ...manifest,
        diagnostics: record.value.report?.diagnostics ?? [],
        unit_methods: record.value.report?.unit_methods ?? {},
        units: resolved.units.map(
          (
            unit: (typeof resolved.units)[number],
          ): {
            unit_id: string;
            location: (typeof unit)['location'];
            content: string | undefined;
          } => ({ ...unit, content: resolved.components[unit.unit_id] }),
        ),
      });
      if (!this.#connection.isAnalysisCurrent(context)) return;
      record.value.report = report;
      record.value.receiptState = 'saved';
      record.value.reference = reference;
      record.value.state = report.complete
        ? 'complete'
        : report.units.length
          ? 'partial'
          : 'failed';
      record.value.message = conversionMessage(
        record.value.state,
        record.value.report,
      );
    } catch {
      record.value.state = 'report_unconfirmed';
      record.value.message = conversionMessage('report_unconfirmed');
    } finally {
      this.#requests.delete(controller);
    }
  }

  /** 보관된 실행 ID는 서버 보고의 GET 복구에만 사용하며 로컬 경로와 토큰은 복원하지 않습니다. */
  async #restore(
    context: AnalysisContext,
    request: SourceConversionReadRequest,
  ): Promise<void> {
    // 같은 공간으로 돌아와도 이전 세대의 종료 처리가 끝난 뒤 현재 권한으로 다시 읽습니다.
    const running = this.#running;
    if (running && running.record.context.generation !== context.generation)
      await running.closed;
    const entries = await readProcessJournal(
      request.taskId ? this.#tasks?.recovery : this.#recovery,
      context,
      'pending-source-conversion',
    );
    const entry = entries.find(
      (value: RecoveryEntry): boolean =>
        value.key ===
        (request.taskId
          ? `task:${request.taskId}`
          : `source:${request.sourceId}:${request.sourceVersion}`),
    );
    let attempt =
      request.taskId && this.#tasks
        ? await this.#tasks.conversion(context, request.taskId, request)
        : null;
    if (!entry && !attempt && request.taskId && this.#tasks) {
      const legacy = await this.#legacy(context, request);
      if (legacy) {
        // 구 guard 파일을 이동·삭제하지 않고 같은 request ID의 관측만 새 작업에 연결합니다.
        await this.#tasks.observeConversion(
          context,
          request.taskId,
          legacy.value,
        );
        attempt = await this.#tasks.conversion(
          context,
          request.taskId,
          request,
        );
      }
    }
    if (!entry && !attempt) return;
    const value = z
      .object({
        requestId: z.string().regex(/^[a-f0-9]{32}$/),
        source: z.object({
          sourceId: z.string(),
          sourceVersion: z.string(),
          sourceSha256: z.string(),
          registrationRevision: z.string(),
        }),
        snapshot: sourceConversionRunSchema.nullish(),
        resumeWorkDirectory: z
          .string()
          .regex(/^exec-[a-zA-Z0-9-]+\/work$/)
          .optional(),
        reportSha256: z
          .string()
          .regex(/^[a-f0-9]{64}$/)
          .optional(),
      })
      .parse(
        entry
          ? JSON.parse(entry.payload)
          : { requestId: attempt?.requestId, source: attempt?.source },
      );
    if (
      value.source.sourceId !== request.sourceId ||
      value.source.sourceVersion !== request.sourceVersion ||
      value.source.sourceSha256 !== request.sourceSha256 ||
      value.source.registrationRevision !== request.registrationRevision
    )
      throw new Error('recovery_basis_changed');
    // 구 버전이 새 요청만 쓰고 작업 이력 갱신 전에 중단된 경우로 한정합니다.
    // 제출 흔적이 있거나 이전 시도가 미확정이면 두 기록을 임의로 연결하지 않습니다.
    const interruptedAfter =
      attempt && attempt.requestId !== value.requestId
        ? attempt.requestId
        : undefined;
    if (
      interruptedAfter &&
      !(
        entry &&
        attempt &&
        entry.savedAt >= attempt.updatedAt &&
        attempt.state === 'failed' &&
        attempt.receiptState === 'not_submitted' &&
        !attempt.reference &&
        value.resumeWorkDirectory &&
        !value.reportSha256 &&
        value.snapshot?.state === 'running' &&
        value.snapshot.receiptState === 'pending' &&
        !value.snapshot.progress &&
        !value.snapshot.reference &&
        !value.snapshot.report &&
        !value.snapshot.format &&
        !value.snapshot.canResumeUpload
      )
    )
      throw new Error('recovery_attempt_mismatch');
    const snapshot =
      value.snapshot ?? (attempt ? { ...attempt, report: null } : null);
    if (
      snapshot &&
      (snapshot.requestId !== value.requestId ||
        !isDeepStrictEqual(snapshot.source, value.source))
    )
      throw new Error('recovery_attempt_mismatch');
    if (!this.#runs.has(key(context, request))) {
      const recovered: SourceConversionRun = snapshot
        ? sourceConversionRunSchema.parse(snapshot)
        : {
            requestId: value.requestId,
            source: value.source,
            state: 'report_unconfirmed',
            format: null,
            progress: null,
            report: null,
            receiptState: 'unconfirmed',
            reference: null,
            message: conversionMessage('report_unconfirmed'),
            diagnosticCodes: [],
            cleanupWarning: false,
          };
      if (
        ['running', 'cancelling', 'complete', 'partial'].includes(
          recovered.state,
        ) ||
        (recovered.receiptState === 'saved' &&
          (recovered.state === 'report_unconfirmed' ||
            (recovered.reference && !recovered.report)))
      ) {
        recovered.state = 'report_unconfirmed';
        recovered.receiptState = 'unconfirmed';
        recovered.message = conversionMessage('report_unconfirmed');
      }
      this.#runs.set(key(context, request), {
        context,
        cancelFile: '',
        // 보호된 실행 기록이 없는 작업 요약만으로는 제출 전 중단을 확정할 수 없습니다.
        interruptedAfter,
        submitted:
          !interruptedAfter &&
          !(
            value.resumeWorkDirectory &&
            snapshot?.receiptState === 'pending' &&
            (snapshot.state === 'running' || snapshot.state === 'cancelling') &&
            (snapshot.progress?.stage === 'download' ||
              snapshot.progress?.stage === 'convert') &&
            !snapshot.reference &&
            (!attempt || attempt.receiptState === 'pending') &&
            attempt?.progress?.stage !== 'submit'
          ),
        taskId: request.taskId,
        journal: entry ?? null,
        persistence: Promise.resolve(),
        value: recovered,
        resumeWorkDirectory: value.resumeWorkDirectory,
        reportSha256: value.reportSha256,
      });
    }
  }

  /** 조회는 프로세스를 시작하지 않으며 미확정 보고만 동일 ID로 다시 확인합니다. */
  async read(
    request: SourceConversionReadRequest,
  ): Promise<SourceConversionResult> {
    const context = await this.#context(request);
    if ('ok' in context) return context;
    try {
      await this.#restore(context, request);
    } catch {
      return apiFailure(
        'recovery_unavailable',
        '변환 요청 기록을 복원하지 못했습니다. 기존 보호 자료는 보존됩니다.',
      );
    }
    const record = this.#runs.get(key(context, request));
    if (
      record?.value.receiptState === 'unconfirmed' &&
      this.#running?.record !== record
    ) {
      await this.#confirm(record);
      // 일시적인 조회 실패로 제출 전 중단을 확인할 원래 진행 기록을 덮지 않습니다.
      if (
        record.submitted ||
        record.reportSha256 ||
        record.value.receiptState !== 'unconfirmed'
      )
        await this.#persist(record);
    }
    if (!this.#connection.isAnalysisCurrent(context))
      return apiFailure('scope_changed', '조회 중 연결이 변경되었습니다.');
    return this.#result(record);
  }

  /** 취소 파일은 Python이 작업자 트리를 정리하도록 하는 OS 공통 신호입니다. */
  async #signalCancel(record: StoredRun, child: ChildProcess): Promise<void> {
    try {
      await writeFile(record.cancelFile, 'cancel\n', {
        mode: 0o600,
        flag: 'wx',
      });
    } catch {
      child.stdin?.write('{"type":"cancel"}\n');
    }
    if (this.#running?.child === child)
      void stopPersonalProcess(child, this.#running.closed);
  }

  /** 로컬 취소는 원본이나 이미 저장된 보고를 삭제하지 않습니다. */
  async cancel(
    request: SourceConversionCancelRequest,
  ): Promise<SourceConversionResult> {
    const context = await this.#context(request);
    if ('ok' in context) return context;
    const record = this.#runs.get(key(context, request));
    if (!record || record.value.requestId !== request.requestId)
      return apiFailure(
        'conversion_not_found',
        '현재 원본의 변환 요청을 찾을 수 없습니다.',
      );
    if (
      this.#running?.record === record &&
      !this.#running.childClosed &&
      record.value.state === 'running'
    ) {
      record.value.state = 'cancelling';
      record.value.message = conversionMessage('cancelling');
      await this.#signalCancel(record, this.#running.child);
    }
    return this.#result(record);
  }

  /** 앱 종료·권한 변경 때만 종료를 기다리고 임시 인증 파일 정리를 완료합니다. */
  async stop(): Promise<void> {
    this.#epoch += 1;
    await this.#startSettled;
    const running = this.#running;
    if (!running) return;
    if (running.childClosed) return running.closed;
    await this.#signalCancel(running.record, running.child);
    await stopPersonalProcess(running.child, running.closed);
  }
}
