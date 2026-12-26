import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { sameSentenceTarget } from '@contracts/analysisProposals.contract';
import type { AnalysisProposalRequest } from '@contracts/analysisProposals.contract';
import type {
  DocumentKnowledge,
  KnowledgeValue,
} from '@contracts/knowledge.contract';
import { loadProposalKnowledge } from '../api/analysisProposal.api';
import type { ProposalSession, ProposalSessionState } from './ProposalSession';
import {
  canApplyProposal,
  confirmedApplication,
  currentProposalSource,
  parseContexts,
  parseObject,
  parseBindings,
  splitIds,
} from './analysisProposal.schema';
import type {
  ProposalRecord,
  ProposalClaim,
  PrepareFields,
  SubmitFields,
  DecisionFields,
  CompletionFields,
} from './analysisProposal.schema';
import { automaticCheckPassed, proposalRelations } from './proposalRelations';
import type { ProposalRelations } from './proposalRelations';
import {
  sentenceSelection,
  sentenceLink,
  needsSentenceBinding,
} from './proposalSentences';
import type { ProposalSentence, SentenceSelection } from './proposalSentences';

type ProposalWorkspaceModel = {
  state: ProposalSessionState;
  record: ProposalRecord | null;
  selectedId: string | null;
  setSelectedId: (id: string | null) => void;
  selected: ProposalClaim | null;
  sentences?: SentenceSelection;
  sentenceBlocked: string | null;
  connectSentence: (decisionId: string, claimId: string) => void;
  relations: ProposalRelations;
  automaticPassed: boolean;
  isConfirmed: boolean;
  setConfirmed: (confirmed: boolean) => void;
  receipt: KnowledgeValue | null;
  saved: boolean;
  canWrite: boolean;
  diagnosticRecord: ProposalRecord | null;
  controls: {
    prepareDisabled: boolean;
    lookupDisabled: boolean;
    validateDisabled: boolean;
    applyDisabled: boolean;
    decisionDisabled: boolean;
    completionDisabled: boolean;
    executionDisabled: boolean;
  };
  editLocked: boolean;
  draftKey: string;
  currentSource: KnowledgeValue | null;
  review: DocumentKnowledge | null;
  proposalCurrentForCompletion: boolean;
  reviewCurrent: boolean;
  completions: KnowledgeValue[];
  prepare: (values: PrepareFields) => Promise<void>;
  submit: (values: SubmitFields) => void;
  decide: (values: DecisionFields) => void;
  readReview: () => Promise<void>;
  complete: (values: CompletionFields) => void;
  read: (id: string) => void;
  validateOrApply: (operation: 'validate' | 'apply') => void;
  /** 머리줄 ‘반영’ — 지금 기준으로 검사하고, 통과하면 이어서 반영합니다(시안 RC-01). */
  applyWithCheck: () => Promise<void>;
  /** 사라진 관계를 다 판단하고 쓰기 권한이 있어야 ‘반영’을 누를 수 있습니다. */
  applyReady: boolean;
};

/** 요청별 ID는 전송 전에 만들며 재조회 시 동일 ID를 유지합니다. */
function requestId(): string {
  return crypto.randomUUID().replaceAll('-', '');
}

