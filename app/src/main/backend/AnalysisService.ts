import { ExecutionStarts } from './ExecutionStarts';
import type { DocumentTaskService } from './DocumentTaskService';
import type { AiActivity } from '@contracts/aiSessions.contract';
import type { WorkspaceMembership } from '@contracts/connection.contract';
import { aiArguments, personalAi, discoverAiExecutable } from './personalAi';
import type { ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { access } from 'node:fs/promises';
import { resolve, join, dirname, isAbsolute } from 'node:path';
import { z } from 'zod';
import {
  analysisJobSchema,
  analysisReceiptSchema,
  analysisInputLimitCodeSchema,
  analysisInputLimitMessage,
} from '@contracts/analysis.contract';
import type {
  AnalysisCancelRequest,
  AnalysisDetailResult,
  AnalysisDetail,
  AnalysisExecuteRequest,
  AnalysisExecutionInspectionResult,
  AnalysisJob,
  AnalysisListRequest,
  AnalysisLocal,
  AnalysisPageResult,
  AnalysisReadRequest,
  AnalysisReceipt,
  AnalysisStartRequest,
} from '@contracts/analysis.contract';
import type { ConnectionService } from './ConnectionService';
import type { AnalysisContext } from './ConnectionService';
import { apiFailure, readScopedApiJson } from './readApi';
import type { ApiFailure, ReadApiResult } from './readApi';
import {
  readProcessJournal,
  writeProcessJournal,
  removeProcessJournal,
} from './processRecovery';
import type { ProcessRecovery } from './processRecovery';
import type { RecoveryEntry } from '@contracts/recovery.contract';
import { isAiRuntimePreparationFailure } from '@contracts/runtime.contract';
import {
  assertPersonalRuntime,
  createPrivateExecution,
  spawnPersonalProcess,
  observePersonalProcess,
  stopPersonalProcess,
  runningActivities,
} from './personalProcess';

const identifier = z.string().regex(/^[a-f0-9]{32}$/);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const accessSchema = z.object({
  user_id: z.string(),
  tenant: z.string(),
  policy_revision: hash,
  access_revision: z
    .string()
    .min(1)
    .nullish()
    .transform(
      (value: string | null | undefined): string | undefined =>
        value ?? undefined,
    ),
});
const envelopeSchema = z.object({
  data: z.looseObject({ access: accessSchema }),
  meta: z.object({ trace_id: identifier }),
});
const createdSchema = z.object({
  request_id: identifier,
  state: z.enum(['complete', 'pending_reconcile']),
  job_id: identifier,
});
const pageSchema = z.object({
  items: z.array(analysisJobSchema),
  next_cursor: z.string().nullable(),
  complete: z.boolean(),
  truncated: z.boolean(),
  skipped: z.array(z.unknown()),
  requires_refresh: z.boolean(),
});
const foundSchema = z.object({
  items: z.array(analysisJobSchema),
  truncated: z.boolean(),
});
type Running = {
  child: ChildProcess;
  context: AnalysisContext;
  jobId: string;
  closed: Promise<void>;
  stopping: boolean;
  activity: AiActivity;
};
type Creation = {
  key: string;
  requestId: string;
  journal: RecoveryEntry | null;
};

/** 등록은 고정 요청 ID로 구분하고, ID를 내부에서 만드는 일반 분석은 기존 키를 씁니다. */
function creationKey(requestId?: string): string {
  return requestId ? `creation:${requestId}` : 'creation';
}

/** 사용자 입력·원격 본문 대신 고정 안내만 공개합니다. */
function changed(): ApiFailure {
  return apiFailure(
    'connection_changed',
    '연결 또는 작업 공간이 변경되었습니다. 현재 선택을 다시 확인해 주세요.',
  );
}
/** 지정된 원본과 대상 문서가 같은 작업인지 두 목록 경로에서 같은 기준으로 확인합니다. */
function matchesListTarget(
  job: AnalysisJob,
  request: AnalysisListRequest,
): boolean {
  return (
    (request.sourceId === null ||
      job.source_ref.source_id === request.sourceId) &&
    (request.targetDocument === undefined ||
      job.targets.some(
        (target: AnalysisJob['targets'][number]): boolean =>
          target.document === request.targetDocument,
      ))
  );
}
/** 같은 작업이라도 연결·사용자·관점이 다르면 로컬 실행 표시를 섞지 않습니다. */
function runKey(context: AnalysisContext, jobId: string): string {
  return JSON.stringify([
    context.active.connectionId,
    context.active.serverUrl,
    context.active.accessRevision ?? context.active.policyRevision,
    context.active.userId,
    context.selection.tenant,
    context.selection.profile,
    jobId,
  ]);
}
/** 서버 API prefix를 제거해 기존 Python 클라이언트가 API/MCP 주소를 직접 조립하게 합니다. */
function serverBase(context: AnalysisContext): string {
  return context.active.serverUrl.replace(/\/api\/v1\/$/, '');
}

/** 명시 재시도에서도 최초 승인 접수의 전체 요청을 정확히 대조합니다. */
function registrationPayload(
  request: AnalysisStartRequest,
): Record<string, unknown> | null {
  const registration = request.registration;
  if (!registration) return null;
  return {
    request_id: registration.requestId,
    source_ref: {
      source_id: request.sourceId,
      source_version: request.sourceVersion,
      source_sha256: request.sourceSha256,
      registration_revision: request.registrationRevision,
    },
    document: request.targetDocument,
    title: registration.title,
    ...(registration.conversionRef
      ? {
          conversion_ref: {
            conversion_id: registration.conversionRef.conversionId,
            conversion_revision: registration.conversionRef.conversionRevision,
          },
        }
      : {}),
  };
}
type Connection = Pick<
  ConnectionService,
  | 'analysisContext'
  | 'isAnalysisCurrent'
  | 'analysisAccessFailure'
  | 'onScopeChanged'
>;

/** Electron은 기존 분석 CLI를 시작하고, 저장 사실은 서버에서 따로 읽습니다. */
export class AnalysisService {
  #connection: Connection;
  #recovery: ProcessRecovery | undefined;
  #running = new Map<string, Running>();
  #starts = new ExecutionStarts();
  #epoch = 0;
  #local = new Map<string, AnalysisLocal>();
  // 보호 저장소가 없는 경우에만 현재 연결의 미확인 요청을 기억합니다.
  #localCreations = new Map<string, string>();
  #requests = new Set<AbortController>();
  readonly #privateRoot: string | undefined;
  readonly #tasks: DocumentTaskService | undefined;
  #saved: ((context: AnalysisContext) => void) | null = null;
  #registering: Promise<void> = Promise.resolve();
  #executionGuard:
    | ((
        context: AnalysisContext,
        job: AnalysisJob,
        claimId: string | undefined,
      ) => Promise<ApiFailure | null>)
    | null = null;

  /** 창·연결 수명과 프로세스 수명을 묶되 화면을 닫는 것만으로 새 실행을 만들지 않습니다. */
  constructor(
    connection: Connection,
    recovery?: ProcessRecovery,
    privateRoot?: string,
    tasks?: DocumentTaskService,
  ) {
    this.#recovery = recovery;
    this.#connection = connection;
    this.#privateRoot = privateRoot;
    this.#tasks = tasks;
    connection.onScopeChanged((): void => {
      this.#localCreations.clear();
      for (const controller of this.#requests) controller.abort();
      void this.stop();
    });
  }

  /** 공개 IPC에서 전달된 claim도 이 PC의 서버 소유권을 검증한 뒤에만 실행합니다. */
  connectExecutionGuard(
    guard: (
      context: AnalysisContext,
      job: AnalysisJob,
      claimId: string | undefined,
    ) => Promise<ApiFailure | null>,
  ): void {
    this.#executionGuard = guard;
  }

  /** 분석 실행이 성공으로 끝난 뒤 한 번 알립니다. 저장 내용은 받는 쪽이 서버에서 다시 읽습니다. */
  connectSaved(listener: (context: AnalysisContext) => void): void {
    this.#saved = listener;
  }

  /** 모든 시작과 실행이 임시 인증 파일을 정리한 뒤 종료합니다. */
  async stop(): Promise<void> {
    this.#epoch += 1;
    await this.#starts.settled();
    await Promise.all(
      [...this.#running.keys()].map((key: string): Promise<void> =>
        this.#stopOne(key),
      ),
    );
  }

  /** 선택한 분석만 중단하고 다른 문서의 실행은 유지합니다. */
  async #stopOne(key: string): Promise<void> {
    const running = this.#running.get(key);
    if (!running) return;
    if (!running.stopping) {
      running.stopping = true;
      this.#local.set(key, {
        status: 'stopped',
        message:
          '로컬 실행을 중단했습니다. 이미 저장한 결과는 서버에 보존됩니다.',
      });
    }
    await stopPersonalProcess(running.child, running.closed);
  }

  /** 공개 활동에는 인증정보나 원문을 포함하지 않습니다. */
  activities(): AiActivity[] {
    return runningActivities(
      this.#running.values(),
      (context: AnalysisContext): boolean =>
        this.#connection.isAnalysisCurrent(context),
    );
  }

  /** 접수 중인 작업도 명시 종료 확인에 포함합니다. */
  get activeCount(): number {
    return this.#running.size + this.#starts.size;
  }

  /** 같은 인증 범위에서만 요청하며 연결이 바뀐 뒤 도착한 응답은 버립니다. */
  async #api(
    context: AnalysisContext,
    path: string,
    body?: Record<string, unknown>,
  ): Promise<ReadApiResult> {
    return readScopedApiJson(this.#connection, this.#requests, context, path, {
      body,
      schema: envelopeSchema,
      // 승인한 변환의 등록은 부분 전체와 선택한 보정을 다시 검증한다.
      timeoutMs:
        path === 'analysis-jobs/registrations' && body?.conversion_ref
          ? 60_000
          : undefined,
      changed,
      invalidMessage: '서버의 분석 응답 형식을 확인할 수 없습니다.',
      // 작업 API의 서버 기본 관점을 유지하며 선택 관점은 실제 CLI 입력에 고정합니다.
      accessChanged: (): ApiFailure => {
        const failure = apiFailure(
          'scope_changed',
          '서버의 사용자·작업 공간·권한 기준이 변경되었습니다. 다시 연결해 주세요.',
        );
        this.#connection.analysisAccessFailure(failure);
        return failure;
      },
    });
  }

  /** 서버가 반환한 작업의 소유권을 응답의 access와 별도로 확인합니다. */
  #job(value: unknown, context: AnalysisContext, jobId?: string): AnalysisJob {
    const job = analysisJobSchema.parse(value);
    if (
      job.tenant !== context.selection.tenant ||
      job.user_id !== context.active.userId ||
      (jobId !== undefined && job.job_id !== jobId)
    )
      throw new Error('scope_changed');
    return job;
  }

  /** 일부 목록만 읽었으면 다음 페이지/불완전 상태를 그대로 전달합니다. 조회는 실행이 아닙니다. */
  async list(request: AnalysisListRequest): Promise<AnalysisPageResult> {
    const context = await this.#connection.analysisContext(
      request.connectionId,
    );
    if ('ok' in context) return context;
    try {
      await this.#restoreCreation(context);
    } catch {
      return apiFailure(
        'recovery_unavailable',
        '이전 분석 접수 기록을 복원하지 못했습니다. 보호 저장소를 확인해 주세요.',
      );
    }
    if (
      (request.sourceId !== null || request.targetDocument !== undefined) &&
      request.cursor === null
    ) {
      const found = await this.#findForTarget(context, request);
      if (found) return found;
    }
    const query = new URLSearchParams({ limit: '20' });
    if (request.cursor !== null) query.set('cursor', request.cursor);
    const result = await this.#api(
      context,
      `analysis-jobs?${query.toString()}`,
    );
    if (!result.ok) return result;
    try {
      const page = pageSchema.parse(result.value);
      const jobs = page.items.map((value: AnalysisJob): AnalysisJob =>
        this.#job(value, context),
      );
      return {
        ok: true,
        data: {
          items: jobs.filter((job: AnalysisJob): boolean =>
            matchesListTarget(job, request),
          ),
          nextCursor: page.next_cursor,
          complete: page.complete,
          truncated: page.truncated,
          skippedCount: page.skipped.length,
          requiresRefresh: page.requires_refresh,
        },
      };
    } catch {
      return apiFailure(
        'invalid_response',
        '분석 작업 목록을 확인할 수 없습니다.',
      );
    }
  }

  /** 지정한 원본과 대상 문서가 모두 맞는 본인 작업을 찾습니다. 옛 서버는 커서 목록을 사용합니다. */
  async #findForTarget(
    context: AnalysisContext,
    request: AnalysisListRequest,
  ): Promise<AnalysisPageResult | null> {
    const query = new URLSearchParams({ limit: '50' });
    if (request.sourceId !== null) query.set('source_id', request.sourceId);
    if (request.targetDocument !== undefined)
      query.set('document', request.targetDocument);
    const result = await this.#api(
      context,
      `analysis-jobs/for-target?${query.toString()}`,
    );
    if (!result.ok)
      return result.error.status === 404 || result.error.status === 405
        ? null
        : result;
    try {
      const found = foundSchema.parse(result.value);
      const jobs = found.items.map((value: AnalysisJob): AnalysisJob =>
        this.#job(value, context),
      );
      if (
        !jobs.every((job: AnalysisJob): boolean =>
          matchesListTarget(job, request),
        )
      )
        throw new Error('invalid_response');
      return {
        ok: true,
        data: {
          items: jobs,
          nextCursor: null,
          // 최근 50개보다 많으면 더 오래된 작업은 빠졌다고 알립니다.
          complete: !found.truncated,
          truncated: found.truncated,
          skippedCount: 0,
          requiresRefresh: false,
        },
      };
    } catch {
      return apiFailure(
        'invalid_response',
        '대상 문서의 분석 작업 목록을 확인할 수 없습니다.',
      );
    }
  }

  /** 현재 작업과 각 저장 영수증을 읽습니다. 실패한 영수증은 저장 실패로 바꾸지 않습니다. */
  async #detail(
    context: AnalysisContext,
    jobId: string,
  ): Promise<AnalysisDetailResult> {
    const result = await this.#api(context, `analysis-jobs/${jobId}`);
    if (!result.ok) return result;
    try {
      const job = this.#job(result.value, context, jobId);
      await this.#tasks?.observeAnalysis(context, job);
      const receipts: AnalysisReceipt[] = [];
      const receiptErrors: { requestId: string; message: string }[] = [];
      for (const summary of job.result_summary.results) {
        const receipt = await this.#api(
          context,
          `analysis-jobs/${jobId}/results/${summary.request_id}`,
        );
        if (!receipt.ok) {
          if (!this.#connection.isAnalysisCurrent(context)) return changed();
          receiptErrors.push({
            requestId: summary.request_id,
            message: receipt.error.message,
          });
          continue;
        }
        try {
          const value = analysisReceiptSchema.parse(receipt.value);
          if (
            value.request_id !== summary.request_id ||
            (value.receipt !== null &&
              (value.receipt.document !== summary.document ||
                value.receipt.stage !== summary.stage))
          )
            throw new Error('invalid_response');
          receipts.push(value);
        } catch {
          receiptErrors.push({
            requestId: summary.request_id,
            message: '이 저장 영수증의 형식을 확인할 수 없습니다.',
          });
        }
      }
      return {
        ok: true,
        data: {
          job,
          receipts,
          receiptErrors,
          local: this.#local.get(runKey(context, jobId)) ?? {
            status: 'idle',
            message:
              '이 앱에서 실행 중인 프로세스가 없습니다. 서버 저장 상태를 표시합니다.',
          },
        },
      };
    } catch {
      return apiFailure(
        'invalid_response',
        '분석 작업 상태를 확인할 수 없습니다.',
      );
    }
  }

  /** 새 실행 없이 이미 저장된 작업과 결과만 확인합니다. */
  async read(request: AnalysisReadRequest): Promise<AnalysisDetailResult> {
    const context = await this.#connection.analysisContext(
      request.connectionId,
    );
    if ('ok' in context) return context;
    const detail = await this.#detail(context, request.jobId);
    if (detail.ok) {
      const creation = await this.#restoreCreation(
        context,
        detail.data.job.request_id,
      );
      if (creation) await this.#removeCreation(context, creation);
    }
    return detail;
  }

  /** 실행 위치는 main 설정만 사용하며 읽기 화면은 Python 설치 없이도 열립니다. */
  async #runtime(): Promise<{ root: string; python: string } | ApiFailure> {
    const root = resolve(
      process.env.WIKI_CLIENT_ROOT ??
        process.env.WIKI_ANALYSIS_PROJECT_ROOT ??
        resolve(import.meta.dirname, '../../..'),
    );
    const python =
      process.env.WIKI_CLIENT_PYTHON ??
      process.env.WIKI_PYTHON ??
      process.env.WIKI_ANALYSIS_PYTHON ??
      join(
        root,
        process.platform === 'win32'
          ? '.venv/Scripts/python.exe'
          : '.venv/bin/python',
      );
    try {
      await access(python);
      await access(join(root, 'tools/analysis_cli.py'));
      await assertPersonalRuntime({ projectRoot: root, python });
      return { root, python };
    } catch {
      return apiFailure(
        process.platform === 'win32'
          ? 'unsupported_platform'
          : 'python_unavailable',
        process.platform === 'win32'
          ? 'Windows 개인 실행 환경의 파일 보호·프로세스 종료 진단에 실패했습니다. Python·pywin32 설치와 실행 경로를 확인해 주세요. 기존 결과는 조회할 수 있습니다.'
          : '개인 Python 분석 실행 환경을 찾을 수 없습니다. 실행 경로·설치를 확인해 주세요. 기존 결과는 조회할 수 있습니다.',
      );
    }
  }

  /** 승인 전에 이 PC의 개인 실행 환경만 검사하며 작업이나 프로세스를 만들지 않습니다. */
  async inspectRuntime(): Promise<string[]> {
    const runtime = await this.#runtime();
    if ('ok' in runtime) return [runtime.error.message];
    try {
      const ai = await personalAi('analysis');
      if (isAbsolute(ai.cli)) await access(ai.cli);
      else if (!(await discoverAiExecutable(ai.provider)))
        return [
          '이 PC에서 개인 AI 실행기를 찾을 수 없습니다. 설정에서 설치 경로를 확인해 주세요.',
        ];
      return [];
    } catch {
      return ['이 PC의 개인 AI 실행 설정을 먼저 완료해 주세요.'];
    }
  }

  /** 현재 영수증·사용권으로만 실행 가능 여부를 안내하고 서버의 최종 검증을 대신하지 않습니다. */
  #executionBlockers(
    detail: AnalysisDetail,
    context: AnalysisContext,
  ): string[] {
    const { job, receipts, receiptErrors } = detail;
    const blockers: string[] = [];
    if (detail.local.failureCode) blockers.push(analysisInputLimitMessage);
    if (job.state === 'cancelled')
      blockers.push('서버에서 취소한 작업은 재개할 수 없습니다.');
    if (job.basis_status !== 'current')
      blockers.push(
        '원본 기준이 변경되었거나 사라졌습니다. 현재 원본으로 계획을 다시 확인해 주세요.',
      );
    if (job.result_summary.status === 'complete')
      blockers.push(
        '요청한 결과가 모두 저장되었습니다. 기존 영수증을 확인해 주세요.',
      );
    if (
      receiptErrors.length ||
      job.result_summary.status === 'pending_reconcile' ||
      receipts.some(
        (receipt: AnalysisReceipt): boolean =>
          receipt.saved === null || receipt.state === 'pending_reconcile',
      )
    )
      blockers.push(
        '저장 여부가 미확인인 단계가 있습니다. 영수증 확인 전에는 재개하지 않습니다.',
      );
    if (
      receipts.some(
        (receipt: AnalysisReceipt): boolean =>
          receipt.saved === true &&
          receipt.current_output?.status !== 'current',
      )
    )
      blockers.push(
        '이미 저장한 결과의 현재 판본을 확인할 수 없거나 변경되었습니다. 이전 단계를 다시 저장하지 않습니다.',
      );
    if (
      job.lease_status === 'active' &&
      !['failed', 'stopped'].includes(job.reported_status ?? '')
    )
      blockers.push(
        '유효한 실행 사용권이 있습니다. 현재 실행 종료 또는 만료를 확인해 주세요.',
      );
    if (this.#running.has(runKey(context, job.job_id)))
      blockers.push(
        '이 앱에서 실행 중인 분석을 먼저 중단하거나 완료해 주세요.',
      );
    const profile =
      job.analysis_basis_ref?.profile.profile_id ?? job.actor.profile_id;
    if (profile !== context.selection.profile)
      blockers.push(
        '이전 조회 기준으로 시작한 작업입니다. 원래 기록을 보존하고 현재 작업 공간에서 새 작업을 시작해 주세요.',
      );
    if (job.targets.length !== 1)
      blockers.push('현재 개인 실행기는 문서별 단일 대상 작업을 지원합니다.');
    if (
      job.outputs.includes('wiki') &&
      job.registration?.mode !== 'preserve' &&
      job.source_ref.size_bytes > 4 * 1024 * 1024
    )
      blockers.push('현재 개인 실행기는 UTF-8 원본 4 MiB까지 지원합니다.');
    const preparationBlockers = new Set([
      'fixed_input_bundle_required',
      'input_revalidation_required',
      'personal_ai_execution_required',
    ]);
    for (const blocker of job.blockers)
      if (!preparationBlockers.has(blocker))
        blockers.push(`서버 준비 조건: ${blocker}`);
    if (job.legacy_rebase_required)
      blockers.push(
        '기존 작업의 고정 입력 기준을 명시적으로 다시 준비해야 합니다.',
      );
    return blockers;
  }

  /** 새 작업을 만들지 않고 현재 기준·부분 결과·로컬 환경만 확인합니다. */
  async inspectExecution(
    request: AnalysisReadRequest,
  ): Promise<AnalysisExecutionInspectionResult> {
    const context = await this.#connection.analysisContext(
      request.connectionId,
      true,
    );
    if ('ok' in context) return context;
    const detail = await this.#detail(context, request.jobId);
    if (!detail.ok) return detail;
    const blockers = this.#executionBlockers(detail.data, context);
    const runtime = await this.#runtime();
    if ('ok' in runtime) blockers.push(runtime.error.message);
    if (!this.#connection.isAnalysisCurrent(context)) return changed();
    return {
      ok: true,
      data: {
        detail: detail.data,
        mode: blockers.length
          ? null
          : detail.data.job.state === 'awaiting_cli'
            ? 'start'
            : 'resume',
        blockers,
        checkedAt: new Date().toISOString(),
      },
    };
  }

  /** 사용자가 확인한 작업 판본을 그대로 CLI claim까지 전달하며 중복 job을 만들지 않습니다. */
  async execute(
    request: AnalysisExecuteRequest,
    expectedContext?: AnalysisContext,
  ): Promise<AnalysisDetailResult> {
    const finish = this.#starts.begin(
      JSON.stringify([request.connectionId, request.jobId]),
    );
    if (!finish)
      return apiFailure(
        'analysis_busy',
        '이 앱의 기존 분석 실행을 먼저 확인해 주세요.',
      );
    const epoch = this.#epoch;
    try {
      const context = await this.#connection.analysisContext(
        request.connectionId,
        true,
      );
      if ('ok' in context) return context;
      if (
        expectedContext &&
        !this.#connection.isAnalysisCurrent(expectedContext)
      )
        return changed();
      const detail = await this.#detail(context, request.jobId);
      if (!detail.ok) return detail;
      if (detail.data.job.job_revision !== request.expectedJobRevision)
        return apiFailure(
          'conflict',
          '확인한 뒤 작업 기준이 바뀌었습니다. 최신 상태를 다시 확인한 후 명시적으로 실행해 주세요.',
        );
      const mode =
        detail.data.job.state === 'awaiting_cli' ? 'start' : 'resume';
      if (mode !== request.mode)
        return apiFailure(
          'conflict',
          '작업의 실행 상태가 변경되었습니다. 최신 기준을 다시 확인해 주세요.',
        );
      const blockers = this.#executionBlockers(detail.data, context);
      if (blockers.length)
        return apiFailure('analysis_execution_blocked', blockers.join(' '));
      const runtime = await this.#runtime();
      if ('ok' in runtime) return runtime;
      const denied = await this.#executionGuard?.(
        context,
        detail.data.job,
        request.executionClaimId,
      );
      if (denied) return denied;
      await this.#spawn(
        context,
        detail.data.job,
        runtime.python,
        runtime.root,
        mode === 'resume',
        epoch,
        request.executionClaimId,
      );
      return this.#detail(context, request.jobId);
    } catch {
      return apiFailure(
        'analysis_start_failed',
        '기존 작업 실행을 확인하지 못했습니다. 작업과 저장 영수증을 다시 조회해 주세요. 자동 재실행하지 않았습니다.',
      );
    } finally {
      finish();
    }
  }

  /** 이 앱의 프로세스만 중단하고 서버 작업과 저장 결과는 재개 가능한 상태로 보존합니다. */
  async stopLocal(request: AnalysisReadRequest): Promise<AnalysisDetailResult> {
    const context = await this.#connection.analysisContext(
      request.connectionId,
    );
    if ('ok' in context) return context;
    if (!this.#running.has(runKey(context, request.jobId)))
      return apiFailure(
        'local_execution_missing',
        '이 앱에서 실행 중인 해당 작업이 없습니다. 서버 상태를 확인해 주세요.',
      );
    await this.#stopOne(runKey(context, request.jobId));
    return this.#detail(context, request.jobId);
  }

  /** 현재 범위의 요청만 복원합니다. 구버전의 단일 키도 본문 ID가 같을 때만 사용합니다. */
  async #restoreCreation(
    context: AnalysisContext,
    requestId?: string,
  ): Promise<Creation | null> {
    const entries = await readProcessJournal(
      this.#recovery,
      context,
      'pending-analysis',
    );
    const keys = requestId
      ? [creationKey(requestId), 'creation']
      : ['creation'];
    for (const key of keys) {
      const journal = entries.find(
        (entry: RecoveryEntry): boolean => entry.key === key,
      );
      const pendingId = journal
        ? z.object({ requestId: identifier }).parse(JSON.parse(journal.payload))
            .requestId
        : this.#localCreations.get(runKey(context, key));
      if (!pendingId) continue;
      if (requestId && pendingId !== requestId) return null;
      return { key, requestId: pendingId, journal: journal ?? null };
    }
    return null;
  }

  /** 확인한 접수만 해당 판본에서 제거하고 다른 문서의 미확인 기록은 유지합니다. */
  async #removeCreation(
    context: AnalysisContext,
    creation: Creation,
  ): Promise<void> {
    if (creation.journal)
      return removeProcessJournal(this.#recovery, context, creation.journal);
    const key = runKey(context, creation.key);
    if (this.#localCreations.get(key) === creation.requestId)
      this.#localCreations.delete(key);
  }

  /** 명시된 원본·단일 문서로 한 번 접수한 뒤 기존 개인 AI 어댑터를 실행합니다. */
  async start(
    request: AnalysisStartRequest,
    retryConfirmedMissingRegistration: boolean = false,
    expectedContext?: AnalysisContext,
  ): Promise<AnalysisDetailResult> {
    const finish = this.#starts.begin(
      creationKey(request.registration?.requestId),
    );
    if (!finish)
      return apiFailure(
        'analysis_busy',
        '이 앱에서 이미 분석을 실행하고 있습니다. 기존 작업을 먼저 확인해 주세요.',
      );
    const epoch = this.#epoch;
    // 여러 문서를 함께 등록하면 접수가 겹치므로 거절하지 않고 차례로 처리합니다.
    const before = this.#registering;
    let release = (): void => {};
    this.#registering = new Promise<void>((resolve: () => void): void => {
      release = resolve;
    });
    try {
      await before;
      if (epoch !== this.#epoch) return changed();
      const context = await this.#connection.analysisContext(
        request.connectionId,
        true,
      );
      if ('ok' in context) return context;
      if (
        expectedContext &&
        !this.#connection.isAnalysisCurrent(expectedContext)
      )
        return changed();
      if (
        request.registration &&
        context.active.workspaces.find(
          (workspace: WorkspaceMembership): boolean =>
            workspace.id === context.selection.tenant,
        )?.defaultProfile !== context.selection.profile
      )
        return apiFailure(
          'registration_profile_mismatch',
          '작업 공간의 기본 조회 설정이 변경되었습니다. 설정에서 작업 공간을 다시 적용한 뒤 진행해 주세요.',
        );
      const previous = await this.#restoreCreation(
        context,
        request.registration?.requestId,
      );
      let created: z.infer<typeof createdSchema>;
      if (previous) {
        const recovered = await this.#api(
          context,
          `requests/${previous.requestId}`,
        );
        if (!recovered.ok) {
          const saved = previous.journal
            ? z
                .object({
                  registrationPayload: z
                    .record(z.string(), z.unknown())
                    .optional(),
                })
                .parse(JSON.parse(previous.journal.payload))
            : null;
          // 승인 흐름에서 명시적으로 계속할 때만 최초 본문·ID로 재전송합니다.
          if (
            !retryConfirmedMissingRegistration ||
            recovered.error.status !== 404 ||
            previous.requestId !== request.registration?.requestId ||
            !saved?.registrationPayload ||
            JSON.stringify(saved.registrationPayload) !==
              JSON.stringify(registrationPayload(request))
          )
            return apiFailure(
              'creation_unconfirmed',
              '분석 접수 결과를 확인하지 못했습니다. 기존 요청의 저장 여부를 다시 확인해 주세요.',
            );
        } else {
          created = createdSchema.parse(recovered.value);
          // 이전 클릭의 접수 확인은 조회에서 끝냅니다. 새로운 분석이나 자동 재실행을 만들지 않습니다.
          if (
            created.request_id !== previous.requestId ||
            created.state !== 'complete'
          )
            return apiFailure(
              'creation_unconfirmed',
              '같은 분석 접수의 영수증을 아직 확인하지 못했습니다.',
            );
          const detail = await this.#detail(context, created.job_id);
          if (detail.ok) await this.#removeCreation(context, previous);
          return detail;
        }
      }
      const runtime = request.registration ? null : await this.#runtime();
      if (runtime && 'ok' in runtime) return runtime;
      const requestId =
        request.registration?.requestId ?? randomUUID().replaceAll('-', '');
      // 명시 재시도는 이전 기록을 먼저 지우지 않고 같은 키와 판본으로 갱신합니다.
      const key = previous?.key ?? creationKey(request.registration?.requestId);
      await this.#tasks?.prepareAnalysis(context, request);
      let journal: RecoveryEntry | null;
      try {
        journal = await writeProcessJournal(
          this.#recovery,
          context,
          'pending-analysis',
          key,
          {
            requestId,
            sourceId: request.sourceId,
            sourceVersion: request.sourceVersion,
            sourceSha256: request.sourceSha256,
            registrationRevision: request.registrationRevision,
            ...(request.registration
              ? { registrationPayload: registrationPayload(request) }
              : {}),
          },
          previous?.journal?.revision,
        );
      } catch (error: unknown) {
        if (request.taskId)
          await this.#tasks?.rejectAnalysis(
            context,
            request.taskId,
            'local_capture_failed',
          );
        throw error;
      }
      if (!this.#connection.isAnalysisCurrent(context)) return changed();
      if (!journal) this.#localCreations.set(runKey(context, key), requestId);
      const creation = { key, requestId, journal };
      const response = await this.#api(
        context,
        request.registration ? 'analysis-jobs/registrations' : 'analysis-jobs',
        registrationPayload(request) ?? {
          request_id: requestId,
          source_id: request.sourceId,
          source_version: request.sourceVersion,
          source_sha256: request.sourceSha256,
          expected_registration_revision: request.registrationRevision,
          targets: [request.targetDocument],
          outputs: request.outputs,
        },
      );
      if (!response.ok) {
        // 명확한 거부만 새 접수를 허용합니다. 전송 오류/5xx는 같은 request_id를 보존합니다.
        if (
          response.error.status !== undefined &&
          response.error.status >= 400 &&
          response.error.status < 500
        ) {
          await this.#removeCreation(context, creation);
          if (request.taskId)
            await this.#tasks?.rejectAnalysis(
              context,
              request.taskId,
              response.error.code,
            );
        }
        return response;
      }
      created = createdSchema.parse(response.value);
      if (created.request_id !== requestId) throw new Error('invalid_response');
      const detail = await this.#detail(context, created.job_id);
      if (created.state === 'complete' && detail.ok) {
        await this.#removeCreation(context, creation);
      }
      if (!detail.ok || created.state !== 'complete' || !runtime) return detail;
      if (detail.data.job.source_ref.size_bytes > 4 * 1024 * 1024)
        return apiFailure(
          'source_too_large',
          '현재 개인 AI 실행은 UTF-8 원본 4 MiB까지 지원합니다. 접수된 작업은 목록에 보존됩니다.',
        );
      await this.#spawn(
        context,
        detail.data.job,
        runtime.python,
        runtime.root,
        false,
        epoch,
      );
      return this.#detail(context, created.job_id);
    } catch {
      return apiFailure(
        'analysis_start_failed',
        '분석을 시작하지 못했습니다. 작업 목록과 서버 저장 상태를 먼저 확인해 주세요.',
      );
    } finally {
      release();
      finish();
    }
  }

  /** 로컬 경로·토큰은 main이 정합니다. 출력 원문은 화면에 보내지 않고 고정 코드만 읽습니다. */
  async #spawn(
    context: AnalysisContext,
    job: AnalysisJob,
    python: string,
    projectRoot: string,
    reclaim: boolean = false,
    epoch: number = this.#epoch,
    executionClaimId?: string,
  ): Promise<void> {
    const stateKey = runKey(context, job.job_id);
    // 웹 시험은 별도 임시 경로를 주입하고 데스크톱 기본 경로는 그대로 사용합니다.
    const privateRoot =
      this.#privateRoot ??
      join((await import('electron')).app.getPath('userData'), 'analysis');
    const runtime = { projectRoot, python };
    const execution = await createPrivateExecution(
      runtime,
      privateRoot,
      context.token,
    );
    let child: ChildProcess;
    try {
      const ai = await personalAi('analysis');
      if (epoch !== this.#epoch || !this.#connection.isAnalysisCurrent(context))
        throw new Error('connection_changed');
      const args = [
        '-B',
        '-m',
        'tools.analysis_cli',
        '--server',
        serverBase(context),
        '--tenant',
        context.selection.tenant,
        '--job-id',
        job.job_id,
        '--expected-job-revision',
        job.job_revision,
        ...(executionClaimId ? ['--execution-claim-id', executionClaimId] : []),
        ...(reclaim ? ['--reclaim'] : []),
        '--token-file',
        execution.tokenFile,
        '--work-dir',
        execution.workDirectory,
        '--session-registry',
        join(dirname(privateRoot), 'ai-session-refs'),
        // 끝난 추출 묶음을 실행 폴더 밖에 두어 다시 시작할 때 재사용합니다(D-190).
        '--part-cache',
        join(dirname(privateRoot), 'analysis-part-cache'),
        '--profile',
        context.selection.profile,
        '--run-ai',
        ...aiArguments(ai),
      ];
      child = spawnPersonalProcess(runtime, args);
    } catch {
      await execution.cleanupAuth();
      throw new Error('spawn_failed');
    }
    this.#local.set(stateKey, {
      status: 'running',
      message:
        '개인 AI가 분석 중입니다. 저장 완료 여부는 서버 영수증으로 확인합니다.',
    });
    const running: Running = {
      child,
      context,
      jobId: job.job_id,
      stopping: false,
      activity: {
        kind: 'analysis',
        id: job.job_id,
        connectionId: context.active.connectionId,
        status: 'running',
        startedAt: new Date().toISOString(),
        document: job.targets[0]?.document,
        title: job.registration?.title.slice(0, 200),
        activityPhase: job.active_input_ref?.stage,
      },
      closed: Promise.resolve(),
    };
    let succeeded = false;
    running.closed = observePersonalProcess(child, {
      onError: (): void => {
        this.#local.set(stateKey, {
          status: 'failed',
          message:
            'Python 분석 실행기를 열 수 없습니다. 실행 환경을 확인해 주세요.',
        });
      },
      onClose: (code: number | null, stderr: string): void => {
        succeeded = code === 0;
        const local = this.#local.get(stateKey);
        if (local?.status === 'running') {
          let failureCode: AnalysisLocal['failureCode'];
          let message =
            code === 0
              ? '로컬 실행이 끝났습니다. 서버 저장 결과를 확인해 주세요.'
              : '로컬 분석이 중단되었습니다. 이미 저장된 결과와 실패 단계를 확인해 주세요.';
          try {
            const failure = z
              .object({
                ok: z.literal(false),
                error: z.object({ code: z.string() }),
              })
              .parse(JSON.parse(stderr));
            const inputLimit = analysisInputLimitCodeSchema.safeParse(
              failure.error.code,
            );
            if (inputLimit.success) {
              failureCode = inputLimit.data;
              message = analysisInputLimitMessage;
            } else if (failure.error.code === 'segmented_review_incomplete') {
              message =
                '일부 내용의 관계를 확인하지 못해 분석을 마치지 못했습니다. 저장한 Wiki 본문은 보존했습니다. 분석을 다시 시작하면 확인되지 않은 결과를 새로 검토합니다.';
            } else if (
              [
                'segmented_source_limit',
                'segmented_context_limit',
                'segmented_diagnostic_limit',
                'segmented_artifact_limit',
              ].includes(failure.error.code)
            ) {
              message =
                '문서를 나누어 처리했지만 전체 입력이나 결과가 현재 분석 한도를 넘었습니다. 저장한 본문과 처리 기록은 보존했습니다. 원본과 함께 선택한 참고 문서의 범위를 확인해 주세요.';
            } else if (
              failure.error.code === 'segmented_semantic_check_unavailable'
            ) {
              message =
                '큰 문서의 구간 분석에서는 별도 의미 검사 옵션을 아직 지원하지 않습니다. 본문은 보존했으며 분석 설정을 확인해야 합니다.';
            } else if (failure.error.code === 'segmented_retry_limit') {
              message =
                '같은 문서의 분석 재시도 한도에 도달했습니다. 본문과 이전 처리 기록은 보존했습니다. 원본과 분석 결과를 확인해 주세요.';
            } else if (
              [
                'ai_cli_not_found',
                'ai_cli_unavailable',
                'ai_preflight_failed',
              ].includes(failure.error.code)
            )
              message =
                '선택한 개인 AI CLI를 찾거나 실행할 수 없습니다. 설치 경로와 로그인 상태를 확인해 주세요.';
            else if (isAiRuntimePreparationFailure(failure.error.code))
              message =
                '개인 AI CLI 설치·로그인 문제가 아니라 이 PC에서 실행을 준비하는 단계(프로세스·작업 폴더 보호)에서 멈췄습니다. 이미 저장된 결과와 실패 단계를 확인해 주세요.';
            else if (
              [
                'analysis_job_changed',
                'job_conflict',
                'analysis_basis_changed',
                'input_basis_changed',
                'plan_context_changed',
                'plan_profile_changed',
                'analysis_saved_output_changed',
              ].includes(failure.error.code)
            )
              message =
                '작업·입력 기준이 변경되어 실행을 멈췄습니다. 저장 결과를 보존했으며 최신 기준을 다시 확인해야 합니다.';
            else if (
              [
                'analysis_result_unconfirmed',
                'analysis_resume_unconfirmed',
              ].includes(failure.error.code)
            )
              message =
                '이전 단계의 저장 영수증을 확정할 수 없어 실행을 멈췄습니다. 결과를 먼저 확인해 주세요.';
            else if (failure.error.code === 'ai_rate_limited')
              message =
                'AI 사용 한도에 도달해 멈췄습니다. 끝난 부분은 보관했습니다. 사용량이 회복된 뒤 다시 시작하면 이어서 진행합니다.';
            else if (failure.error.code === 'ai_timeout')
              message =
                '개인 AI 응답 시간이 초과되었습니다. 서버에 먼저 저장된 결과를 확인해 주세요.';
            else if (
              ['ai_login_or_execution_failed', 'ai_cli_incompatible'].includes(
                failure.error.code,
              )
            )
              message =
                '선택한 개인 AI의 로그인 또는 실행 준비를 확인해 주세요. 저장된 결과는 서버 조회로 확인할 수 있습니다.';
          } catch {
            /* 원격 오류 문구나 로컬 경로는 공개하지 않습니다. */
          }
          this.#local.set(stateKey, {
            status: code === 0 ? 'completed' : 'failed',
            message,
            failureCode,
          });
        }
      },
      cleanup: (): Promise<void> => execution.cleanupAuth(),
      onCleanupError: (): void => {
        this.#local.set(stateKey, {
          status: this.#local.get(stateKey)?.status ?? 'failed',
          message:
            '실행은 종료되었지만 임시 인증 파일을 정리하지 못했습니다. 앱의 로컬 저장소를 확인해 주세요.',
        });
      },
      onFinished: (): void => {
        if (this.#running.get(stateKey) === running)
          this.#running.delete(stateKey);
        if (succeeded && !running.stopping) this.#saved?.(context);
      },
    });
    this.#running.set(stateKey, running);
  }

  /** 서버의 현재 CAS로 취소합니다. 서버 취소 실패와 로컬 중단을 구분하며 결과는 보존합니다. */
  async cancel(request: AnalysisCancelRequest): Promise<AnalysisDetailResult> {
    const context = await this.#connection.analysisContext(
      request.connectionId,
      true,
    );
    if ('ok' in context) return context;
    const result = await this.#api(
      context,
      `analysis-jobs/${request.jobId}/cancel`,
      {
        expected_job_revision: request.expectedJobRevision,
        reason: 'Electron에서 사용자가 분석 중단을 요청함',
      },
    );
    if (!result.ok) return result;
    await this.#stopOne(runKey(context, request.jobId));
    return this.#detail(context, request.jobId);
  }
}
