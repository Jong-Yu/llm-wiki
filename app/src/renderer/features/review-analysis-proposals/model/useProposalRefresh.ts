import { useEffect, useRef } from 'react';
import { sameSentenceTarget } from '@contracts/analysisProposals.contract';
import type { ProposalExecutionStart } from '@contracts/proposalExecution.contract';
import type { ProposalSession, ProposalSessionState } from './ProposalSession';
import { automaticCheckPassed } from './analysisProposal.schema';
import { sentenceLink } from './proposalSentences';

/** 끝난 뒤 후보를 다시 읽어야 하는 실행 요청입니다. */
export function requestToRefresh(
  session: ProposalSession,
): ProposalExecutionStart | null {
  const { request, detail } = session.execution.snapshot();
  return request?.sentence ||
    (detail?.server?.state === 'ready' && session.execution.canPrepareNext())
    ? request
    : null;
}

/** 실행이 끝난 뒤 이 요청이 만든 정확한 상태만 편집 기준으로 엽니다. 다른 편집은 비교 화면에 남깁니다. */
export function useRefreshAfterExecution(
  session: ProposalSession,
  state: ProposalSessionState,
  awaitingRevision: boolean,
  executing: boolean,
): void {
  const refreshed = useRef<string>('');
  const { execution } = session;
  const refreshRequest = requestToRefresh(session);
  useEffect((): void => {
    const server = execution.snapshot().detail?.server;
    if (
      !refreshRequest ||
      !awaitingRevision ||
      !execution.canPrepareNext() ||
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
          if (!error && next && execution.canRetryDocument(next))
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
  }, [awaitingRevision, executing, execution, refreshRequest, session, state]);
}

/** 후보가 열리면 상태를 바꾸지 않는 서버 검사를 한 번 읽어 "자동 검사 통과" 표시의 근거로 씁니다. */
export function useAutomaticCheck(
  session: ProposalSession,
  state: ProposalSessionState,
  skipped: boolean,
): void {
  const checkedKey = useRef<string>('');
  const { record } = state;
  useEffect((): void => {
    if (
      !record?.candidate_ref ||
      record.basis_status !== 'current' ||
      state.busy ||
      state.pending ||
      state.blocked ||
      skipped ||
      automaticCheckPassed(record, state.validation)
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
  }, [record, session, skipped, state]);
}
