import type { JSX } from 'react';
import type {
  KnowledgeJson,
  KnowledgeValue,
} from '@contracts/knowledge.contract';
import { Button } from '@renderer/shared/ui/Button';
import { StatusNotice } from '@renderer/shared/ui/StatusNotice';
import type {
  ProposalSession,
  ProposalSessionState,
} from '../model/ProposalSession';
import type { ProposalRecord } from '../model/analysisProposal.schema';
import { ProposalComparison } from './ProposalComparison';
import { ProposalRecordDetails } from './ProposalRecordDetails';
import styles from './ReviewAnalysisProposals.module.scss';

type ProposalNoticesProps = {
  session: ProposalSession;
  state: ProposalSessionState;
  lookupDisabled: boolean;
};

/** 보낸 일괄 판단 가운데 서버 기록에 있는 건수입니다. */
function recordedCount(ids: string[], record: ProposalRecord): number {
  const recorded = new Set(
    record.decisions.map(
      (decision: KnowledgeValue): KnowledgeJson => decision.decision_id,
    ),
  );
  return ids.filter((id: string): boolean => recorded.has(id)).length;
}

/** 보존한 이전 결과와 복구·오류·미확인 요청·새로 관측한 후보를 알립니다. */
export function ProposalNotices({
  session,
  state,
  lookupDisabled,
}: ProposalNoticesProps): JSX.Element {
  const { record, decisionBatch: batch } = state;
  const batchRecord = state.observed ?? record;
  return (
    <>
      {state.archived.length > 0 && (
        <details>
          <summary>보존된 이전 추출 결과·전체 근거</summary>
          {state.archived.map(
            (previous: ProposalRecord, index: number): JSX.Element => (
              <details key={index}>
                <summary>이전 추출 결과 {index + 1}</summary>
                <ProposalRecordDetails record={previous} />
              </details>
            ),
          )}
        </details>
      )}
      {state.recoveryNotice && (
        <StatusNotice tone="warning" title="종료 후 복구">
          {state.recoveryNotice}
        </StatusNotice>
      )}
      {state.error && (
        <StatusNotice tone="error" title="요청 결과 확인">
          {state.error}
          <p>입력한 전체 초안과 근거는 이 앱 세션의 원래 범위에 보존됩니다.</p>
        </StatusNotice>
      )}
      {batch && batchRecord?.proposal_id === batch.proposalId && (
        <p role="status">
          일괄 판단 {batch.decisionIds.length}건 중{' '}
          {recordedCount(batch.decisionIds, batchRecord)}건 기록 확인
        </p>
      )}
      {state.pending && (
        <section className={styles.notice}>
          <h2>요청 결과 확인 필요</h2>
          <p>원래 요청과 입력을 보존하고 저장 기록을 확인합니다.</p>

          <Button
            disabled={state.busy || !state.recovery}
            onClick={(): void => {
              void session.reconcile();
            }}
          >
            같은 요청 기록 조회
          </Button>
        </section>
      )}
      {state.observed && (
        <section className={styles.notice}>
          <h2>새로 관측한 서버 추출 결과</h2>
          {record && (
            <ProposalComparison previous={record} next={state.observed} />
          )}
          <details>
            <summary>새로 확인한 추출 내용과 근거</summary>
            <ProposalRecordDetails record={state.observed} />
          </details>
          <p>
            현재 폼은 기존 기준을 유지합니다. 아래 동작은 서버의 전체 후보로 새
            편집을 시작하며 이전 입력을 별도 보존합니다.
          </p>
          <Button
            disabled={lookupDisabled}
            onClick={(): void => session.adoptObserved()}
          >
            대조한 서버 후보로 새 편집 시작
          </Button>
        </section>
      )}
    </>
  );
}
