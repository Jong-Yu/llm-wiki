import type {
  AnalysisProposalRequest,
  AnalysisProposalResult,
  AnalysisProposalsBridge,
  ProposalRecovery,
} from '@contracts/analysisProposals.contract';
import type { ProposalExecutionBridge } from '@contracts/proposalExecution.contract';
import {
  ProposalExecutionSession,
  proposalExecutionRecoverySchema,
} from './ProposalExecutionSession';
import { ProposalFormDrafts, proposalFormsSchema } from './ProposalFormDrafts';
import { createRecoverySlot } from '@renderer/platform/recovery';
import { notifyReadChange } from '@renderer/shared/lib/readQueries';
import type { RecoverySlot } from '@renderer/platform/recovery';
import { z } from 'zod';
import {
  analysisProposalRequestSchema,
  MAX_MISSING_DECISIONS_PER_REQUEST,
} from '@contracts/analysisProposals.contract';
import type {
  DocumentKnowledge,
  KnowledgeValue,
} from '@contracts/knowledge.contract';
import type { ProposalScope } from '../api/analysisProposal.api';
import { proposalExpectedScope } from '../api/analysisProposal.api';
import {
  confirmedApplication,
  proposalSchema,
  proposalValidationSchema,
} from './analysisProposal.schema';
const decisionBatchSchema = z.object({
  proposalId: z.string(),
  decisionIds: z.array(z.string()),
});
type DecisionBatchRequest = Extract<
  AnalysisProposalRequest,
  { operation: 'decide-many' }
>;
type DecisionItem = DecisionBatchRequest['input']['items'][number];

/** 저장 응답·재조회에서 이 요청의 모든 판단 ID가 원래 관계에 연결됐는지 확인합니다. */
function batchSaved(
  record: ProposalRecord,
  request: DecisionBatchRequest,
): boolean {
  const recorded = new Map<string, string>();
  for (const decision of record.decisions) {
    if (
      typeof decision.decision_id === 'string' &&
      typeof decision.old_claim_id === 'string'
    )
      recorded.set(decision.decision_id, decision.old_claim_id);
  }
  return request.input.items.every(
    (item: DecisionItem): boolean =>
      recorded.get(item.decision_id) === item.old_claim_id,
  );
}
const recoverySnapshotSchema = z.object({
  record: proposalSchema.nullable(),
  archived: z.array(proposalSchema),
  pending: analysisProposalRequestSchema.nullable(),
  decisionBatch: decisionBatchSchema.nullable().optional(),
  recovery: z
    .object({
      proposalId: z.string(),
      requestId: z.string(),
      operation: z.string(),
    })
    .nullable(),
  forms: proposalFormsSchema,
  execution: proposalExecutionRecoverySchema.nullable(),
});
type RecoverySnapshot = z.infer<typeof recoverySnapshotSchema>;
import type {
  ProposalRecord,
  ProposalValidation,
} from './analysisProposal.schema';

