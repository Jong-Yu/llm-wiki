import type {
  QuestionCommentary,
  QuestionSession,
} from '@contracts/questionRuns.contract';
import { useQuery } from '@tanstack/react-query';
import type { QueryFunctionContext } from '@tanstack/react-query';
import { useReadQueries } from '@renderer/shared/lib/readQueries';
import { questionReviews } from '../api/knowledgeChat.api';
import type { QuestionReview } from '../api/knowledgeChat.api';
import { useEffect, useState } from 'react';
import type { JSX } from 'react';
import { documentDisplayName } from '@renderer/domains/documents';
import { isDocumentPath } from '@contracts/documents.contract';
import type { QuestionEvidence } from '@contracts/questionRuns.contract';
import { chatTurns } from '../model/chatState';
import type { ChatTurn } from '../model/chatState';
import { splitQuestion } from '../model/externalMaterial';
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
import {
  Bot,
  CircleCheck,
  History,
  RotateCcw,
  ArrowRight,
  FileText,
  Settings,
  KeyRound,
  Circle,
  Search,
  ChevronDown,
  LoaderCircle,
} from 'lucide-react';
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

const MINUTE_MS = 60_000;
/** 시험한 일반 질문 1,530개 중 약 96%가 이 시간 안에 끝났습니다. */
const SLOW_ANSWER_MS = 3 * MINUTE_MS;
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
  session: QuestionSession;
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
type FailureProps = Pick<
  FeedbackProps,
  'session' | 'model' | 'disabled' | 'showRetry'
> & {
  problem: Problem;
};
type SaveStatusProps = Pick<FeedbackProps, 'model' | 'disabled'> & {
  problem: 'pending' | 'uncertain';
};

/**
 * 질문이나 답변이 저장됐는지 끝내 확인하지 못해 다음 질문이 잠긴 때에만 입력칸 위에서 알립니다.
 * 같은 요청의 수신 기록만 읽으며 작업이나 답변을 다시 보내지 않습니다.
 */
export function ChatSaveStatus({
  model,
  disabled,
  problem,
}: SaveStatusProps): JSX.Element | null {
  const [checking, setChecking] = useState(false);
  const [missed, setMissed] = useState(false);
  const pending = problem === 'pending';
  if (model.busy && !checking) return null;
  /** 버튼으로 조회한 시간에만 확인 중 표시를 켭니다. 확인되면 이 안내는 사라집니다. */
  async function check(): Promise<void> {
    if (checking || disabled) return;
    setChecking(true);
    try {
      if (pending) await model.confirm();
      else await model.refresh();
    } finally {
      setChecking(false);
      setMissed(true);
    }
  }
  const target =
    model.pending?.step === 'artifact'
      ? '파일이'
      : pending || model.thread.startUnconfirmed
        ? '질문이'
        : '답변이';
  return (
    <StatusNotice
      variant="box"
      tone="warning"
      className={styles.footerNotice}
      data-chat-save-status
      action={
        <Button
          size="sm"
          variant="outline"
          disabled={disabled || checking}
          onClick={(): void => {
            void check();
          }}
        >
          {checking && <LoaderCircle className="animate-spin" />}
          {checking ? '확인하는 중' : '다시 확인'}
        </Button>
      }
    >
      {missed && !checking
        ? model.error || '아직 확인하지 못했어요. 잠시 뒤 다시 확인해 주세요.'
        : `${target} 저장됐는지 확인하지 못했어요. 확인하면 이어서 질문할 수 있어요.`}
    </StatusNotice>
  );
}

const reviewLabels = new Map([
  ['unreviewed', 'AI 추출'],
  ['accept', '승인'],
  ['edit', '수정'],
  ['reject', '반려'],
  ['defer', '보류'],
  ['policy', '정책'],
]);

