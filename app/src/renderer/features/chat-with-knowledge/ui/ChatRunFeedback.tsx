import type { QuestionCommentary } from '@contracts/questionRuns.contract';
import type { JSX } from 'react';
import { Link } from 'react-router';
import { StatusNotice } from '@renderer/shared/ui/StatusNotice';
import type { KnowledgeChatModel } from '../model/useKnowledgeChat';
import type { ChatRunNotice as ChatRunNoticeValue } from '../model/chatState';
import {
  chatRunCommentaries,
  chatRunFailure,
  chatRunProgress,
} from '../model/chatRunFeedback';
import { AssistantMessage } from './AssistantMessage';
import { ChatAnswer } from './ChatAnswer';
import styles from './KnowledgeChat.module.scss';
import { Bot, CircleCheck, History, RotateCcw } from 'lucide-react';
import {
  Alert,
  AlertActions,
  AlertDescription,
  AlertTitle,
  Button,
  Trace,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from '@renderer/shared/ui/kit';

type Problem =
  | 'pending'
  | 'uncertain'
  | 'connection'
  | 'recovery'
  | 'failed'
  | 'other';
/** 앱을 다시 열어 실행 상세의 로컬 오류가 없어도 보호 저장한 같은 실행의 분류를 씁니다. */
function currentRunErrorCode(model: KnowledgeChatModel): string | null {
  return (
    model.run?.local.errorCode ??
    model.thread.runNotices.find(
      (notice: ChatRunNoticeValue): boolean => notice.runId === model.run?.id,
    )?.errorCode ??
    null
  );
}
/** 저장 결과를 먼저 확인해야 할 때에는 새 실행이나 연결 안내보다 우선한다. */
export function chatProblem(
  model: KnowledgeChatModel,
  uncertain: boolean,
  failed: boolean,
  unavailable: boolean,
): Problem | null {
  if (model.pending) return 'pending';
  if (uncertain) return 'uncertain';
  if (model.recoveryNotice) return 'recovery';
  if (failed) {
    const code = currentRunErrorCode(model);
    return chatRunFailure(code).connection || (!code && unavailable)
      ? 'connection'
      : 'failed';
  }
  return model.error ? 'other' : null;
}
type FeedbackProps = {
  model: KnowledgeChatModel;
  working: boolean;
  running: boolean;
  preview: string;
  problem: Problem | null;
  disabled: boolean;
  showRetry: boolean;
};
const titles: Record<Problem, string> = {
  pending: '저장 결과를 확인해야 해요',
  uncertain: '저장 결과를 확인해야 해요',
  connection: 'AI 실행 환경을 확인해 주세요',
  recovery: '초안 보관 상태를 확인해 주세요',
  failed: '답변을 만들지 못했어요',
  other: '대화 작업을 완료하지 못했어요',
};
type FailureAction = { label: string } & (
  | { command: 'confirm' | 'diagnose' | 'retry' | 'refresh' }
  | { to: string }
);
const failureActions = {
  confirm: { label: '같은 요청 확인', command: 'confirm' },
  connect: { label: 'AI 연결하기', to: '/settings?section=ai' },
  diagnose: { label: '연결 다시 확인', command: 'diagnose' },
  retry: { label: '다시 묻기', command: 'retry' },
  sessions: { label: '진행 중 작업 보기', to: '/sessions' },
  refresh: { label: '저장 상태 다시 확인', command: 'refresh' },
  retryAnswer: { label: '답변 다시 시도', command: 'retry' },
} satisfies Record<string, FailureAction>;
type FailureActionId = keyof typeof failureActions;
type FailureProps = Pick<FeedbackProps, 'model' | 'disabled' | 'showRetry'> & {
  problem: Problem;
};
/** 오류 설명과 복구 동작을 제공하며 불확실한 저장을 자동 재시도하지 않는다. */
function FailureNotice({
  model,
  problem,
  disabled,
  showRetry,
}: FailureProps): JSX.Element {
  const errorCode = currentRunErrorCode(model);
  const failure = chatRunFailure(errorCode);
  const reasons = {
    pending:
      '이전 요청의 응답을 확인하지 못했어요. 같은 요청의 저장 상태를 먼저 확인해 주세요.',
    uncertain: '생성된 답변의 저장 여부를 확인하지 못했어요.',
    connection:
      model.runtime?.cliConnection?.message ||
      'AI 설정에서 연결 상태를 확인해 주세요.',
    recovery: model.recoveryNotice,
    failed: failure.message,
    other: model.error,
  };
  const fallback: FailureActionId[] = showRetry
    ? ['refresh', 'retryAnswer']
    : ['refresh'];
  // 상태별 행동과 순서를 명시하고 동일한 버튼·링크 조립은 한 번만 유지합니다.
  const actions: Record<Problem, FailureActionId[]> = {
    pending: ['confirm'],
    connection: ['connect', 'diagnose'],
    // 시안 CH-25: ‘다시 묻기’와 ‘진행 중 작업 보기’입니다.
    failed: showRetry ? ['retry', 'sessions'] : fallback,
    uncertain: fallback,
    recovery: fallback,
    other: fallback,
  };
  // 시안 CH-25: 답 자리 안에 오류 상자(아이콘 · 제목 · 이유)와 행동 단추를 함께 둡니다.
  return (
    <AssistantMessage>
      <Alert variant="destructive" role="alert" data-chat-run-failure>
        <Bot />
        <AlertTitle>
          {problem === 'failed' ? failure.title : titles[problem]}
        </AlertTitle>
        <AlertDescription>
          {problem === 'failed' || (problem === 'connection' && errorCode)
            ? failure.message
            : model.error || reasons[problem]}
        </AlertDescription>
        <AlertActions>
          {actions[problem].map(
            (id: FailureActionId, index: number): JSX.Element => {
              const action = failureActions[id];
              // 행동이 retry→refresh로 갱신돼도 같은 역할의 버튼과 키보드 초점을 유지합니다.
              const slot = index === 0 ? 'primary' : 'secondary';
              const variant = index === 0 ? 'default' : 'outline';
              return 'command' in action ? (
                <Button
                  key={slot}
                  size="sm"
                  variant={variant}
                  disabled={disabled}
                  onClick={(): void => {
                    void model[action.command]();
                  }}
                >
                  {/* 시안 CH-25: ‘다시 묻기’ 앞에 되돌림 그림을 둡니다. */}
                  {id === 'retry' && <RotateCcw aria-hidden="true" />}
                  {action.label}
                </Button>
              ) : (
                <Button key={slot} size="sm" variant={variant} asChild>
                  <Link to={action.to}>{action.label}</Link>
                </Button>
              );
            },
          )}
        </AlertActions>
      </Alert>
    </AssistantMessage>
  );
}
type ChatRunNoticeProps = {
  notice: ChatRunNoticeValue;
  /** 멈춘 질문을 입력 칸에 다시 채웁니다. 멈춘 답을 이어 쓰지는 않습니다. */
  onAsk?: () => void;
  askDisabled?: boolean;
};
/** 과거 실패·중단을 AI 답변으로 만들지 않고 해당 질문의 실행 상태로 읽습니다. */
export function ChatRunNotice({
  notice,
  onAsk,
  askDisabled = false,
}: ChatRunNoticeProps): JSX.Element {
  // 시안 CH-11 Checkpoint: 대화 흐름 안의 ‘멈춘 지점’ 구분선과 작은 행동 하나.
  if (notice.status === 'cancelled')
    return (
      <div
        role="status"
        data-chat-checkpoint
        className="flex items-center gap-3 text-xs text-muted-foreground"
      >
        <span aria-hidden="true" className="h-px flex-1 bg-border" />
        <History aria-hidden="true" className="size-3.5" />
        답변을 멈춘 지점
        {onAsk && (
          <Button
            variant="ghost"
            size="sm"
            className="h-7 px-2 text-xs"
            disabled={askDisabled}
            onClick={onAsk}
          >
            다시 묻기
          </Button>
        )}
        <span aria-hidden="true" className="h-px flex-1 bg-border" />
      </div>
    );
  const failure = chatRunFailure(notice.errorCode);
  return (
    <StatusNotice tone="warning" title={failure.title}>
      {failure.message}
    </StatusNotice>
  );
}
type ProgressProps = {
  message: string;
  commentaries: readonly QuestionCommentary[];
  stopping: boolean;
};
/** 시안 CH-10 Chain of Thought: 지금 단계는 빛이 흐르고, 끝난 단계는 확인 표시로 둡니다.
 * 단계는 AI가 공개한 작업 설명이며, 설명이 아직 없으면 진행 문구 한 줄만 보입니다. */
function AnswerProgress({
  message,
  commentaries,
  stopping,
}: ProgressProps): JSX.Element {
  const steps = commentaries.length;
  if (steps === 0)
    return (
      <ul role="status" data-chat-progress className="m-0 mb-3 list-none p-0">
        <li>
          <TraceLine status="running">
            <TraceTitle>{message}</TraceTitle>
          </TraceLine>
        </li>
      </ul>
    );
  return (
    <div role="status" data-chat-commentaries className="mb-3 grid gap-1">
      <TraceLine status={stopping ? undefined : 'running'}>
        <TraceTitle>
          {stopping ? message : `근거를 찾는 중 · ${steps}단계`}
        </TraceTitle>
      </TraceLine>
      <Trace className="ml-2 gap-2 border-l py-1 pl-4">
        {commentaries.map(
          (item: QuestionCommentary, index: number): JSX.Element => {
            const current = index === steps - 1 && !stopping;
            return (
              <TraceLine
                key={item.id}
                status={current ? 'running' : undefined}
                className="items-start"
              >
                <TraceIcon className="mt-0.5">
                  {current ? (
                    <span className="size-1.5 animate-pulse rounded-full bg-current" />
                  ) : (
                    <CircleCheck />
                  )}
                </TraceIcon>
                <span
                  data-chat-commentary
                  className={
                    'min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere]' +
                    (current ? ' shimmer' : '')
                  }
                >
                  {item.content}
                </span>
              </TraceLine>
            );
          },
        )}
      </Trace>
    </div>
  );
}
/** 생성 중 미리보기와 클라이언트의 오류·저장 상태를 구분해 표시합니다. */
export function ChatRunFeedback({
  model,
  working,
  running,
  preview,
  problem,
  disabled,
  showRetry,
}: FeedbackProps): JSX.Element {
  const run = model.run;
  // 새 질문 준비 중에는 이전 완료 실행이 남아 있을 수 있으므로 현재 요청 안내를 우선합니다.
  const preparing = model.busy && !running && Boolean(model.phase);
  const answerSaved =
    run !== null &&
    (run.answers.length > 0 ||
      run.receipts.some(
        (receipt: NonNullable<typeof run>['receipts'][number]): boolean =>
          receipt.saved === true,
      ));
  const showProgress = working && (preparing || !answerSaved);
  const message = preparing ? model.phase : chatRunProgress(run);
  const commentaries = chatRunCommentaries(run, preparing);
  return (
    <>
      {(showProgress || preview) && (
        <AssistantMessage>
          {showProgress && (
            <AnswerProgress
              message={message}
              commentaries={commentaries}
              stopping={run?.local.status === 'stopping'}
            />
          )}
          {preview && (
            <>
              {working && (
                <small
                  role="status"
                  className={styles.previewStatus}
                  data-chat-streaming
                >
                  <span className="shimmer">답변을 작성하고 있어요</span>
                </small>
              )}
              {!working && (
                <small className={styles.previewStatus}>
                  {run?.status === 'cancelled'
                    ? '중단 전 생성된 내용'
                    : run?.status === 'failed' || run?.local.status === 'failed'
                      ? '오류 전 생성된 내용'
                      : '응답 일부 · 저장 미확인'}
                </small>
              )}
              <ChatAnswer content={preview} />
            </>
          )}
        </AssistantMessage>
      )}
      {!working && problem && (
        <FailureNotice
          model={model}
          problem={problem}
          disabled={disabled}
          showRetry={showRetry}
        />
      )}
      {run?.answerReadError && (
        <StatusNotice variant="box" tone="warning">
          {run.answerReadError}
        </StatusNotice>
      )}
      {run?.local.cleanupWarning && (
        <StatusNotice variant="box" tone="warning">
          답변 처리 후 인증 임시 파일을 정리하지 못했어요. 설정에서 확인해
          주세요.
        </StatusNotice>
      )}
    </>
  );
}
