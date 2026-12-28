import { matchesExpectedScope } from './readApi';
import { ExecutionStarts } from './ExecutionStarts';
import type { AiActivity } from '@contracts/aiSessions.contract';
import { aiArguments, personalAi } from './personalAi';
import type { PersonalAi } from './personalAi';
import { access } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { ChildProcess } from 'node:child_process';
import { z } from 'zod';
import {
  sameSentenceTarget,
  sentenceTargetSchema,
} from '@contracts/analysisProposals.contract';
import {
  proposalExecutionStartSchema,
  proposalExecutionReadSchema,
} from '@contracts/proposalExecution.contract';
import type {
  ProposalExecutionStart,
  ProposalExecutionRead,
  ProposalExecutionCancel,
  ProposalExecutionResult,
  ProposalExecutionLocal,
} from '@contracts/proposalExecution.contract';
import type { ConnectionService, AnalysisContext } from './ConnectionService';
import type { AnalysisProposalsApi } from './AnalysisProposalsApi';
import type { RecoveryService } from './RecoveryService';
import type { RecoveryEntry } from '@contracts/recovery.contract';
import {
  createPrivateExecution,
  spawnPersonalProcess,
  personalRuntimePaths,
  observePersonalProcess,
  stopPersonalProcess,
  runningActivities,
} from './personalProcess';

export type ProposalRuntime = {
  projectRoot: string;
  python: string;
  ai: PersonalAi;
  privateRoot: string;
};
type ProposalConnection = Pick<
  ConnectionService,
  'analysisContext' | 'isAnalysisCurrent' | 'onScopeChanged'
>;
type ProposalRecovery = Pick<RecoveryService, 'capture'> &
  Partial<Pick<RecoveryService, 'readContext' | 'removeContext'>>;
type Running = {
  child: ChildProcess;
  closed: Promise<void>;
  confirmedRevision?: string;
  key: string;
  stopping: boolean;
  activity: AiActivity;
  context: AnalysisContext;
};
const id = z.string().regex(/^[a-f0-9]{32}$/);
const revision = z.string().regex(/^[a-f0-9]{64}$/);
const executionSchema = z.object({
  proposal_id: id,
  execution_id: id,
  request_id: id.optional(),
  job_id: id.nullable().optional(),
  job_revision: revision.nullable().optional(),
  canonical_changed: z.literal(false),
  state: z.string(),
  sentence_target: sentenceTargetSchema.optional(),
  sentence_sha256: revision.optional(),
});
const pendingSchema = z.object({
  kind: z.literal('proposal-execution'),
  request: proposalExecutionStartSchema,
});

/** 공유 저장소에서 현재 범위의 제안과 실행 ID가 일치하는 기록만 복원합니다. */
function pendingExecution(
  entry: RecoveryEntry,
  context: AnalysisContext,
): ProposalExecutionRead | null {
  if (entry.kind !== 'pending-analysis' || !entry.key.startsWith('proposal-'))
    return null;
  const parsed = pendingSchema.safeParse(JSON.parse(entry.payload));
  if (!parsed.success) return null;
  const request = parsed.data.request;
  if (
    entry.key !== `proposal-${request.requestId}` ||
    !matchesExpectedScope(request.expectedScope, context)
  )
    return null;
  return {
    connectionId: context.active.connectionId,
    expectedScope: request.expectedScope,
    proposalId: request.proposalId,
    executionId: request.requestId,
  };
}