export type ProposalSessionState = {
  archived: ProposalRecord[];
  record: ProposalRecord | null;
  observed: ProposalRecord | null;
  validation: ProposalValidation | null;
  receipt: KnowledgeValue | null;
  review: DocumentKnowledge | null;
  busy: boolean;
  error: string | null;
  pending: AnalysisProposalRequest | null;
  decisionBatch: z.infer<typeof decisionBatchSchema> | null;
  recovery: ProposalRecovery | null;
  blocked: boolean;
  recoveryNotice: string | null;
};
/** 앱 메모리의 초안·근거·요청을 원래 범위에 보존합니다. localStorage에는 기록하지 않습니다. */
export class ProposalSession {
  readonly scope: ProposalScope;
  readonly gateway: AnalysisProposalsBridge;
  readonly execution: ProposalExecutionSession | null;
  readonly forms = new ProposalFormDrafts();
  #recoverySlot: RecoverySlot<RecoverySnapshot> | null = null;
  #saveTimer: ReturnType<typeof setTimeout> | null = null;
  #recoveryFailed = false;
  #recordingDecisions = false;
  #listeners = new Set<() => void>();
  #state: ProposalSessionState = {
    archived: [],
    record: null,
    observed: null,
    validation: null,
    receipt: null,
    review: null,
    busy: false,
    error: null,
    pending: null,
    decisionBatch: null,
    recovery: null,
    blocked: false,
    recoveryNotice: null,
  };
  constructor(
    scope: ProposalScope,
    gateway: AnalysisProposalsBridge,
    executionGateway?: ProposalExecutionBridge,
  ) {
    this.scope = scope;
    this.gateway = gateway;
    this.execution = executionGateway
      ? new ProposalExecutionSession(scope, executionGateway)
      : null;
    this.execution?.subscribe((): void => this.#set({}));
    if (this.execution)
      this.execution.persistRequest = (): Promise<void> => this.persist();
    this.forms.changed = (): void => this.#scheduleSave();
  }
  /** 초기 조회 실패만 다시 확인합니다. 저장 중 충돌한 보호 판본은 교체하지 않습니다. */
  get needsRecoveryRetry(): boolean {
    return this.#recoveryFailed && !this.#recoverySlot;
  }
  /** 현재 계정 확인 후 보호 저장을 읽고 서버 조회를 통과한 자료만 화면에 복원합니다. */
  async initializeRecovery(key: string): Promise<void> {
    const slot = createRecoverySlot(
      this.scope,
      'analysis-proposals',
      key,
      (value: unknown): RecoverySnapshot => recoverySnapshotSchema.parse(value),
    );
    try {
      const restored = await slot.load();
      if (restored) {
        const proposalId =
          restored.record?.proposal_id ??
          restored.recovery?.proposalId ??
          restored.execution?.request?.proposalId;
        let observed: ProposalRecord | null = null;
        if (proposalId) {
          const read = await this.gateway.execute({
            ...this.requestFields(),
            operation: 'read',
            input: { proposal_id: proposalId },
          });
          if (!read.ok)
            throw new Error(
              '보관된 추출 결과의 현재 접근·버전을 확인하지 못했습니다. 서버 연결 후 다시 확인해 주세요.',
            );
          observed = proposalSchema.parse(read.data);
          if (observed.proposal_id !== proposalId)
            throw new Error('복원된 추출 결과 ID가 서버 응답과 다릅니다.');
        }
        // 확인 실패 후 직접 편집한 같은 판본의 입력은 복구 사본보다 우선합니다.
        const current = this.forms.snapshot();
        this.forms.restore({
          prepare: { ...restored.forms.prepare, ...current.prepare },
          submit: { ...restored.forms.submit, ...current.submit },
          decision: { ...restored.forms.decision, ...current.decision },
          completion: { ...restored.forms.completion, ...current.completion },
        });
        const recovery =
          restored.recovery && restored.pending
            ? { ...restored.recovery, operation: restored.pending.operation }
            : null;
        this.#set({
          record: restored.record,
          archived: restored.archived,
          observed,
          pending: restored.pending,
          decisionBatch: restored.decisionBatch ?? null,
          recovery,
          blocked: !!restored.record,
          error: null,
          validation: null,
          review: null,
          receipt: null,
          recoveryNotice:
            '종료 전 입력과 원래 버전을 복원했습니다. 같은 버전에서 새로 작성한 초안은 유지하고 확인 체크는 초기화했습니다. 현재 서버 후보와 대조한 뒤 선택해 주세요.',
        });
        if (restored.execution) this.execution?.restore(restored.execution);
      } else if (this.needsRecoveryRetry) this.#set({ recoveryNotice: null });
      this.#recoverySlot = slot;
      this.#recoveryFailed = false;
    } catch (error: unknown) {
      this.#recoveryFailed = true;
      this.#set({
        recoveryNotice:
          error instanceof Error
            ? error.message
            : '보호 복구를 확인하지 못했습니다.',
      });
    }
  }
  /** 쓰기 전의 정확한 요청과 입력을 보호 저장하며 실패 시 서버 쓰기를 시작하지 않습니다. */
  async persist(): Promise<void> {
    if (this.#recoveryFailed) throw new Error('recovery_unavailable');
    if (!this.#recoverySlot) return;
    await this.#recoverySlot.save({
      record: this.#state.record,
      archived: this.#state.archived,
      pending: this.#state.pending,
      decisionBatch: this.#state.decisionBatch,
      recovery: this.#state.recovery,
      forms: this.forms.snapshot(),
      execution: this.execution
        ? {
            request: this.execution.snapshot().request,
            detail: this.execution.snapshot().detail,
            executionId: this.execution.snapshot().executionId,
            previous: this.execution.snapshot().previous,
          }
        : null,
    });
  }
  /** 타이핑은 짧게 묶어 저장하고 실패를 숨기거나 낡은 버전으로 덮어쓰지 않습니다. */
  #scheduleSave(): void {
    if (!this.#recoverySlot || this.#recoveryFailed) return;
    if (this.#saveTimer) clearTimeout(this.#saveTimer);
    this.#saveTimer = setTimeout((): void => {
      this.#saveTimer = null;
      void this.persist().catch((): void => {
        this.#recoveryFailed = true;
        this.#set({
          recoveryNotice:
            '보호 복구 저장에 실패했습니다. 입력은 현재 메모리에 남아 있으며 추가 쓰기를 중지합니다.',
        });
      });
    }, 200);
  }
  /** React가 같은 snapshot을 읽어 불필요한 재구독과 초안 초기화를 막습니다. */
  snapshot = (): ProposalSessionState => this.#state;
  /** 화면이 닫혀도 진행 중 요청과 근거는 세션에 남깁니다. */
  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return (): void => {
      this.#listeners.delete(listener);
    };
  };
  /** 관측·쓰기 결과를 한 번에 공개합니다. */
  #set(patch: Partial<ProposalSessionState>): void {
    this.#state = { ...this.#state, ...patch };
    for (const listener of this.#listeners) listener();
    this.#scheduleSave();
  }
  /** 오류를 안전한 설명으로 남기며 이전 폼·기준을 바꾸지 않습니다. */
  fail(message: string): void {
    this.#set({ error: message });
  }
  /** 새 기준으로 이동할 때 이전 전체 원문·후보·판단 snapshot을 보존합니다. */
  #archive(next: ProposalRecord): ProposalRecord[] {
    const current = this.#state.record;
    if (
      !current ||
      (current.proposal_id === next.proposal_id &&
        current.state_revision === next.state_revision)
    )
      return this.#state.archived;
    if (
      this.#state.archived.some(
        (item: ProposalRecord): boolean =>
          item.proposal_id === current.proposal_id &&
          item.state_revision === current.state_revision,
      )
    )
      return this.#state.archived;
    return [...this.#state.archived, current];
  }
  /** 명시적으로 최신 서버 후보를 새 편집 기준으로 열고 이전 폼 사본은 별도 보존합니다. */
  adoptObserved(): void {
    if (this.#state.observed && !this.#state.pending)
      this.#set({
        archived: this.#archive(this.#state.observed),
        record: this.#state.observed,
        observed: null,
        validation: null,
        blocked: false,
        review: null,
      });
  }
  /** 실제 새 버전의 검토 상태만 완료 폼에 제공합니다. */
  setReview(review: DocumentKnowledge): void {
    this.#set({ review });
  }
  /** 현재 연결의 범위를 모든 작업에 부착합니다. */
  requestFields(): {
    connectionId: string;
    expectedScope: ReturnType<typeof proposalExpectedScope>;
  } {
    return {
      connectionId: this.scope.connectionId,
      expectedScope: proposalExpectedScope(this.scope),
    };
  }
  /** 결과 유실 시 GET으로만 조회하고 원 요청의 POST를 자동 반복하지 않습니다. */
  async reconcile(): Promise<void> {
    const pending = this.#state.pending;
    const recovery = this.#state.recovery;
    if (!pending || !recovery) return;
    const byRead =
      pending.operation === 'prepare' ||
      pending.operation === 'decide' ||
      pending.operation === 'decide-many' ||
      pending.operation === 'complete';
    await this.run(
      byRead
        ? {
            ...this.requestFields(),
            operation: 'read',
            input: { proposal_id: recovery.proposalId },
          }
        : {
            ...this.requestFields(),
            operation: 'receipt',
            input: {
              proposal_id: recovery.proposalId,
              request_id: recovery.requestId,
            },
          },
    );
  }
  /** 선택한 관계를 순서대로 저장하고, 이전 묶음이 확인된 경우에만 그 판본으로 이어갑니다. */
  async recordDecisions(request: DecisionBatchRequest): Promise<void> {
    const { record, busy, pending, blocked } = this.#state;
    if (
      this.#recordingDecisions ||
      busy ||
      pending ||
      blocked ||
      record?.proposal_id !== request.input.proposal_id ||
      record.state_revision !== request.input.expected_state_revision
    )
      return;
    const { items } = request.input;
    this.#recordingDecisions = true;
    try {
      this.#set({
        decisionBatch: {
          proposalId: record.proposal_id,
          decisionIds: items.map(
            (item: DecisionItem): string => item.decision_id,
          ),
        },
      });
      let expectedRevision = record.state_revision;
      for (
        let offset = 0;
        offset < items.length;
        offset += MAX_MISSING_DECISIONS_PER_REQUEST
      ) {
        await this.#run({
          ...request,
          input: {
            ...request.input,
            request_id:
              offset === 0
                ? request.input.request_id
                : crypto.randomUUID().replaceAll('-', ''),
            expected_state_revision: expectedRevision,
            items: items.slice(
              offset,
              offset + MAX_MISSING_DECISIONS_PER_REQUEST,
            ),
          },
        });
        const latest = this.#state.record;
        if (
          this.#state.pending ||
          this.#state.error ||
          this.#state.blocked ||
          latest?.basis_status !== 'current'
        )
          break;
        expectedRevision = latest.state_revision;
      }
    } finally {
      this.#recordingDecisions = false;
    }
  }
  /** 묶음 사이에 다른 요청이 끼어들어 다음 판단의 기준을 바꾸는 일을 막습니다. */
  async run(
    request: AnalysisProposalRequest,
  ): Promise<ProposalValidation | undefined> {
    if (this.#recordingDecisions) return;
    return this.#run(request);
  }
  /** 수정 명령은 단일 실행하며 CAS 충돌과 미확정 저장을 재시도 가능한 성공으로 바꾸지 않습니다. */
  async #run(
    request: AnalysisProposalRequest,
  ): Promise<ProposalValidation | undefined> {
    const mutation = !['read', 'validate', 'receipt'].includes(
      request.operation,
    );
    if (
      this.#state.busy ||
      (mutation &&
        (this.#state.pending ||
          (this.#state.blocked && request.operation !== 'prepare')))
    )
      return;
    const pendingBefore = this.#state.pending;
    let recovery: ProposalRecovery | null =
      'request_id' in request.input && 'proposal_id' in request.input
        ? {
            proposalId: request.input.proposal_id,
            requestId: request.input.request_id,
            operation: request.operation,
          }
        : null;
    this.#set({
      busy: true,
      error: null,
      ...(mutation ? { pending: request, recovery } : {}),
      ...(mutation || request.operation === 'validate'
        ? { validation: null }
        : {}),
    });
    // IPC 응답 자체가 유실되어도 생성 요청을 GET으로 식별할 수 있습니다.
    if (request.operation === 'prepare') {
      const digest = await crypto.subtle.digest(
        'SHA-256',
        new TextEncoder().encode(
          `${this.scope.tenant}:${this.scope.userId}:${request.input.request_id}`,
        ),
      );
      const proposalId = [...new Uint8Array(digest)]
        .map((value: number): string => value.toString(16).padStart(2, '0'))
        .join('')
        .slice(0, 32);
      recovery = {
        proposalId,
        requestId: request.input.request_id,
        operation: request.operation,
      };
      this.#set({ recovery });
    }
    let result: AnalysisProposalResult;
    if (mutation) {
      try {
        await this.persist();
      } catch {
        this.#set({
          busy: false,
          pending: null,
          error:
            '요청의 보호 저장에 실패해 서버에 전송하지 않았습니다. 입력을 보존합니다.',
        });
        return;
      }
    }
    try {
      result = await this.gateway.execute(request);
    } catch {
      result = {
        ok: false,
        error: {
          code: 'outcome_unknown',
          message: '응답을 확인하지 못했습니다. 초안과 요청을 보존합니다.',
        },
      };
    }
    if (!result.ok) {
      const uncertain = mutation && result.error.code === 'outcome_unknown';
      this.#set({
        busy: false,
        error: `${result.error.message}${result.error.cleanupWarningCount ? ` 임시 파일 정리 경고 ${result.error.cleanupWarningCount}건.` : ''}`,
        blocked:
          this.#state.blocked ||
          ['conflict', 'scope_changed', 'forbidden', 'unauthorized'].includes(
            result.error.code,
          ),
        ...(mutation && !uncertain ? { pending: null } : {}),
        ...(result.error.recovery ? { recovery: result.error.recovery } : {}),
      });
      return;
    }
    try {
      if (request.operation === 'validate') {
        const validation = proposalValidationSchema.parse(result.data);
        this.#set({ validation, busy: false });
        return validation;
      } else if (
        request.operation === 'apply' ||
        request.operation === 'receipt'
      ) {
        const data = result.data;
        if (
          data.proposal_id !== request.input.proposal_id ||
          data.request_id !== request.input.request_id
        )
          throw new Error('receipt_mismatch');
        const applied = confirmedApplication(data);
        const resolved =
          (data.state === 'complete' &&
            (applied ||
              (data.saved === false && data.canonical_changed === false))) ||
          (data.state === 'rejected' && data.saved === false);
        const matchesPending =
          !this.#state.pending ||
          ('request_id' in this.#state.pending.input &&
            this.#state.pending.input.request_id === request.input.request_id);
        this.#set({
          receipt: data,
          busy: false,
          pending: resolved && matchesPending ? null : this.#state.pending,
          blocked:
            this.#state.blocked ||
            !resolved ||
            (matchesPending && !!this.#state.pending),
          error: resolved
            ? null
            : '일부 기록 또는 저장 상태가 미확인입니다. 같은 요청 확인 기록으로 확인해 주세요.',
        });
        if (data.state === 'complete' && applied) notifyReadChange();
        // 후보 제출 확인 기록은 canonical 저장 성공을 뜻하지 않으며 최신 후보를 별도로 읽습니다.
      } else {
        const record = proposalSchema.parse(result.data);
        if (
          request.operation === 'prepare' &&
          record.proposal_id !== recovery?.proposalId
        )
          throw new Error('prepare_id_mismatch');
        if (
          'proposal_id' in request.input &&
          record.proposal_id !== request.input.proposal_id
        )
          throw new Error('proposal_mismatch');
        const batch =
          request.operation === 'decide-many'
            ? request
            : request.operation === 'read' &&
                pendingBefore?.operation === 'decide-many'
              ? pendingBefore
              : null;
        const allBatchItemsSaved = !batch || batchSaved(record, batch);
        if (request.operation === 'decide-many' && !allBatchItemsSaved)
          throw new Error('incomplete_decision_batch');
        let recovered = false;
        if (
          request.operation === 'read' &&
          pendingBefore &&
          this.#state.recovery
        ) {
          const requestId = this.#state.recovery.requestId;
          recovered =
            allBatchItemsSaved &&
            record.events.some(
              (event: KnowledgeValue): boolean =>
                event.request_id === requestId ||
                event.decision_id === requestId,
            );
        }
        const replace = mutation || !this.#state.record;
        this.#set({
          busy: false,
          ...(replace
            ? { archived: this.#archive(record), record, observed: null }
            : { observed: record }),
          ...(mutation || recovered ? { pending: null, recovery: null } : {}),
          ...(recovered && batch ? { blocked: true } : {}),
          validation: null,
          ...(request.operation === 'prepare'
            ? { receipt: null, review: null, blocked: false }
            : {}),
        });
      }
    } catch {
      this.#set({
        busy: false,
        error:
          '응답의 필수 근거를 확인하지 못했습니다. 성공으로 처리하지 않고 입력을 보존합니다.',
        ...(mutation ? {} : { blocked: true }),
      });
    }
    return undefined;
  }
}
