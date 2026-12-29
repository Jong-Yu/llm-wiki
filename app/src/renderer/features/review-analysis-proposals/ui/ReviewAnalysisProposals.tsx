import type { JSX } from 'react';
import { Link } from 'react-router';
import { RefreshCw } from 'lucide-react';
import { EmptyState, Button as KitButton } from '@renderer/shared/ui/kit';
import { HeaderActions } from '@renderer/shared/lib/headerActions';
import {
  proposalTitleKey,
  useRouteTitle,
} from '@renderer/shared/lib/routeTitle';
import type { AnalysisProposalsBridge } from '@contracts/analysisProposals.contract';
import type { KnowledgeValue } from '@contracts/knowledge.contract';
import type { ProposalExecutionBridge } from '@contracts/proposalExecution.contract';
import { Button } from '@renderer/shared/ui/Button';
import { StatusNotice } from '@renderer/shared/ui/StatusNotice';
import type { ProposalSession } from '../model/ProposalSession';
import { useProposalWorkspace } from '../model/useProposalWorkspace';
import { useProposalSession } from '../model/useProposalSession';
import type { ProposalClaim } from '../model/analysisProposal.schema';
import type { SubmitFields } from '../model/ProposalFormDrafts';
import { MissingClaimDecisionForm } from './ProposalForms';
import { ProposalAppliedReview } from './ProposalAppliedReview';
import { ProposalNotices } from './ProposalNotices';
import { ProposalDiagnostics } from './ProposalDiagnostics';
import { ProposalRelationDiff } from './ProposalRelationDiff';
import { ProposalExecutionPanel } from './ProposalExecutionPanel';
import { ProposalGraphDetails } from './ProposalGraphDetails';
import {
  ProposalRecordDetails,
  ProposalActivity,
} from './ProposalRecordDetails';
import { parseObject } from '../model/analysisProposal.schema';
import styles from './ReviewAnalysisProposals.module.scss';

type ReviewAnalysisProposalsProps = {
  gateway: AnalysisProposalsBridge;
  executionGateway: ProposalExecutionBridge;
  initialDocument?: string;
  initialProposalId?: string;
};
type ProposalWorkspaceProps = {
  session: ProposalSession;
  initialProposalId: string;
  onRefreshScope: () => void;
};
/** 객체에 보존된 실제 본문 문자열만 읽습니다. */
function sourceText(source: KnowledgeValue | null): string {
  return source && typeof source.content === 'string'
    ? source.content
    : '이 버전의 원문을 확보하지 못했습니다.';
}