/** 실행 경로는 renderer 입력 대신 설치된 개인 실행기 설정에서만 선택합니다. */
async function defaultRuntime(): Promise<ProposalRuntime> {
  const { app } = await import('electron');
  const { projectRoot, python } = personalRuntimePaths();
  const ai = await personalAi('proposal');
  await access(python);
  await access(join(projectRoot, 'tools/proposal_cli.py'));
  return {
    projectRoot,
    python,
    ai,
    privateRoot: join(app.getPath('userData'), 'proposals'),
  };
}
/** 로컬 표시를 실행·연결·현재 권한 범위로 분리합니다. */
function keyFor(request: ProposalExecutionRead): string {
  return JSON.stringify([
    request.connectionId,
    request.expectedScope,
    request.proposalId,
    request.executionId,
  ]);
}
/** 저장 여부는 서버 영수증에서만 확인하며 로컬 기본값에 성공을 넣지 않습니다. */
export function idleProposalLocal(): ProposalExecutionLocal {
  return {
    status: 'idle',
    phase: 'not_started',
    errorCode: null,
    requestId: null,
    preview: '',
    previewTruncated: false,
    cleanupWarning: false,
  };
}
/** 안전한 고정 오류만 반환하고 CLI stderr·인증정보를 노출하지 않습니다. */
function failure(
  code: string,
  message: string,
  executionId?: string,
): ProposalExecutionResult {
  return {
    ok: false,
    error: { code, message, ...(executionId ? { executionId } : {}) },
  };
}
/** 허용된 진행 상태만 표시하며 CLI의 saved 보고는 서버 저장 근거로 쓰지 않습니다. */
export function applyProposalCliEvent(
  local: ProposalExecutionLocal,
  value: unknown,
  executionId: string,
): ProposalExecutionLocal {
  const event = z
    .object({
      protocol: z.literal('proposal-cli-v1'),
      type: z.enum(['progress', 'candidate_preview', 'result']),
      execution_id: id.nullish(),
      phase: z
        .string()
        .regex(/^[a-z0-9_:-]{1,128}$/)
        .optional(),
      request_id: id.nullish(),
      status: z
        .string()
        .regex(/^[a-z0-9_]{1,128}$/)
        .optional(),
      truncated: z.boolean().optional(),
      error: z
        .object({ code: z.string().regex(/^[a-z0-9_]{1,128}$/) })
        .nullable()
        .optional(),
      text: z.string().optional(),
      error_code: z
        .string()
        .regex(/^[a-z0-9_]{1,128}$/)
        .optional(),
    })
    .safeParse(value);
  if (
    !event.success ||
    (event.data.execution_id && event.data.execution_id !== executionId)
  )
    return local;
  const data = event.data;
  const preview =
    data.type === 'candidate_preview' && data.text ? data.text : local.preview;
  return {
    ...local,
    phase: data.phase ?? data.status ?? local.phase,
    requestId: data.request_id ?? local.requestId,
    errorCode: data.error_code ?? data.error?.code ?? local.errorCode,
    preview: preview.slice(0, 65536),
    previewTruncated:
      local.previewTruncated || !!data.truncated || preview.length > 65536,
  };
}
/** 후보 전용 실행을 접수하고 개인 CLI의 수명과 실제 서버 기록을 각각 관리합니다. */
export class ProposalExecutionService {
  #connection: ProposalConnection;
  #api: Pick<AnalysisProposalsApi, 'execute'>;
  #runtime: () => Promise<ProposalRuntime>;
  #recovery: ProposalRecovery | undefined;
  #journalRevisions = new Map<string, string>();
  #local = new Map<string, ProposalExecutionLocal>();
  #running = new Map<string, Running>();
  #starts = new ExecutionStarts();
  #epoch = 0;
  constructor(
    connection: ProposalConnection,
    proposals: Pick<AnalysisProposalsApi, 'execute'>,
    runtime: () => Promise<ProposalRuntime> = defaultRuntime,
    recovery?: ProposalRecovery,
  ) {
    this.#connection = connection;
    this.#api = proposals;
    this.#runtime = runtime;
    this.#recovery = recovery;
    connection.onScopeChanged((): void => {
      void this.shutdown();
      this.#local.clear();
      this.#journalRevisions.clear();
    });
  }
  /** 현재 인증과 UI가 읽은 범위를 다시 확인합니다. */
  async #context(
    request: ProposalExecutionRead | ProposalExecutionStart,
  ): Promise<AnalysisContext | ProposalExecutionResult> {
    const context = await this.#connection.analysisContext(
      request.connectionId,
    );
    if ('ok' in context) return context;
    if (!matchesExpectedScope(request.expectedScope, context))
      return failure(
        'scope_changed',
        '연결 또는 작업 공간의 조회 설정이 바뀌었습니다. 이전 기록을 보존하고 현재 작업 공간에서 다시 확인해 주세요.',
      );
    return context;
  }
  /** 저장 공간이 찬 경우 과거 실행을 조회해 확정된 기록 한 건만 비웁니다. */
  async #recoverSpace(context: AnalysisContext): Promise<boolean> {
    const pending = await this.#recovery?.readContext?.(
      context,
      'pending-analysis',
    );
    if (!pending?.ok || !this.#recovery?.removeContext) return false;
    for (const entry of pending.data.entries) {
      if (!this.#connection.isAnalysisCurrent(context)) break;
      const request = pendingExecution(entry, context);
      if (!request) continue;
      const key = keyFor(request);
      if (this.#running.has(key)) continue;
      if (!this.#journalRevisions.has(key))
        this.#journalRevisions.set(key, entry.revision);
      const result = await this.read(request);
      if (result.ok && !this.#journalRevisions.has(key)) return true;
      if (!result.ok && result.error.status !== 404) break;
    }
    return false;
  }

  /** 재시작 뒤 동일 제안·실행의 판본을 서버 조회 전에 고정합니다. */
  async #journalRevision(
    context: AnalysisContext,
    request: ProposalExecutionRead,
  ): Promise<string | undefined> {
    const key = keyFor(request);
    const captured = this.#journalRevisions.get(key);
    if (captured || !this.#recovery?.readContext) return captured;
    const pending = await this.#recovery.readContext(
      context,
      'pending-analysis',
    );
    if (!pending.ok) throw new Error('recovery_unavailable');
    const entry = pending.data.entries.find(
      (item: RecoveryEntry): boolean =>
        item.key === `proposal-${request.executionId}`,
    );
    if (
      entry &&
      pendingExecution(entry, context)?.proposalId === request.proposalId
    )
      return entry.revision;
    return undefined;
  }

  /** 접수 거절 또는 서버 결과와 로컬 종료가 확인된 실행의 관측 판본만 정리합니다. */
  async #removeJournal(
    context: AnalysisContext,
    key: string,
    executionId: string,
    revision: string,
  ): Promise<boolean> {
    // 지우지 못하면 false를 돌려주고 기록은 다음 확인 때 다시 정리합니다.
    const removed = await this.#recovery
      ?.removeContext?.(
        context,
        'pending-analysis',
        `proposal-${executionId}`,
        revision,
      )
      .catch((): null => null);
    if (!removed?.ok) return false;
    if (this.#journalRevisions.get(key) === revision)
      this.#journalRevisions.delete(key);
    return !removed.data.cleanupWarningCount;
  }

  /** 읽기만으로 종료 후 실행과 후보 영수증을 재발견합니다. */
  async read(value: ProposalExecutionRead): Promise<ProposalExecutionResult> {
    const parsed = proposalExecutionReadSchema.safeParse(value);
    if (!parsed.success)
      return failure('invalid_request', '추출 결과·실행 ID를 확인해 주세요.');
    const request = parsed.data;
    const context = await this.#context(request);
    if ('ok' in context) return context;
    // 기기 기록은 정리에만 쓰므로 읽지 못해도 서버 상태 조회는 계속합니다.
    const journal = await this.#journalRevision(context, request).catch(
      (): null => null,
    );
    const result = await this.#api.execute({
      connectionId: request.connectionId,
      expectedScope: request.expectedScope,
      operation: 'execution-read',
      input: {
        proposal_id: request.proposalId,
        execution_id: request.executionId,
      },
    });
    if (!result.ok)
      return {
        ok: false,
        error: { ...result.error, executionId: request.executionId },
      };
    const receipt = executionSchema.safeParse(result.data);
    if (
      !receipt.success ||
      receipt.data.proposal_id !== request.proposalId ||
      receipt.data.execution_id !== request.executionId ||
      (receipt.data.request_id &&
        receipt.data.request_id !== request.executionId) ||
      !this.#connection.isAnalysisCurrent(context)
    )
      return failure(
        'invalid_response',
        '실행 기록의 식별·권한 범위를 확인하지 못했습니다.',
        request.executionId,
      );
    let local = this.#local.get(keyFor(request)) ?? idleProposalLocal();
    let server = result.data;
    if (local.requestId) {
      const receiptResult = await this.#api.execute({
        connectionId: request.connectionId,
        expectedScope: request.expectedScope,
        operation: 'receipt',
        input: { proposal_id: request.proposalId, request_id: local.requestId },
      });
      if (
        receiptResult.ok &&
        receiptResult.data.proposal_id === request.proposalId &&
        receiptResult.data.execution_id === request.executionId &&
        receiptResult.data.request_id === local.requestId &&
        receiptResult.data.canonical_changed === false
      )
        server = { ...server, latest_candidate_receipt: receiptResult.data };
      if (!this.#connection.isAnalysisCurrent(context))
        return failure(
          'scope_changed',
          '연결 범위가 바뀌어 실행 결과를 숨겼습니다.',
          request.executionId,
        );
    }
    if (
      ['candidate_ready', 'cancelled'].includes(receipt.data.state) &&
      journal !== undefined &&
      this.#recovery?.removeContext
    ) {
      const key = keyFor(request);
      const running = this.#running.get(key);
      if (running && journal) running.confirmedRevision = journal;
      else if (
        !journal ||
        !(await this.#removeJournal(context, key, request.executionId, journal))
      )
        local = { ...local, cleanupWarning: true };
      if (!this.#connection.isAnalysisCurrent(context))
        return failure(
          'scope_changed',
          '연결 범위가 바뀌어 실행 결과를 숨겼습니다.',
          request.executionId,
        );
    }
    return {
      ok: true,
      data: {
        proposalId: request.proposalId,
        executionId: request.executionId,
        server,
        local,
      },
    };
  }
  /** 요청 ID를 보호 저장한 뒤 서버 접수와 개인 AI 실행을 각각 한 번 수행합니다. */
  async start(value: ProposalExecutionStart): Promise<ProposalExecutionResult> {
    const parsed = proposalExecutionStartSchema.safeParse(value);
    if (!parsed.success)
      return failure('invalid_request', '현재 추출 결과 기준을 확인해 주세요.');
    const request = parsed.data;
    const startKey = keyFor({ ...request, executionId: request.requestId });
    const finish = this.#running.has(startKey)
      ? null
      : this.#starts.begin(startKey);
    if (!finish)
      return failure(
        'execution_busy',
        '개인 추출 결과을 실행 중입니다. 현재 실행을 확인해 주세요.',
      );
    const epoch = this.#epoch;
    let attempted = false;
    try {
      const context = await this.#context(request);
      if ('ok' in context) return context;
      const runtime = await this.#runtime();
      if (!this.#recovery)
        return failure(
          'recovery_unavailable',
          '종료 후 요청을 확인할 보호 저장을 먼저 연결해 주세요. AI를 시작하지 않았습니다.',
        );
      const recovery = this.#recovery;
      const journalKey = `proposal-${request.requestId}`;
      const capture = (): ReturnType<RecoveryService['capture']> =>
        recovery.capture(
          context,
          'pending-analysis',
          journalKey,
          JSON.stringify({ kind: 'proposal-execution', request }),
          null,
        );
      let journal = await capture();
      if (
        !journal.ok &&
        journal.error.code === 'recovery_too_large' &&
        (await this.#recoverSpace(context))
      )
        journal = await capture();
      if (!journal.ok) return journal;
      const entry = journal.data.entries.find(
        (item: RecoveryEntry): boolean =>
          item.kind === 'pending-analysis' && item.key === journalKey,
      );
      if (entry) this.#journalRevisions.set(startKey, entry.revision);
      attempted = true;
      const result = await this.#api.execute({
        connectionId: request.connectionId,
        expectedScope: request.expectedScope,
        operation: 'execution-create',
        input: {
          proposal_id: request.proposalId,
          request_id: request.requestId,
          expected_state_revision: request.expectedStateRevision,
          candidate_revision: request.candidateRevision,
          ...(request.sentence
            ? {
                sentence_target: request.sentence.target,
                reason: request.sentence.reason || '선택한 문장만 다시 추출',
              }
            : {
                reason:
                  '사용자가 현재 고정 원문·규약으로 새 AI 후보 생성을 명시 요청함',
              }),
        },
      });
      if (!result.ok) {
        const rejected =
          (result.error.status === 409 &&
            result.error.code === 'proposal_state_changed') ||
          (request.sentence &&
            [400, 403, 422].includes(result.error.status ?? 0));
        if (!rejected)
          return {
            ok: false,
            error: { ...result.error, executionId: request.requestId },
          };
        if (
          entry &&
          !(await this.#removeJournal(
            context,
            startKey,
            request.requestId,
            entry.revision,
          ))
        )
          return {
            ok: false,
            error: {
              ...result.error,
              message: `${result.error.message} 거절된 실행의 보호 기록을 정리하지 못했습니다.`,
            },
          };
        return result;
      }
      const receipt = executionSchema.safeParse(result.data);
      if (
        !receipt.success ||
        receipt.data.proposal_id !== request.proposalId ||
        receipt.data.execution_id !== request.requestId ||
        receipt.data.state !== 'ready'
      )
        return failure(
          'outcome_unknown',
          '실행 접수 상태를 확인해 주세요. AI를 시작하지 않았습니다.',
          request.requestId,
        );
      // 범위를 확인할 수 없거나 다른 문장의 응답으로 전체 추출을 시작하지 않는다.
      const selected = request.sentence?.target;
      const accepted = receipt.data.sentence_target;
      if (
        !sameSentenceTarget(selected, accepted) ||
        !!selected !== !!receipt.data.sentence_sha256
      )
        return failure(
          'outcome_unknown',
          '선택한 문장과 서버의 실행 범위가 달라 AI를 시작하지 않았습니다.',
          request.requestId,
        );
      if (!this.#connection.isAnalysisCurrent(context))
        return failure(
          'scope_changed',
          '연결 범위가 바뀌어 AI를 시작하지 않았습니다.',
          request.requestId,
        );
      await this.#spawn(
        context,
        request,
        runtime,
        epoch,
        receipt.data.sentence_sha256,
      );
      return this.read({
        connectionId: request.connectionId,
        expectedScope: request.expectedScope,
        proposalId: request.proposalId,
        executionId: request.requestId,
      });
    } catch {
      return failure(
        'execution_start_failed',
        '개인 실행기를 시작하지 못했습니다. 설치·보호 저장과 같은 실행 기록을 확인해 주세요.',
        attempted ? request.requestId : undefined,
      );
    } finally {
      finish();
    }
  }
  /** 현재 실행의 서버 CAS 취소와 로컬 프로세스 중단을 각각 확인합니다. */
  async cancel(
    value: ProposalExecutionCancel,
  ): Promise<ProposalExecutionResult> {
    const parsed = proposalExecutionReadSchema.safeParse(value);
    if (!parsed.success)
      return failure('invalid_request', '중단할 실행 ID를 확인해 주세요.');
    const request = parsed.data;
    const detail = await this.read(request);
    if (!detail.ok) {
      await this.#stopOne(keyFor(request));
      return detail;
    }
    const execution = executionSchema.safeParse(detail.data.server);
    if (
      !execution.success ||
      !execution.data.job_id ||
      !execution.data.job_revision
    )
      return failure(
        'outcome_unknown',
        '로컬 실행 중단 뒤 서버 작업을 확인하지 못했습니다. 같은 기록을 조회해 주세요.',
        request.executionId,
      );
    const result = await this.#api.execute({
      connectionId: request.connectionId,
      expectedScope: request.expectedScope,
      operation: 'execution-cancel',
      input: {
        proposal_id: request.proposalId,
        job_id: execution.data.job_id,
        expected_job_revision: execution.data.job_revision,
        reason: '사용자가 추출 결과 AI 실행 중단을 요청함',
      },
    });
    await this.#stopOne(keyFor(request));
    if (!result.ok)
      return {
        ok: false,
        error: { ...result.error, executionId: request.executionId },
      };
    return this.read(request);
  }
  /** 연결 변경·명시 종료는 접수 중인 작업과 모든 프로세스를 정리합니다. */
  async shutdown(): Promise<void> {
    this.#epoch += 1;
    await this.#starts.settled();
    await Promise.all(
      [...this.#running.keys()].map((key: string): Promise<void> =>
        this.#stopOne(key),
      ),
    );
  }

  /** 선택한 추출 결과 실행만 중단합니다. */
  async #stopOne(key: string): Promise<void> {
    const running = this.#running.get(key);
    if (!running) return;
    running.stopping = true;
    const local = this.#local.get(key);
    if (local) this.#local.set(key, { ...local, status: 'stopping' });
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

  /** 접수 중인 작업도 종료 확인에 포함합니다. */
  get activeCount(): number {
    return this.#running.size + this.#starts.size;
  }

  /** 고정 모듈과 인자 배열만 실행하고 제한된 JSONL 이벤트만 읽습니다. */
  async #spawn(
    context: AnalysisContext,
    request: ProposalExecutionStart,
    runtime: ProposalRuntime,
    epoch: number,
    sentenceHash?: string,
  ): Promise<void> {
    const execution = await createPrivateExecution(
      runtime,
      runtime.privateRoot,
      context.token,
    );
    let child: ChildProcess;
    try {
      if (epoch !== this.#epoch || !this.#connection.isAnalysisCurrent(context))
        throw new Error('scope_changed');
      child = spawnPersonalProcess(runtime, [
        '-B',
        '-m',
        'tools.proposal_cli',
        '--server',
        context.active.serverUrl.replace(/\/api\/v1\/$/, ''),
        '--tenant',
        context.selection.tenant,
        '--profile',
        context.selection.profile,
        '--proposal-id',
        request.proposalId,
        '--execution-id',
        request.requestId,
        '--token-file',
        execution.tokenFile,
        '--work-dir',
        execution.workDirectory,
        '--part-cache',
        join(dirname(runtime.privateRoot), 'analysis-part-cache'),
        '--run-ai',
        ...(sentenceHash ? ['--sentence-sha256', sentenceHash] : []),
        ...aiArguments(runtime.ai),
        ...(request.semanticCheck ? ['--semantic-check'] : []),
      ]);
    } catch (error: unknown) {
      await execution.cleanupAuth();
      throw error;
    }
    const key = keyFor({ ...request, executionId: request.requestId });
    this.#local.set(key, {
      ...idleProposalLocal(),
      status: 'running',
      phase: 'starting',
    });
    const running: Running = {
      context,
      child,
      key,
      stopping: false,
      activity: {
        kind: 'proposal',
        id: request.requestId,
        connectionId: request.connectionId,
        status: 'running',
        startedAt: new Date().toISOString(),
        proposalId: request.proposalId,
      },
      closed: Promise.resolve(),
    };
    running.closed = observePersonalProcess(child, {
      onEvent: (value: unknown): void => {
        const local = this.#local.get(key);
        if (!local || !this.#connection.isAnalysisCurrent(context)) return;
        const next = applyProposalCliEvent(local, value, request.requestId);
        this.#local.set(key, {
          ...next,
          preview: next.preview.replaceAll(context.token, '[인증정보 비공개]'),
        });
      },
      onError: (): void => {
        const local = this.#local.get(key);
        if (local)
          this.#local.set(key, {
            ...local,
            status: 'failed',
            errorCode: 'proposal_cli_unavailable',
          });
      },
      onClose: (code: number | null): void => {
        const local = this.#local.get(key);
        if (local)
          this.#local.set(key, {
            ...local,
            status: code === 0 || running.stopping ? 'exited' : 'failed',
          });
      },
      cleanup: async (): Promise<void> => {
        await execution.cleanupAuth();
        if (
          running.confirmedRevision &&
          this.#connection.isAnalysisCurrent(context) &&
          !(await this.#removeJournal(
            context,
            key,
            request.requestId,
            running.confirmedRevision,
          ))
        )
          throw new Error('process_recovery_cleanup_failed');
      },
      onCleanupError: (): void => {
        const latest = this.#local.get(key);
        if (latest) this.#local.set(key, { ...latest, cleanupWarning: true });
      },
      onFinished: (): void => {
        if (this.#running.get(key) === running) this.#running.delete(key);
      },
    });
    this.#running.set(key, running);
  }
}
