import { useEffect, useState, useSyncExternalStore } from 'react';
import type { JSX, ChangeEvent } from 'react';
import { Button } from '@renderer/shared/ui/Button';
import { StatusNotice } from '@renderer/shared/ui/StatusNotice';
import type {
  ProposalExecutionSession,
  ProposalExecutionState,
} from '../model/ProposalExecutionSession';
import { parseObject } from '../model/analysisProposal.schema';
import type { ProposalRecord } from '../model/analysisProposal.schema';
import { ProposalGraphDetails } from './ProposalGraphDetails';
import styles from './ReviewAnalysisProposals.module.scss';

type ProposalExecutionPanelProps = {
  execution: ProposalExecutionSession;
  record: ProposalRecord;
  disabled: boolean;
  onCompare: () => void;
};
const statusLabels = {
  idle: '로컬 실행 없음',
  running: '개인 AI 실행 중',
  stopping: '중단 처리 중',
  exited: '개인 실행 종료',
  failed: '개인 실행 실패',
};
const phaseLabels: Record<string, string> = {
  starting: '입력 준비',
  claimed: '실행 사용권 확인',
  extracting: '새 후보 생성',
  submitting_candidate: '추출 결과 제출',
  linking_candidate: '후보 연결',
  candidate_saved: '후보 저장 확인',
  semantic_check: '별도 의미 검사',
  submitting_diagnostics: '검사 보고 제출',
  linking_diagnostics: '검사 보고 연결',
  diagnostics_saved: '검사 보고 저장 확인',
  candidate_ready: '후보 저장 기록 확인',
  partial: '일부 단계 실패',
  cancelled: '중단됨',
  unconfirmed: '서버 저장 확인 필요',
  failed: '실행 실패',
  not_started: '서버 기록 조회',
  restored_receipt_check: '복원된 실행 기록 확인',
};
const serverStateLabels: Record<string, string> = {
  pending_reconcile: '실행 접수 확인 필요',
  ready: '실행 접수 확인됨',
  candidate_ready: '새 후보 저장 확인됨',
  cancelled: '실행 취소됨',
  superseded: '다른 실행이나 후보로 변경됨',
  basis_changed: '원문이나 입력 기준이 변경됨',
};
const sentenceErrors: Record<string, string> = {
  ai_invalid_result:
    'AI가 보낸 결과의 형식이 맞지 않습니다. 기존 추출안은 그대로입니다.',
  ai_input_limit:
    '한 문장의 길이가 개인 AI의 입력 한도를 넘었습니다. 원문과 추출안은 그대로입니다.',
  proposal_sentence_evidence_invalid:
    '선택한 문장의 인용과 맞지 않는 결과여서 추출안을 바꾸지 않았습니다.',
  proposal_sentence_changed:
    '선택한 문장이나 판본이 달라졌습니다. 현재 원문을 다시 확인해 주세요.',
  proposal_sentence_scope_invalid:
    '선택한 한 문장만 추출하는 실행인지 확인할 수 없어 중단했습니다.',
};
/** 확인된 서버 상태만 사용자 문구로 표시하고 알 수 없는 상태는 추정하지 않습니다. */
function serverState(value: unknown): string {
  return typeof value === 'string'
    ? (serverStateLabels[value] ?? '서버 기록 확인 필요')
    : '서버 기록 미확인';
}
/** 입력의 명시 실행과 실제 후보 확인 기록·부분 실패를 별도 표시합니다. */
export function ProposalExecutionPanel({
  execution,
  record,
  disabled,
  onCompare,
}: ProposalExecutionPanelProps): JSX.Element {
  const state = useSyncExternalStore(execution.subscribe, execution.snapshot);
  const focused = !!state.request?.sentence;
  const canRetryDocument = execution.canRetryDocument(record);
  const completed =
    !focused && state.detail?.server?.state === 'ready'
      ? canRetryDocument
      : execution.canPrepareNext();
  const startDisabled =
    disabled || state.busy || (!!state.request && !canRetryDocument);
  const [semanticCheck, setSemanticCheck] = useState(false);
  const running =
    state.detail?.local.status === 'running' ||
    state.detail?.local.status === 'stopping';
  useEffect((): (() => void) | undefined => {
    if (!running) return;
    const timer = setInterval((): void => {
      void execution.read();
    }, 1500);
    return (): void => clearInterval(timer);
  }, [execution, running]);
  const canRetrySentence =
    focused &&
    completed &&
    state.detail?.local.status === 'failed' &&
    state.detail.server?.state === 'ready' &&
    !state.error &&
    !state.detail.local.cleanupWarning &&
    record.active_execution_id === state.executionId;
  const failureMessage =
    (state.detail?.local.errorCode === 'ai_rate_limited'
      ? 'AI 사용 한도에 도달해 멈췄습니다. 기존 추출안은 그대로입니다. 사용량이 회복된 뒤 다시 실행해 주세요.'
      : undefined) ??
    (focused && state.detail?.local.errorCode
      ? sentenceErrors[state.detail.local.errorCode]
      : undefined) ??
    'AI 실행을 마치지 못했습니다. 연결 상태를 확인하고 같은 실행 기록을 조회해 주세요.';
  const activity = (
    <section className={styles.form} aria-label="개인 AI 재추출">
      {state.previous.length > 0 && (
        <details>
          <summary>이전 실행 · {state.previous.length}건</summary>
          <ol>
            {state.previous.map(
              (
                previous: ProposalExecutionState['previous'][number],
                index: number,
              ): JSX.Element => (
                <li key={index}>
                  {previous.detail
                    ? statusLabels[previous.detail.local.status]
                    : '실행 결과 미확인'}{' '}
                  · {serverState(previous.detail?.server?.state)}
                  {previous.detail?.local.cleanupWarning && (
                    <p>임시 파일 정리 경고가 있습니다.</p>
                  )}
                </li>
              ),
            )}
          </ol>
        </details>
      )}
      {!focused && (
        <details className={styles.executionPrepare} open={!record.submission}>
          <summary>개인 AI로 문서 전체 다시 추출</summary>
          <div className={styles.form}>
            <p>
              전체 원문·맥락·규약과 현재 후보를 기준으로 실행합니다. 결과는
              후보로 보관하며 적용과 사람 검토는 별도입니다.
            </p>
            <label className={styles.check}>
              <input
                type="checkbox"
                checked={semanticCheck}
                disabled={startDisabled}
                onChange={(event: ChangeEvent<HTMLInputElement>): void =>
                  setSemanticCheck(event.target.checked)
                }
              />
              <span>새 후보의 별도 AI 의미 검사도 실행</span>
            </label>
            <Button
              disabled={startDisabled}
              onClick={(): void => {
                void execution.start(record, semanticCheck);
              }}
            >
              명시 AI 재추출 실행
            </Button>
          </div>
        </details>
      )}
      {state.error && (
        <StatusNotice tone="warning" title="실행 확인 필요">
          {state.error}
        </StatusNotice>
      )}
      {completed &&
        (!focused ||
          record.active_execution_id === state.executionId ||
          state.detail?.server?.state === 'superseded') && (
          <Button
            variant="secondary"
            onClick={(): void => execution.prepareNext(record)}
          >
            기록 보존 후 새 실행 준비
          </Button>
        )}
      {state.request && (
        <>
          <p role="status">
            {focused && '한 문장 다시 추출 · '}
            {state.detail
              ? statusLabels[state.detail.local.status]
              : '실행 접수 미확인'}{' '}
            ·{' '}
            {state.detail
              ? (phaseLabels[state.detail.local.phase] ?? '진행 기록 확인')
              : '같은 실행 기록을 조회해 주세요.'}
          </p>
          {state.detail?.local.errorCode && !canRetrySentence && (
            <p>{failureMessage}</p>
          )}
          {state.detail?.local.cleanupWarning && (
            <p>
              임시 인증 파일 정리 경고가 있습니다. 후보 저장 여부와 별도로
              확인해 주세요.
            </p>
          )}
          <Button
            variant="secondary"
            disabled={state.busy}
            onClick={(): void => {
              void execution.read();
            }}
          >
            같은 실행·후보 확인 기록 조회
          </Button>
          {!completed && (
            <Button
              variant="secondary"
              disabled={state.busy || state.detail?.local.status === 'stopping'}
              onClick={(): void => {
                void execution.cancel();
              }}
            >
              실행 중단 요청
            </Button>
          )}
          {state.detail?.local.preview && (
            <details>
              <summary>
                생성 중 미저장 미리보기
                {state.detail.local.previewTruncated ? ' · 일부 표시' : ''}
              </summary>
              {((): JSX.Element => {
                const graph = parseObject(state.detail.local.preview);
                return graph ? (
                  <ProposalGraphDetails graph={graph} />
                ) : (
                  <p>
                    새 후보를 작성하고 있습니다. 저장 확인 후 전체 내용을 비교할
                    수 있습니다.
                  </p>
                );
              })()}
            </details>
          )}
          {state.detail?.server && (
            <p>서버 확인: {serverState(state.detail.server.state)}</p>
          )}
          {!focused && (
            <p>
              프로세스 종료만으로 후보 저장을 확정하지 않습니다. 의미 검사 실패
              뒤에도 저장된 후보가 있을 수 있습니다.
            </p>
          )}
          <Button disabled={state.busy || running} onClick={onCompare}>
            현재 후보 조회·이전 결과와 비교
          </Button>
        </>
      )}
    </section>
  );
  if (canRetrySentence)
    return (
      <>
        <StatusNotice tone="warning" title="한 문장을 다시 추출하지 못했습니다">
          {failureMessage} 문장을 확인하고 ‘다시 추출’을 누르세요.
        </StatusNotice>
        <details>
          <summary>중단된 실행 기록</summary>
          {activity}
        </details>
      </>
    );
  if (
    focused &&
    completed &&
    !state.error &&
    !state.detail?.local.errorCode &&
    !state.detail?.local.cleanupWarning &&
    state.detail?.server?.state === 'candidate_ready' &&
    record.active_execution_id === state.executionId
  )
    return (
      <details>
        <summary>한 문장 재추출 기록</summary>
        {activity}
      </details>
    );
  return activity;
}