/** 검토 읽기 제한은 미판단 수와 다릅니다. 실제 질문에 쓰인 문서에서 검토할 수 있게 합니다. */
function TemplateReviewNotice({
  session,
  model,
  disabled,
}: Pick<FeedbackProps, 'session' | 'model' | 'disabled'>): JSX.Element {
  const run = model.run;
  const question = chatTurns(model.conversation).find(
    (item: ChatTurn): boolean =>
      item.id === run?.questionTurnId && item.role === 'user',
  );
  const template = question
    ? splitQuestion(question.content).registeredTemplate
    : null;
  const documents =
    run?.evidence.filter(
      (entry: QuestionEvidence): boolean =>
        entry.kind === 'document' && isDocumentPath(entry.label),
    ) ?? [];
  const { cache, snapshot } = useReadQueries();
  const reviews = useQuery({
    queryKey: cache.key('chat-question-reviews', session, run?.id, documents),
    enabled: documents.length > 0 && !snapshot.failure,
    retry: false,
    queryFn: ({
      signal,
    }: QueryFunctionContext): ReturnType<typeof questionReviews> =>
      questionReviews(session, documents, signal),
  });
  const summary =
    reviews.isError || snapshot.failure ? undefined : reviews.data;
  const canRepeat =
    !!template &&
    !!run &&
    run.id === model.thread.runId &&
    run.questionTurnId === model.thread.questionTurnId &&
    run.answers.length === 0 &&
    !run.receipts.some(
      (receipt: NonNullable<typeof run>['receipts'][number]): boolean =>
        receipt.saved !== false,
    );
  return (
    <AssistantMessage>
      <div className="grid gap-3" data-chat-run-failure>
        <p role="alert">
          {template
            ? `‘${template.template.name}’ 양식에 적용할`
            : '자료에 적용된'}{' '}
          검토 판단을 모두 확인하지 못해 작성을 멈췄습니다. 질문과 첨부는 남아
          있습니다.
        </p>
        <section
          className="grid gap-2 rounded-lg border p-4"
          aria-label="답변 전 검토"
        >
          <div className="flex items-center justify-between gap-2 text-sm">
            <h3 className="m-0 font-semibold">답변 전에 확인할 관계</h3>
            {summary && summary.total > 0 && (
              <span className="rounded-full bg-warning-soft px-2 py-0.5 text-xs">
                {summary.incomplete ? '조회한 관계 중 ' : ''}판단 대기{' '}
                {summary.awaiting}
              </span>
            )}
          </div>
          {reviews.isFetching && !summary && (
            <span role="status" className="text-xs text-muted-foreground">
              질문에 쓰인 자료를 확인하고 있습니다.
            </span>
          )}
          {!!summary?.rows.length && (
            <ul className="m-0 grid max-h-32 list-none gap-0.5 overflow-auto p-0">
              {summary.rows.map((item: QuestionReview): JSX.Element => {
                const decision = item.awaiting
                  ? '판단 대기'
                  : (reviewLabels.get(item.decision) ?? '검토 기록');
                return (
                  <li key={JSON.stringify([item.document, item.id])}>
                    <Link
                      className="focus-ring flex items-center gap-2 rounded-md px-1 py-0.5 text-sm text-foreground! no-underline! hover:underline!"
                      title={documentDisplayName(item.document)}
                      to={
                        '/ontology?' +
                        new URLSearchParams({
                          path: item.document,
                          document: item.document,
                          view: 'detail',
                          claim: item.id,
                        })
                      }
                    >
                      {item.awaiting ? (
                        <Circle
                          aria-hidden
                          className="size-3.5 shrink-0 text-warning"
                        />
                      ) : (
                        <CircleCheck
                          aria-hidden
                          className="size-3.5 shrink-0 text-muted-foreground"
                        />
                      )}
                      <span className="min-w-0 flex-1 break-words">
                        {item.title}
                      </span>
                      <span className="text-xs text-muted-foreground">
                        {decision}
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
          {summary && summary.total > summary.rows.length && (
            <p className="text-xs text-muted-foreground">
              확인한 {summary.total}건 중 {summary.rows.length}건을 표시합니다.
            </p>
          )}
          {documents.length > 0 && (
            <details open={!summary?.rows.length && !reviews.isFetching}>
              <summary className="cursor-pointer text-sm text-muted-foreground">
                질문에 쓰인 문서 {documents.length}개
              </summary>
              <ul className="m-0 grid max-h-36 list-none gap-1 overflow-auto p-0">
                {documents.map((item: QuestionEvidence): JSX.Element => (
                  <li key={item.label}>
                    <Link
                      data-slot="question-evidence-link"
                      className="focus-ring flex items-center gap-2 rounded-md py-1 text-sm text-foreground no-underline underline-offset-4 hover:underline"
                      to={`/ontology?${new URLSearchParams({ path: item.label, document: item.label, view: 'reviews' })}`}
                    >
                      <FileText className="size-4 shrink-0 text-muted-foreground" />
                      {documentDisplayName(item.label)}
                    </Link>
                  </li>
                ))}
              </ul>
            </details>
          )}
          {(summary?.incomplete || reviews.isError) && (
            <p className="text-xs text-muted-foreground">
              일부 문서는 질문 당시의 판단을 확인할 수 없습니다.
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button asChild size="sm">
              <Link
                to={
                  documents.length === 1
                    ? `/review?document=${encodeURIComponent(documents[0].label)}`
                    : '/review'
                }
              >
                할 일에서 판단 <ArrowRight />
              </Link>
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={disabled}
              onClick={(): void => {
                void model.retry();
              }}
            >
              다시 묻기
            </Button>
          </div>
        </section>
        {canRepeat && (
          <Button
            className="w-fit"
            size="sm"
            variant="outline"
            disabled={disabled}
            onClick={(): void => {
              void model.askWithoutTemplate();
            }}
          >
            템플릿 없이 답하기
          </Button>
        )}
      </div>
    </AssistantMessage>
  );
}

/** 오류 설명과 복구 동작을 제공하며 불확실한 저장을 자동 재시도하지 않는다. */
function FailureNotice({
  session,
  model,
  problem,
  disabled,
  showRetry,
}: FailureProps): JSX.Element {
  const errorCode = currentRunErrorCode(model);
  const failure = chatRunFailure(errorCode);
  const loginRequired =
    errorCode === 'ai_login_required' ||
    errorCode === 'ai_authentication_failed' ||
    errorCode === 'ai_session_credentials_unavailable';
  if (problem === 'failed' && errorCode === 'question_source_judgments_unread')
    return (
      <TemplateReviewNotice
        session={session}
        model={model}
        disabled={disabled}
      />
    );
  if (problem === 'connection' && loginRequired)
    return (
      <div
        data-chat-run-failure
        role="alert"
        className="mx-auto grid justify-items-center gap-2 py-5 text-center"
      >
        <div className="grid size-12 place-items-center rounded-xl bg-muted text-muted-foreground">
          <KeyRound aria-hidden className="size-6" />
        </div>
        <h2 className="text-lg font-semibold">AI 로그인이 풀렸습니다</h2>
        <p className="text-sm text-muted-foreground">
          다시 로그인하면 이 질문을 이어서 보낼 수 있습니다.
        </p>
        <Button size="sm" asChild>
          <Link to="/settings?section=ai">
            <Settings />
            다시 로그인
          </Link>
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={disabled}
          onClick={(): void => {
            void model.diagnose();
          }}
        >
          연결 다시 확인
        </Button>
      </div>
    );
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
      {problem === 'failed' && model.run && (
        <div className="mb-3 grid gap-2 text-sm text-muted-foreground">
          {model.run.evidence.some(
            (item: QuestionEvidence): boolean => item.kind === 'document',
          ) && (
            <p className="flex items-center gap-2">
              <Search className="size-4" />
              위키 검색 · 문서{' '}
              {
                new Set(
                  model.run.evidence
                    .filter(
                      (item: QuestionEvidence): boolean =>
                        item.kind === 'document',
                    )
                    .map((item: QuestionEvidence): string => item.label),
                ).size
              }
              개
            </p>
          )}
          <details className="group">
            <summary className="flex cursor-pointer list-none items-center gap-2 text-destructive">
              <Bot className="size-4" />
              AI 실행 실패{' '}
              <ChevronDown className="size-3.5 group-open:rotate-180" />
            </summary>
            <div className="mt-2 rounded-md border bg-muted/40 p-3 text-xs">
              {errorCode === 'ai_incomplete_turn' ? (
                <p>
                  AI 프로그램이 답변 완료 신호를 보내기 전에 종료되었습니다.
                </p>
              ) : (
                <p>{failure.title}</p>
              )}
              {errorCode && /^ai_[a-z_]{1,64}$/u.test(errorCode) && (
                <code>{errorCode}</code>
              )}
            </div>
          </details>
        </div>
      )}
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
/** 과거 실패·중단을 AI 답변으로 만들지 않고 해당 질문의 실행 상태로 읽습니다.
 * 답 자리와 같은 아래 여백을 두어 다음 질문과 붙지 않게 합니다. */
export function ChatRunNotice({
  notice,
  onAsk,
  askDisabled = false,
}: ChatRunNoticeProps): JSX.Element {
  // 시안 CH-11 Checkpoint: 대화 흐름 안의 ‘멈춘 지점’ 구분선과 작은 행동 하나.
  if (notice.status === 'cancelled')
    return (
      <AssistantMessage>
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
      </AssistantMessage>
    );
  const failure = chatRunFailure(notice.errorCode);
  return (
    <AssistantMessage>
      <StatusNotice tone="warning" title={failure.title}>
        {failure.message}
      </StatusNotice>
    </AssistantMessage>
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
      <div role="status" data-chat-progress className="mb-3">
        <TraceLine status="running">
          <TraceTitle>{message}</TraceTitle>
        </TraceLine>
      </div>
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
type SlowAnswerProps = { startedAt: string; onStop: () => void };
/** 답변은 시간으로 끊지 않으므로(D-238) 오래 걸리면 지난 시간과 멈추는 방법만 알립니다. */
function SlowAnswer({
  startedAt,
  onStop,
}: SlowAnswerProps): JSX.Element | null {
  const [now, setNow] = useState((): number => Date.now());
  const elapsed = Math.max(0, now - Date.parse(startedAt));
  useEffect((): (() => void) => {
    const timer = setTimeout(
      (): void => setNow(Date.now()),
      MINUTE_MS - (elapsed % MINUTE_MS),
    );
    return (): void => clearTimeout(timer);
  }, [elapsed]);
  if (elapsed < SLOW_ANSWER_MS) return null;
  return (
    <div className={styles.slowAnswer} data-chat-slow>
      <span role="status">보통보다 오래 걸리고 있어요</span>
      <span>{Math.floor(elapsed / MINUTE_MS).toLocaleString()}분 지남</span>
      <Button
        size="sm"
        variant="outline"
        className="text-[13px]"
        onClick={onStop}
      >
        응답 중단
      </Button>
    </div>
  );
}
/** 생성 중 미리보기와 클라이언트의 오류·저장 상태를 구분해 표시합니다. */
export function ChatRunFeedback({
  session,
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
          {showProgress &&
            !preparing &&
            run?.local.status === 'running' &&
            run.local.startedAt && (
              <SlowAnswer
                key={run.local.startedAt}
                startedAt={run.local.startedAt}
                onStop={(): void => {
                  void model.cancel();
                }}
              />
            )}
        </AssistantMessage>
      )}
      {!working &&
        problem &&
        problem !== 'pending' &&
        problem !== 'uncertain' && (
          <FailureNotice
            session={session}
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