/** 전체 후보·근거·현재 검토를 분리한 저장 전 추출 결과 작업 화면입니다. */
function ProposalWorkspace({
  session,
  initialProposalId,
  onRefreshScope,
}: ProposalWorkspaceProps): JSX.Element {
  const {
    state,
    record,
    selectedId,
    setSelectedId,
    selected,
    sentences,
    sentenceBlocked,
    connectSentence,
    relations,
    restCount,
    automaticPassed,
    cleanupFailed,
    saved,
    canWrite,
    diagnosticRecord,
    controls,
    draftKey,
    currentSource,
    review,
    proposalCurrentForCompletion,
    reviewCurrent,
    completions,
    decide,
    readReview,
    complete,
    read,
    applyWithCheck,
    applyReady,
  } = useProposalWorkspace(session);
  /** 보호 자료 확인이 중단됐으면 같은 범위를 확인한 뒤 복구부터 다시 읽습니다. */
  function reread(): void {
    if (session.needsRecoveryRetry) onRefreshScope();
    else read(record?.proposal_id ?? initialProposalId);
  }
  useRouteTitle(
    proposalTitleKey(
      record?.basis.target_document ?? '',
      record?.proposal_id ?? '',
    ),
    record?.basis.previous.graph ? '관계 다시 추출 결과' : null,
  );
  // 화면 제목과 대상 문서는 앱 Header의 경로가 보이고, 행동 버튼(최대 3개)은 Header 오른쪽에 놓입니다.
  const toolbar = (
    <HeaderActions>
      {record && (
        <KitButton
          size="icon-sm"
          variant="ghost"
          onClick={onRefreshScope}
          disabled={state.busy}
          title="새로고침"
          aria-label="새로고침"
        >
          <RefreshCw />
        </KitButton>
      )}
      {record?.candidate_ref && !saved && (
        <KitButton
          size="sm"
          disabled={state.busy || !applyReady}
          title={
            applyReady
              ? '지금 기준으로 검사하고, 통과하면 반영합니다'
              : '사라진 관계를 모두 판단하면 반영할 수 있습니다'
          }
          onClick={(): void => {
            void applyWithCheck();
          }}
        >
          반영
        </KitButton>
      )}
    </HeaderActions>
  );
  const notices = (
    <ProposalNotices
      session={session}
      state={state}
      lookupDisabled={controls.lookupDisabled}
    />
  );
  const executionPart = record && (
    <ProposalExecutionPanel
      execution={session.execution}
      record={record}
      disabled={controls.executionDisabled}
      onCompare={(): void => read(record.proposal_id)}
    />
  );
  const executionState = session.execution.snapshot();
  const showExecutionFirst =
    !record?.submission ||
    !!executionState.error ||
    !!executionState.detail?.local.errorCode ||
    (!!executionState.request &&
      (!executionState.request.sentence ||
        record.active_execution_id !== executionState.request.requestId));
  if (!record)
    return (
      <section
        className={`${styles.workspace} ${styles.initialWorkspace}`}
        aria-label="저장 전 추출 결과 검토"
      >
        {toolbar}
        <div className={styles.initialContent}>
          {notices}
          {state.busy ? (
            <p role="status">추출 결과를 읽고 있습니다.</p>
          ) : state.error ? (
            initialProposalId && (
              <Button variant="secondary" onClick={reread}>
                현재 추출 결과 다시 읽기
              </Button>
            )
          ) : (
            <EmptyState
              title="비교할 결과가 없습니다"
              description="관계 다시 추출이 끝나면 여기에 나옵니다."
            />
          )}
        </div>
      </section>
    );

  return (
    <section className={styles.workspace} aria-label="저장 전 추출 결과 검토">
      <div className={styles.flow}>
        {toolbar}
        <div className={styles.content}>
          {notices}
          {saved && <p role="status">새 버전으로 반영되었습니다.</p>}
          {record.basis_status !== 'current' && (
            <StatusNotice tone="warning" title="입력의 현재성 변경">
              원문·검토·규약이 바뀌었거나 현재성을 확인할 수 없습니다. 기존
              초안은 보존되며 적용을 중지합니다.
            </StatusNotice>
          )}
          {showExecutionFirst && executionPart}
          {record.candidate_ref && (
            <ProposalRelationDiff
              record={record}
              automaticPassed={automaticPassed}
              relations={relations}
              selectedId={selectedId}
              onSelect={setSelectedId}
              canConnect={!controls.decisionDisabled && canWrite}
              onConnect={connectSentence}
              renderDecision={(claim: ProposalClaim): JSX.Element => (
                <MissingClaimDecisionForm
                  drafts={session.forms}
                  key={`${draftKey}:${claim.claim_id}`}
                  draftKey={`${draftKey}:${claim.claim_id}`}
                  claim={claim}
                  sentences={sentences}
                  sentenceBlocked={sentenceBlocked}
                  graph={record.submission}
                  canRestore={canWrite}
                  disabled={controls.decisionDisabled}
                  restCount={restCount}
                  onDecide={decide}
                />
              )}
            />
          )}
          {!showExecutionFirst && executionPart}
          {saved && (
            <ProposalAppliedReview
              document={record.basis.target_document}
              drafts={session.forms}
              draftKey={draftKey}
              review={review}
              reviewCurrent={reviewCurrent}
              proposalCurrent={proposalCurrentForCompletion}
              busy={state.busy}
              completionDisabled={controls.completionDisabled}
              onReadReview={readReview}
              onComplete={complete}
            />
          )}
          <details className={styles.diagSection} open={!automaticPassed}>
            <summary>
              진단 결과
              {Array.isArray(record.current_sentence_reports) &&
              record.current_sentence_reports.length > 0
                ? ' · 한 문장 재추출 포함'
                : ''}
            </summary>
            <div className={styles.diagBody}>
              <ProposalDiagnostics
                report={state.validation}
                record={diagnosticRecord}
              />
            </div>
          </details>
          <details className={styles.diagSection}>
            <summary>판단·적용 기록</summary>
            <div className={styles.diagBody}>
              <h3>사라진 관계 판단</h3>
              <ProposalActivity items={record.decisions} record={record} />
              <h3>요청·적용 기록</h3>
              <ProposalActivity items={record.events} record={record} />
              {Object.keys(record.applications).map(
                (id: string, index: number): JSX.Element => (
                  <Button
                    key={id}
                    variant="secondary"
                    disabled={state.busy}
                    onClick={(): void => {
                      void session.run({
                        ...session.requestFields(),
                        operation: 'receipt',
                        input: {
                          proposal_id: record.proposal_id,
                          request_id: id,
                        },
                      });
                    }}
                  >
                    적용 기록 {index + 1} 확인
                  </Button>
                ),
              )}
            </div>
          </details>
          <details
            open={!selected || !record.basis.previous.source || !currentSource}
          >
            <summary>원문 전체 비교</summary>
            <div className={styles.pair}>
              <section>
                <h3>
                  이전 그래프의 근거 ·{' '}
                  {record.basis.previous.source ? '원문 확보' : '원문 미확보'}
                </h3>
                <pre>{sourceText(record.basis.previous.source)}</pre>
                <details>
                  <summary>이전 추출 내용</summary>
                  <ProposalGraphDetails graph={record.basis.previous.graph} />
                </details>
              </section>
              <section>
                <h3>이번 추출의 전체 원문</h3>
                <pre>{sourceText(currentSource)}</pre>
                <details>
                  <summary>전체 추출 내용과 맥락</summary>
                  <ProposalRecordDetails record={record} />
                </details>
              </section>
            </div>
          </details>
          <Button variant="secondary" disabled={state.busy} onClick={reread}>
            현재 추출 결과 다시 읽기
          </Button>
          {session.forms.submit.size > 0 && (
            <details>
              <summary>보존된 이전 편집 입력</summary>
              {[...session.forms.submit.entries()].map(
                (
                  [key, draft]: [string, SubmitFields],
                  index: number,
                ): JSX.Element => {
                  const graph = parseObject(draft.whole);
                  return (
                    <details key={key}>
                      <summary>이전 편집 입력 {index + 1}</summary>
                      {graph ? (
                        <ProposalGraphDetails graph={graph} />
                      ) : (
                        <pre>{draft.whole}</pre>
                      )}
                    </details>
                  );
                },
              )}
            </details>
          )}
          {saved && (
            <StatusNotice title="그래프 저장 증거 확인">
              새 버전이 저장되었습니다. 새 관계 검토와 명시 범위 완료는
              별도입니다.
            </StatusNotice>
          )}
          {saved && (
            <StatusNotice title="반영 요청 확인">
              저장이 확인되었습니다.
              {cleanupFailed && (
                <p>
                  저장은 완료되었으며 임시 파일 정리에 문제가 있습니다. 같은
                  저장을 반복하지 마세요.
                </p>
              )}
            </StatusNotice>
          )}
          {completions.length > 0 && (
            <section>
              <h2>명시 범위 완료 기록</h2>
              <p>
                기록된 사라진 관계 처리·선택 주장만 완료했습니다. 전체 문서와
                다른 주장의 승인으로 확대하지 않습니다.
              </p>
              <ProposalActivity items={completions} record={record} />
            </section>
          )}
        </div>
      </div>
    </section>
  );
}

/** 연결·계정·관점·정책별 세션을 분리하며 늦은 응답이 다른 화면에 섞이지 않게 합니다. */
export function ReviewAnalysisProposals({
  gateway,
  executionGateway,
  initialDocument = '',
  initialProposalId = '',
}: ReviewAnalysisProposalsProps): JSX.Element {
  const { current, error, retry, refreshScope } = useProposalSession(
    gateway,
    executionGateway,
    initialDocument,
    initialProposalId,
  );
  if (!current)
    return (
      <section className={styles.loading}>
        <StatusNotice
          tone={error ? 'error' : 'info'}
          title={error ? '추출 결과 연결 확인' : '현재 연결 확인 중'}
        >
          {error ?? '허용된 사용자와 작업 공간을 확인합니다.'}
        </StatusNotice>
        {error && (
          <div className={styles.toolbar}>
            <Link to="/settings">연결하기</Link>
            <Button variant="secondary" onClick={retry}>
              다시 확인
            </Button>
          </div>
        )}
      </section>
    );
  return (
    <ProposalWorkspace
      key={current.key}
      session={current.session}
      initialProposalId={initialProposalId}
      onRefreshScope={refreshScope}
    />
  );
}
