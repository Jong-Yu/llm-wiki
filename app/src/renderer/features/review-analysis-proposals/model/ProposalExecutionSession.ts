import type {
  ProposalExecutionBridge,
  ProposalExecutionDetail,
  ProposalExecutionLocal,
  ProposalExecutionResult,
  ProposalExecutionStart,
} from '@contracts/proposalExecution.contract';
import { sameSentenceTarget } from '@contracts/analysisProposals.contract';
import type { ProposalScope } from '../api/analysisProposal.api';
import { proposalExpectedScope } from '../api/analysisProposal.api';
import type { ProposalRecord } from './analysisProposal.schema';
import { z } from 'zod';
import {
  proposalExecutionStartSchema,
  proposalExecutionDetailSchema,
} from '@contracts/proposalExecution.contract';

const executionRecoveryEntrySchema = z.object({
  request: proposalExecutionStartSchema.nullable(),
  detail: proposalExecutionDetailSchema.nullable(),
  executionId: z
    .string()
    .regex(/^[a-f0-9]{32}$/)
    .nullable(),
});
export const proposalExecutionRecoverySchema =
  executionRecoveryEntrySchema.extend({
    previous: z.array(executionRecoveryEntrySchema).default([]),
  });

export type ProposalExecutionState = {
  request: ProposalExecutionStart | null;
  detail: ProposalExecutionDetail | null;
  executionId: string | null;
  previous: z.infer<typeof executionRecoveryEntrySchema>[];
  busy: boolean;
  error: string | null;
};
/** 결과 제출 요청 ID가 생기기 전에 한도 초과로 끝난 실행만 구분합니다. */
function quotaFailure(local: ProposalExecutionLocal): boolean {
  return (
    local.status === 'failed' &&
    local.phase === 'failed' &&
    local.errorCode === 'ai_rate_limited' &&
    local.requestId === null
  );
}
/** AI 실행 요청과 후보 확인 기록 확인을 분리하고 화면 이동 뒤에도 미확인 ID를 유지합니다. */
export class ProposalExecutionSession {
  #state: ProposalExecutionState = {
    request: null,
    detail: null,
    executionId: null,
    previous: [],
    busy: false,
    error: null,
  };
  #listeners = new Set<() => void>();
  readonly scope: ProposalScope;
  readonly gateway: ProposalExecutionBridge;
  persistRequest: () => Promise<void> = async (): Promise<void> => {};
  constructor(scope: ProposalScope, gateway: ProposalExecutionBridge) {
    this.scope = scope;
    this.gateway = gateway;
  }
  /** 같은 snapshot 객체를 React 구독에 제공합니다. */
  snapshot = (): ProposalExecutionState => this.#state;
  /** 실행 상태 변경을 화면과 보호 저장에 전달합니다. */
  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return (): void => {
      this.#listeners.delete(listener);
    };
  };
  /** 재시작은 서버 확인이 필요한 로컬 중단 상태로 복원하며 모델을 실행하지 않습니다. */
  restore(value: z.infer<typeof proposalExecutionRecoverySchema>): void {
    this.#set({
      ...value,
      busy: false,
      detail: value.detail
        ? {
            ...value.detail,
            local: {
              ...value.detail.local,
              ...(!value.request?.sentence && quotaFailure(value.detail.local)
                ? {}
                : { status: 'idle', phase: 'restored_receipt_check' }),
              preview: '',
            },
          }
        : null,
      error: value.request
        ? '복원된 실행입니다. 같은 실행·후보 확인 기록을 조회해 주세요.'
        : null,
    });
  }
  /** 새 실행은 앞선 서버 상태를 확인한 명시 동작이며 이전 요청·확인 기록을 보존합니다. */
  prepareNext(record?: ProposalRecord): void {
    const { request, detail, executionId, previous } = this.#state;
    if (!request?.sentence && detail?.server?.state === 'ready') {
      if (!record || !this.canRetryDocument(record)) return;
    } else if (!this.canPrepareNext()) return;
    this.#set({
      request: null,
      detail: null,
      executionId: null,
      error: null,
      previous: [...previous, { request, detail, executionId }],
    });
  }
  /** 서버가 종료한 실행과 로컬 종료가 모두 확인돼야 다음 실행을 준비합니다. */
  canPrepareNext(): boolean {
    const { detail, busy, request, error } = this.#state;
    if (
      !detail ||
      busy ||
      detail.local.status === 'running' ||
      detail.local.status === 'stopping'
    )
      return false;
    const job = z
      .object({
        state: z.string(),
        reported_status: z.string().nullish(),
        lease_status: z.string().nullish(),
      })
      .safeParse(detail.server?.job);
    // 중단 보고가 없던 이전 실행은 제출 전 실패와 사용권 만료가 모두 확인돼야 합니다.
    if (request && !request.sentence && detail.server?.state === 'ready') {
      return (
        !error &&
        quotaFailure(detail.local) &&
        detail.executionId === request.requestId &&
        detail.server.proposal_id === request.proposalId &&
        detail.server.execution_id === request.requestId &&
        detail.server.proposal_state_revision ===
          request.expectedStateRevision &&
        job.success &&
        job.data.state === 'claimed' &&
        (job.data.reported_status === 'stopped' ||
          (job.data.reported_status === null &&
            job.data.lease_status === 'expired'))
      );
    }
    // 서버의 claimed 상태는 CLI가 중단을 보고한 뒤에도 유지됩니다. 저장 미확인에는 새 실행을 열지 않습니다.
    if (
      request?.sentence &&
      detail.local.status === 'failed' &&
      detail.local.phase === 'failed' &&
      detail.server?.state === 'ready' &&
      job.success &&
      (job.data.state === 'awaiting_cli' ||
        (job.data.state === 'claimed' &&
          job.data.reported_status === 'stopped'))
    )
      return true;
    return (
      ['candidate_ready', 'cancelled', 'superseded', 'basis_changed'].includes(
        typeof detail.server?.state === 'string' ? detail.server.state : '',
      ) ||
      (job.success &&
        ['stopped', 'failed', 'cancelled'].includes(job.data.state))
    );
  }
  /** 접수로 판본만 바뀌고 같은 후보가 남은 문서에서 재실행을 허용합니다. */
  canRetryDocument(record: ProposalRecord): boolean {
    const { request, detail } = this.#state;
    const latest = record.events.at(-1);
    return (
      !!request &&
      !request.sentence &&
      detail?.server?.state === 'ready' &&
      this.canPrepareNext() &&
      record.proposal_id === request.proposalId &&
      record.active_execution_id === request.requestId &&
      record.state_revision === detail.server.state_revision &&
      record.basis_status === 'current' &&
      (record.candidate_ref?.candidate_revision ?? null) ===
        request.candidateRevision &&
      latest?.kind === 'execution_requested' &&
      latest.execution_id === request.requestId
    );
  }
  /** 시작·조회·취소 결과를 한 번에 공개합니다. */
  #set(patch: Partial<ProposalExecutionState>): void {
    this.#state = { ...this.#state, ...patch };
    for (const listener of this.#listeners) listener();
  }
  /** 시작·조회·복원에서 요청한 실행과 문장 범위를 유지합니다. */
  #accept(result: ProposalExecutionResult): void {
    if (!result.ok) {
      this.#set({
        busy: false,
        error: result.error.message,
        ...(result.error.executionId
          ? { executionId: result.error.executionId }
          : {}),
        ...(['scope_changed', 'forbidden', 'unauthorized'].includes(
          result.error.code,
        )
          ? { detail: null }
          : {}),
      });
      return;
    }
    if (
      result.data.proposalId !== this.#state.request?.proposalId ||
      (this.#state.executionId ?? this.#state.request?.requestId) !==
        result.data.executionId ||
      !sameSentenceTarget(
        this.#state.request?.sentence?.target,
        result.data.server?.sentence_target,
      )
    ) {
      this.#set({
        busy: false,
        detail: null,
        error: '요청한 실행이나 추출 범위와 응답이 달라 결과를 숨겼습니다.',
      });
      return;
    }
    // 앱 재시작 뒤 서버 조회에는 로컬 실행 기록이 없으므로 같은 실행의 확정된 실패를 유지합니다.
    const previous = this.#state.detail;
    const local =
      result.data.local.status === 'idle' &&
      result.data.local.phase === 'not_started' &&
      result.data.local.requestId === null &&
      !this.#state.request?.sentence &&
      previous?.executionId === result.data.executionId &&
      previous.proposalId === result.data.proposalId &&
      quotaFailure(previous.local)
        ? previous.local
        : result.data.local;
    this.#set({
      busy: false,
      detail: { ...result.data, local },
      executionId: result.data.executionId,
      error: null,
    });
  }
  /** 현재 후보·원문·규약 기준에 대한 명시 동작에서만 AI를 시작합니다. */
  async start(
    record: ProposalRecord,
    semanticCheck: boolean,
    sentence?: ProposalExecutionStart['sentence'],
  ): Promise<void> {
    if (sentence) {
      if (semanticCheck || !record.candidate_ref) return;
      if (
        this.canPrepareNext() &&
        record.active_execution_id === this.#state.executionId
      )
        this.prepareNext(record);
    } else if (this.canRetryDocument(record)) this.prepareNext(record);
    if (this.#state.busy || this.#state.request) return;
    const request: ProposalExecutionStart = {
      connectionId: this.scope.connectionId,
      expectedScope: proposalExpectedScope(this.scope),
      proposalId: record.proposal_id,
      requestId: crypto.randomUUID().replaceAll('-', ''),
      expectedStateRevision: record.state_revision,
      candidateRevision: record.candidate_ref?.candidate_revision ?? null,
      semanticCheck,
      ...(sentence ? { sentence } : {}),
    };
    this.#set({ busy: true, request, error: null });
    try {
      await this.persistRequest();
    } catch {
      this.#set({
        busy: false,
        request: null,
        error:
          '요청 ID의 보호 저장에 실패해 AI를 시작하지 않았습니다. 현재 입력을 보존합니다.',
      });
      return;
    }
    try {
      const result = await this.gateway.start(request);
      if (
        !result.ok &&
        !result.error.executionId &&
        result.error.code !== 'outcome_unknown'
      ) {
        this.#set({ request: null });
        // 종료 직후에도 접수되지 않은 요청을 미확인 실행으로 복원하지 않습니다.
        try {
          await this.persistRequest();
        } catch {
          this.#set({
            busy: false,
            error: `${result.error.message} 거절된 요청의 복구 기록을 갱신하지 못했습니다.`,
          });
          return;
        }
      }
      this.#accept(result);
    } catch {
      this.#set({
        busy: false,
        error:
          '실행 응답을 잃었습니다. 같은 요청 ID로 조회하며 자동 재실행하지 않습니다.',
      });
    }
  }
  /** 보관된 실행만 조회하며 POST나 모델 재시작을 수행하지 않습니다. */
  async read(): Promise<void> {
    await this.#operation('read');
  }
  /** 로컬 중단과 서버 저장 여부는 독립적으로 다시 확인합니다. */
  async cancel(): Promise<void> {
    await this.#operation('cancel');
  }
  /** 연결 기준과 보관된 실행 ID만 공개 bridge로 전달합니다. */
  async #operation(operation: 'read' | 'cancel'): Promise<void> {
    const request = this.#state.request;
    if (!request || this.#state.busy) return;
    this.#set({ busy: true, error: null });
    try {
      this.#accept(
        await this.gateway[operation]({
          connectionId: this.scope.connectionId,
          expectedScope: proposalExpectedScope(this.scope),
          proposalId: request.proposalId,
          executionId: this.#state.executionId ?? request.requestId,
        }),
      );
    } catch {
      this.#set({
        busy: false,
        error:
          '실행 상태를 확인하지 못했습니다. 요청 ID와 이전 근거를 보존합니다.',
      });
    }
  }
}