/** 현재 후보의 잠금·실제 저장·검토 버전을 한 번 판단하고 원래 기준으로만 요청합니다. */
export function useProposalWorkspace(
  session: ProposalSession,
): ProposalWorkspaceModel {
  const state = useSyncExternalStore(session.subscribe, session.snapshot);
  const [picked, setPicked] = useState<{
    proposal: string;
    id: string | null;
  } | null>(null);
  const [isConfirmed, setConfirmed] = useState(false);
  const record = state.record;
  const relations = proposalRelations(record);
  const automaticPassed =
    !!record && automaticCheckPassed(record, state.validation);
  // 처음 비교할 때만 가장 먼저 판단할 항목을 엽니다. 사용자가 접은 항목은 그대로 둡니다.
  const selectedId =
    record && picked?.proposal === record.proposal_id
      ? picked.id
      : (relations.undecidedIds[0] ?? null);
  /** 후보별 판단 초안은 기존 폼에 남겨 두고 화면에서 펼친 관계만 바꿉니다. */
  function setSelectedId(id: string | null): void {
    if (record) setPicked({ proposal: record.proposal_id, id });
  }
  const selected =
    record?.missing_claims.find(
      (claim: ProposalClaim): boolean => claim.claim_id === selectedId,
    ) ?? null;
  const sentences = useMemo(
    (): SentenceSelection | undefined =>
      record && selected && session.execution
        ? sentenceSelection(record, selected)
        : undefined,
    [record, selected, session.execution],
  );
  const savedApplications = record
    ? Object.values(record.applications).filter(
        (entry: KnowledgeValue): boolean => confirmedApplication(entry),
      )
    : [];
  const receipt = confirmedApplication(state.receipt)
    ? state.receipt
    : (savedApplications.at(-1) ?? null);
  const saved = confirmedApplication(receipt);
  const hasUncertainApplication = record
    ? Object.values(record.applications).some(
        (entry: KnowledgeValue): boolean =>
          entry.state !== 'complete' && entry.saved !== false,
      )
    : false;
  const executionState = session.execution?.snapshot();
  const executing =
    executionState?.busy ||
    executionState?.detail?.local.status === 'running' ||
    executionState?.detail?.local.status === 'stopping';
  const executionUnresolved =
    !!executionState?.request && !executionState.detail;
  const refreshRequest =
    executionState?.request?.sentence ||
    (executionState?.detail?.server?.state === 'ready' &&
      session.execution?.canPrepareNext())
      ? executionState.request
      : null;
  const awaitingRevision =
    !!refreshRequest &&
    refreshRequest.proposalId === record?.proposal_id &&
    refreshRequest.expectedStateRevision === record.state_revision;
  const locked =
    state.busy ||
    !!state.pending ||
    state.blocked ||
    hasUncertainApplication ||
    !!executing ||
    executionUnresolved ||
    awaitingRevision;
  const canWrite = session.scope.permissions.includes('ontology_write');
  const canReview = session.scope.permissions.includes('ontology_review');
  const editLocked =
    locked || !canWrite || record?.basis_status !== 'current' || saved;
  const sentenceBlocked =
    !canWrite ||
    !canReview ||
    !session.scope.permissions.includes('source_write')
      ? '이 문장을 추출하려면 원본 쓰기와 관계 쓰기·검토 권한이 필요합니다.'
      : !record?.sentence_ranges
        ? '서버에서 문장 범위를 받지 못했습니다. 현재 추출 결과를 다시 열어 주세요.'
        : !sentences?.options.length
          ? '현재 본문에서 추출할 수 있는 문장을 찾지 못했습니다.'
          : executionState?.request &&
              (!session.execution?.canPrepareNext() ||
                record.active_execution_id !== executionState.executionId)
            ? '현재 실행 기록을 먼저 확인해 주세요.'
            : null;
  const draftKey = `${record?.proposal_id ?? 'prepare'}:${record?.state_revision ?? ''}`;
  const currentSource = record ? currentProposalSource(record) : null;
  const review = state.review;
  const applied =
    receipt &&
    typeof receipt.receipt === 'object' &&
    receipt.receipt !== null &&
    !Array.isArray(receipt.receipt)
      ? receipt.receipt
      : null;
  const proposalCurrentForCompletion =
    !state.receipt || state.receipt.state_revision === record?.state_revision;
  const reviewCurrent =
    !!review &&
    !!applied &&
    review.sourceRevision === applied.source_revision &&
    review.graphRevision === applied.graph_revision;
  const completions =
    record?.events.filter(
      (event: KnowledgeValue): boolean => event.kind === 'comparison_completed',
    ) ?? [];

  /** 후보가 열리면 상태를 바꾸지 않는 서버 검사를 한 번 읽어 "자동 검사 통과" 표시의 근거로 씁니다. */
  const checkedKey = useRef<string>('');
  const refreshed = useRef<string>('');
  // 실행이 끝난 뒤 이 요청이 만든 정확한 상태만 편집 기준으로 연다. 다른 편집은 비교 화면에 남긴다.
  useEffect((): void => {
    const server = executionState?.detail?.server;
    if (
      !refreshRequest ||
      !awaitingRevision ||
      !session.execution?.canPrepareNext() ||
      !server ||
      executing ||
      state.busy ||
      state.pending ||
      state.blocked ||
      refreshed.current === refreshRequest.requestId
    )
      return;
    refreshed.current = refreshRequest.requestId;
    void session
      .run({
        ...session.requestFields(),
        operation: 'read',
        input: { proposal_id: refreshRequest.proposalId },
      })
      .then((): void => {
        const { observed: next, error } = session.snapshot();
        if (!refreshRequest.sentence) {
          if (!error && next && session.execution?.canRetryDocument(next))
            session.adoptObserved();
          return;
        }
        const latest = next?.events.at(-1);
        const chosen = refreshRequest.sentence.target;
        if (
          next &&
          next.proposal_id === refreshRequest.proposalId &&
          next.state_revision === server.state_revision &&
          next.active_execution_id === refreshRequest.requestId &&
          next.basis_status === 'current' &&
          latest?.execution_id === refreshRequest.requestId &&
          (server.state === 'candidate_ready'
            ? latest.kind === 'result_linked' &&
              sameSentenceTarget(
                chosen,
                sentenceLink(next, refreshRequest.requestId)?.result_ref
                  .sentence_target,
              )
            : latest.kind === 'execution_requested' &&
              next.candidate_ref?.candidate_revision ===
                refreshRequest.candidateRevision)
        ) {
          // 실패·빈 결과에서는 같은 원문의 같은 후보만 사용하므로 사용자가 고른 위치와 이유를 남깁니다.
          if (
            next.candidate_ref?.candidate_revision ===
            refreshRequest.candidateRevision
          ) {
            const key = `${next.proposal_id}:${next.state_revision}:${chosen.old_claim_id}`;
            const previous = session.forms.decision.get(
              `${next.proposal_id}:${refreshRequest.expectedStateRevision}:${chosen.old_claim_id}`,
            );
            if (
              previous?.action === 'sentence' &&
              previous.sentenceStart === String(chosen.start)
            )
              session.forms.decision.set(key, {
                ...previous,
                checkedWhole: false,
                applyToRest: false,
              });
          }
          session.adoptObserved();
        }
      });
  }, [
    awaitingRevision,
    executing,
    executionState,
    refreshRequest,
    session,
    state.blocked,
    state.busy,
    state.pending,
  ]);
  useEffect((): void => {
    if (
      !record?.candidate_ref ||
      record.basis_status !== 'current' ||
      saved ||
      state.busy ||
      state.pending ||
      state.blocked ||
      awaitingRevision ||
      automaticPassed
    )
      return;
    const key = `${record.proposal_id}:${record.state_revision}`;
    // 검사 실패 뒤에도 같은 상태에서 반복 요청하지 않습니다.
    if (checkedKey.current === key) return;
    checkedKey.current = key;
    void session.run({
      ...session.requestFields(),
      operation: 'validate',
      input: { proposal_id: record.proposal_id },
    });
  }, [
    record,
    saved,
    state.busy,
    state.pending,
    state.blocked,
    state.validation,
    automaticPassed,
    awaitingRevision,
    session,
  ]);

  /** 원문 고정 전에 현재 원문·검토 버전을 읽어 서버 CAS에 전달합니다. */
  async function prepare(values: PrepareFields): Promise<void> {
    try {
      const contexts = parseContexts(values.contexts);
      if (!contexts) return;
      const knowledge = await loadProposalKnowledge(
        session.scope,
        values.document,
      );
      await session.run({
        ...session.requestFields(),
        operation: 'prepare',
        input: {
          request_id: requestId(),
          document: values.document,
          expected_source_revision: knowledge.sourceRevision,
          expected_state_revision: knowledge.stateRevision,
          context_documents: contexts,
        },
      });
    } catch (error: unknown) {
      session.fail(
        error instanceof Error
          ? error.message
          : '입력 기준 조회에 실패했습니다.',
      );
    }
  }
  /** 새 전체 결과와 명시 대응은 현재 폼의 고정 proposal 상태로 제출합니다. */
  function submit(values: SubmitFields): void {
    if (!record) return;
    const submission = parseObject(values.whole);
    const bindings = parseBindings(values.bindings);
    if (!submission || !bindings) return;
    void session.run({
      ...session.requestFields(),
      operation: 'submit',
      input: {
        proposal_id: record.proposal_id,
        request_id: requestId(),
        expected_state_revision: record.state_revision,
        submission,
        resolves_decision_ids: splitIds(values.resolves),
        resolution_bindings: bindings,
      },
    });
  }
  /** 복구·제외·재추출은 현재 선택한 실제 미발견 claim에만 적용합니다. */
  function decide(values: DecisionFields): void {
    if (!record?.candidate_ref || !selected) return;
    if (values.action === 'sentence') {
      const chosen = sentences?.options.find(
        (item: ProposalSentence): boolean =>
          String(item.start) === values.sentenceStart,
      );
      if (!chosen || !session.execution || sentenceBlocked || editLocked)
        return;
      void session.execution.start(record, false, {
        target: {
          old_claim_id: selected.claim_id,
          start: chosen.start,
          end: chosen.end,
        },
        reason: values.reason,
      });
      return;
    }
    const rest = relations.undecidedIds.filter(
      (id: string): boolean => id !== selected.claim_id,
    );
    if (values.applyToRest && values.action !== 'keep' && rest.length > 0) {
      void session.recordDecisions({
        ...session.requestFields(),
        operation: 'decide-many',
        input: {
          proposal_id: record.proposal_id,
          request_id: requestId(),
          expected_state_revision: record.state_revision,
          candidate_revision: record.candidate_ref.candidate_revision,
          action: values.action,
          reason: values.reason,
          checked_whole: values.checkedWhole,
          items: [selected.claim_id, ...rest].map(
            (
              id: string,
            ): {
              decision_id: string;
              old_claim_id: string;
              evidence: string;
            } => ({
              decision_id: requestId(),
              old_claim_id: id,
              // 인용은 지금 고른 관계에만 붙입니다. 다른 관계의 근거로 쓰지 않습니다.
              evidence: id === selected.claim_id ? values.evidence : '',
            }),
          ),
        },
      });
      return;
    }
    void session.run({
      ...session.requestFields(),
      operation: 'decide',
      input: {
        proposal_id: record.proposal_id,
        request_id: requestId(),
        expected_state_revision: record.state_revision,
        candidate_revision: record.candidate_ref.candidate_revision,
        old_claim_id: selected.claim_id,
        action: values.action,
        reason: values.reason,
        evidence: values.evidence,
        checked_whole: values.checkedWhole,
        replacement:
          values.action === 'keep' ? parseObject(values.replacement) : null,
      },
    });
  }
  /** 사용자가 고른 새 관계만 이전 요청과 연결하며 다른 대응과 전체 제출값은 유지합니다. */
  function connectSentence(decisionId: string, claimId: string): void {
    if (!record?.submission || !selected || editLocked || !canReview) return;
    const decision = record.decisions.findLast(
      (item: KnowledgeValue): boolean =>
        item.old_claim_id === selected.claim_id,
    );
    const link = sentenceLink(record, decisionId);
    if (
      !decision ||
      decision.decision_id !== decisionId ||
      !needsSentenceBinding(record, decision) ||
      link?.result_ref.sentence_target.old_claim_id !== selected.claim_id ||
      !link.result_ref.added_claim_ids.includes(claimId) ||
      !record.preview_claims.some(
        (item: ProposalClaim): boolean => item.claim_id === claimId,
      )
    )
      return;
    void session.run({
      ...session.requestFields(),
      operation: 'submit',
      input: {
        proposal_id: record.proposal_id,
        request_id: requestId(),
        expected_state_revision: record.state_revision,
        submission: record.submission,
        resolves_decision_ids: [],
        resolution_bindings: [
          ...(record.resolution_bindings ?? []),
          {
            decision_id: decisionId,
            new_claim_id: claimId,
            reason: '이 문장에서 다시 추출한 관계로 직접 연결',
          },
        ],
      },
    });
  }
  /** 새 버전의 실제 서버 검토를 별도로 읽고 화면에 버전을 표시합니다. */
  async function readReview(): Promise<void> {
    if (!record) return;
    try {
      session.setReview(
        await loadProposalKnowledge(
          session.scope,
          record.basis.target_document,
        ),
      );
    } catch (error: unknown) {
      session.fail(
        error instanceof Error
          ? error.message
          : '현재 검토를 조회하지 못했습니다.',
      );
    }
  }
  /** 완료 요청은 방금 읽은 실제 검토 버전과 명시 선택만 사용합니다. */
  function complete(values: CompletionFields): void {
    if (!record || !review || !reviewCurrent) return;
    void session.run({
      ...session.requestFields(),
      operation: 'complete',
      input: {
        proposal_id: record.proposal_id,
        request_id: requestId(),
        expected_state_revision: record.state_revision,
        expected_review_state_revision: review.stateRevision,
        reviewed_claim_ids: values.reviewed,
        reason: values.reason,
      },
    });
  }
  /** 읽기는 현재 폼의 기준을 바꾸지 않고 옆의 관측 결과로 보존합니다. */
  function read(id: string): void {
    void session.run({
      ...session.requestFields(),
      operation: 'read',
      input: { proposal_id: id },
    });
  }
  /** 상태 변경 없는 검증과 후보 적용을 구분합니다. */
  function validateOrApply(operation: 'validate' | 'apply'): void {
    if (!record?.candidate_ref) return;
    const request: AnalysisProposalRequest =
      operation === 'validate'
        ? {
            ...session.requestFields(),
            operation,
            input: { proposal_id: record.proposal_id },
          }
        : {
            ...session.requestFields(),
            operation,
            input: {
              proposal_id: record.proposal_id,
              request_id: requestId(),
              expected_state_revision: record.state_revision,
              candidate_revision: record.candidate_ref.candidate_revision,
            },
          };
    setConfirmed(false);
    void session.run(request);
  }

  async function applyWithCheck(): Promise<void> {
    const current = session.snapshot().record;
    if (!current?.candidate_ref) return;
    setConfirmed(false);
    const validation = await session.run({
      ...session.requestFields(),
      operation: 'validate',
      input: { proposal_id: current.proposal_id },
    });
    // 이번 호출의 검사 결과가 여전히 현재 후보에 유효할 때만 반영합니다.
    const checked = session.snapshot();
    const target = checked.record;
    if (
      !target?.candidate_ref ||
      !validation ||
      checked.validation !== validation ||
      checked.pending ||
      proposalRelations(target).undecidedIds.length > 0 ||
      !canApplyProposal(target, validation)
    )
      return;
    await session.run({
      ...session.requestFields(),
      operation: 'apply',
      input: {
        proposal_id: target.proposal_id,
        request_id: requestId(),
        expected_state_revision: target.state_revision,
        candidate_revision: target.candidate_ref.candidate_revision,
      },
    });
  }

  const lookupDisabled =
    state.busy || !!state.pending || !!executing || executionUnresolved;
  return {
    state,
    record,
    selectedId,
    setSelectedId,
    selected,
    sentences,
    sentenceBlocked,
    connectSentence,
    relations,
    automaticPassed,
    isConfirmed,
    setConfirmed,
    receipt,
    saved,
    canWrite,
    diagnosticRecord:
      !executing &&
      (!executionState?.request ||
        record?.active_execution_id === executionState.executionId)
        ? record
        : null,
    controls: {
      prepareDisabled: lookupDisabled || !canWrite,
      lookupDisabled,
      validateDisabled: locked || saved,
      applyDisabled:
        editLocked ||
        !isConfirmed ||
        relations.undecidedIds.length > 0 ||
        !canApplyProposal(record, state.validation),
      decisionDisabled:
        locked || !canReview || saved || record?.basis_status !== 'current',
      completionDisabled:
        locked || !canReview || !reviewCurrent || !proposalCurrentForCompletion,
      executionDisabled:
        editLocked || !session.scope.permissions.includes('source_write'),
    },
    editLocked,
    draftKey,
    currentSource,
    review,
    proposalCurrentForCompletion,
    reviewCurrent,
    completions,
    prepare,
    submit,
    decide,
    readReview,
    complete,
    read,
    validateOrApply,
    applyWithCheck,
    applyReady:
      !!record?.candidate_ref &&
      !editLocked &&
      !saved &&
      record.basis_status === 'current' &&
      relations.undecidedIds.length === 0,
  };
}
