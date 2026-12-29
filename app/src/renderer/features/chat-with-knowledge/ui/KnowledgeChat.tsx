import { questionSaveUncertain } from '@contracts/questionRuns.contract';
import { useTemplateCatalogQuery } from '@renderer/domains/templates';
import { templatesGateway } from '@renderer/platform/templates';
import { Icon } from '@renderer/shared/ui/Icon';
import type { AiEffort, AiProvider } from '@contracts/runtime.contract';
import { ConnectionNotice, EmptyState } from '@renderer/shared/ui/PageNotice';
import { useAiConnection } from '@renderer/platform/aiConnection';
import { getAiConnectionPresentation } from '@renderer/shared/lib/useAiConnection';
import { StatusNotice } from '@renderer/shared/ui/StatusNotice';
import { useEffect, useMemo, useLayoutEffect, useRef, useState } from 'react';
import type { JSX, KeyboardEvent } from 'react';
import { Link } from 'react-router';
import { PanelLeft, PanelRight, Plus, Sparkles, Settings } from 'lucide-react';
import { HeaderActions } from '@renderer/shared/lib/headerActions';
import { chatTitleKey, useRouteTitle } from '@renderer/shared/lib/routeTitle';
import { Button as KitButton, Hint } from '@renderer/shared/ui/kit';
import { useWorkspaceActivity } from '@renderer/shared/lib/workspaceActivity';
import { loadChatAccess } from '../api/knowledgeChat.api';
import type { ChatAccess } from '../api/knowledgeChat.api';
import { useKnowledgeChat } from '../model/useKnowledgeChat';
import {
  buildChatTranscript,
  visibleChatMessages,
} from '../model/chatTranscript';
import type { ChatMessage } from '../model/chatTranscript';
import { selectEvidenceView } from '../model/evidenceView';
import type { AddResult } from '../model/attachments';
import { useAnswerDownload } from './useAnswerDownload';
import { useAnswerScroll } from './useAnswerScroll';
import { useQuestionScope } from './useQuestionScope';
import { useChatNavigation } from '../model/useChatNavigation';
import { attachChatFiles } from '../api/attachChatFiles';
import {
  supportsAttachmentDrop,
  supportsFileAttachment,
} from '@renderer/platform/attachments';
import { splitOutputDirective } from '../model/outputIntent';
import {
  registeredTemplateId,
  splitTemplateResult,
} from '../model/templateSnapshot';
import { chatRunActive, chatRunAnswered } from '../model/chatState';
import type { ChatThread, ChatTurn } from '../model/chatState';
import {
  chatLocationForThread,
  chatLocationSearch,
} from '../model/chatNavigation';
import type { ChatLocation } from '../model/chatNavigation';
import { useServerUnreachable } from '@renderer/shared/lib/serverReachability';
import {
  ChatRunFeedback,
  ChatSaveStatus,
  chatProblem,
} from './ChatRunFeedback';
import { splitQuestion } from '../model/externalMaterial';
import { sessionContinuationHint } from '../model/sessionContinuation';
import { ChatComposer } from './ChatComposer';
import { ChatClarification } from './ChatClarification';
import { ChatQuestionMessage } from './ChatQuestionMessage';
import { useChatPanes } from './useChatPanes';
import { ChatHistoryPanel } from './ChatHistoryPanel';
import { TemplatePicker } from './TemplatePicker';
import { useConversationStatus } from '../model/useConversationStatus';
import { ChatEvidencePanel } from './ChatEvidencePanel';
import { SkeletonBar } from '@renderer/shared/ui/Skeleton';
import { ChatSkeleton } from './ChatSkeleton';
import composerStyles from './ChatComposer.module.scss';
import styles from './KnowledgeChat.module.scss';
import { ChatNotFound } from './ChatNotFound';
import type { RecentThread } from './ChatNotFound';
import { ChatTranscript } from './ChatTranscript';

type KnowledgeChatProps = {
  onArtifact: (id: string) => void;
  location: ChatLocation;
  onNavigate: (location: ChatLocation, replace?: boolean) => void;
};
type ConnectedKnowledgeChatProps = KnowledgeChatProps & { access: ChatAccess };
/** 빈 화면에서 눌러 입력창에 채우는 예시 질문입니다. 보내지는 않습니다. */
const EXAMPLE_QUESTIONS: readonly string[] = [
  '최근에 바뀐 문서가 뭐야?',
  '두 문서를 비교해 줘',
  '이 위키에 어떤 내용이 있어?',
  '판단 대기 관계를 정리해 줘',
];

export function KnowledgeChat({
  onArtifact,
  location,
  onNavigate,
}: KnowledgeChatProps): JSX.Element {
  const [access, setAccess] = useState<ChatAccess | null>(null);
  const [error, setError] = useState('');
  useEffect((): (() => void) => {
    let active = true;
    let serial = 0;
    /** 창으로 돌아오면 현재 인증 범위를 다시 확인합니다. */
    async function check(): Promise<void> {
      const request = ++serial;
      try {
        const next = await loadChatAccess();
        if (!active || request !== serial) return;
        setAccess((previous: ChatAccess | null): ChatAccess =>
          JSON.stringify(previous) === JSON.stringify(next)
            ? (previous ?? next)
            : next,
        );
        setError('');
      } catch (reason: unknown) {
        if (active && request === serial) {
          setAccess(null);
          setError(
            reason instanceof Error
              ? reason.message
              : '연결을 확인하지 못했습니다.',
          );
        }
      }
    }
    void check();
    window.addEventListener('focus', check);
    window.addEventListener('wiki-connection-changed', check);
    return (): void => {
      active = false;
      window.removeEventListener('focus', check);
      window.removeEventListener('wiki-connection-changed', check);
    };
  }, []);
  if (error)
    return (
      <EmptyState
        title="작업 공간을 연결해 주세요"
        description={error}
        action={
          <KitButton asChild variant="outline" size="sm">
            <Link to="/settings">연결하기</Link>
          </KitButton>
        }
      />
    );
  if (!access)
    return (
      <p className={styles.connectionEmpty} role="status">
        현재 작업 공간을 확인하고 있습니다.
      </p>
    );
  return (
    <ConnectedKnowledgeChat
      key={JSON.stringify(access.session)}
      access={access}
      onArtifact={onArtifact}
      location={location}
      onNavigate={onNavigate}
    />
  );
}
/** 대화·목록·근거를 같은 화면에서 탐색하며 대상 선택과 복귀 위치를 주소로 유지합니다. */
function ConnectedKnowledgeChat({
  access,
  onArtifact,
  location,
  onNavigate,
}: ConnectedKnowledgeChatProps): JSX.Element {
  const active = useWorkspaceActivity();
  const activity = useRef(active);
  useLayoutEffect((): void => {
    activity.current = active;
  }, [active]);
  /** 이전 실행의 산출물 저장 확인이 끝나도 다른 화면을 보고 있으면 이동하지 않습니다. */
  function artifactSaved(id: string): void {
    if (activity.current) onArtifact(id);
  }
  const chat = useKnowledgeChat(access, artifactSaved, clearRunSelection);
  // 저장된 답변의 인용은 남기고, 새 질문 아래에는 같은 질문의 실행 상태만 표시합니다.
  const model =
    chat.submittedQuestion &&
    chat.submittedQuestion.id !== chat.run?.questionTurnId
      ? { ...chat, run: null }
      : chat;
  const { downloadError, setDownloadError, downloading, downloadAnswer } =
    useAnswerDownload(access, model);
  const templates = useTemplateCatalogQuery(access.session, templatesGateway);
  const [templatePickerOpen, setTemplatePickerOpen] = useState(false);
  const { navigationError, locationMatches } = useChatNavigation({
    model,
    location,
    active,
    activity,
    onNavigate,
  });
  const textarea = useRef<HTMLTextAreaElement>(null);
  const [blockedRunId, setBlockedRunId] = useState<string | null>(null);
  const { turns } = model;
  const running = chatRunActive(model.run);
  // 아직 저장되지 않은 생성 중 답변입니다. 저장된 답변이 생기면 비워 두 번 보이지 않게 합니다.
  const livePreview =
    model.run?.local.preview && !chatRunAnswered(model.run)
      ? registeredTemplateId(model.thread.template)
        ? splitTemplateResult(model.run.local.preview).body
        : splitOutputDirective(model.run.local.preview).body
      : '';
  const uncertainRun = model.run !== null && questionSaveUncertain(model.run);
  const uncertain = model.thread.startUnconfirmed || uncertainRun;
  const loading = model.loading || !model.ready;
  const disabled =
    model.busy || loading || model.invalidScope || !locationMatches;
  // 같은 동작은 본문·예시·모델·범위 제어에서 같은 잠금 판단을 재사용합니다.
  const actionsDisabled = disabled || running;
  const pending = model.pending !== null;
  const scopeDisabled = actionsDisabled || pending || uncertain;
  const modelDisabled = scopeDisabled || !!model.clarification;
  const transcript = useMemo(
    (): ChatMessage[] => buildChatTranscript(turns, chat.run?.answers ?? []),
    [turns, chat.run?.answers],
  );
  const { mention, scope } = useQuestionScope({
    session: access.session,
    model,
    transcript,
    active,
    disabled: modelDisabled,
  });
  // 연결 여부는 다른 화면과 같은 공통 훅으로 판단합니다. 진단 점검 항목은 실패 사유 안내에만 씁니다.
  const ai = useAiConnection();
  const serverUnreachable = useServerUnreachable();
  const aiUnavailable = ai.status === 'required';
  const canWrite = access.permissions.includes('conversation_write');
  const draftChanged =
    model.thread.draft &&
    model.thread.draftRevision &&
    model.conversation &&
    model.thread.draftRevision !== model.conversation.revision;
  const sendableDraft =
    !draftChanged && !!model.thread.draft.trim() && !aiUnavailable && canWrite;
  const canSend = !scopeDisabled && sendableDraft;
  const waitingForRun = running && !uncertain && sendableDraft;
  const [pickedAnswers, setPickedAnswers] = useState<Record<string, string>>(
    {},
  );
  const visibleMessages = useMemo(
    (): ChatMessage[] =>
      visibleChatMessages(transcript, pickedAnswers, location.answer),
    [transcript, pickedAnswers, location.answer],
  );
  const panes = useChatPanes(
    location,
    !!location.answer,
    navigationError,
    onNavigate,
  );
  // 아직 보내지 않은 빈 대화는 목록에 쌓지 않습니다.
  const listedThreads = model.threads.filter(
    (item: ChatThread): boolean => !!item.conversationId || !!item.draft,
  );
  const status = useConversationStatus(
    access,
    listedThreads,
    navigationError ? null : model.thread,
    model.conversation?.revision ?? '',
    location.panel === 'history',
    active &&
      locationMatches &&
      panes.conversationVisible &&
      !loading &&
      model.conversation?.record.id === model.thread.conversationId
      ? visibleMessages
      : [],
  );
  // 주소가 사라진 경우 실제 저장한 대화만 서버의 마지막 변경 시각 순으로 안내합니다.
  const recentThreads = navigationError
    ? listedThreads
        .filter(
          (item: ChatThread): boolean =>
            !!item.conversationId &&
            item.conversationId !== location.conversationId,
        )
        .map((item: ChatThread): RecentThread => ({
          ...item,
          updated:
            status.summaries.get(item.conversationId ?? '')?.updated_at ?? '',
        }))
        .sort(
          (a: RecentThread, b: RecentThread): number =>
            (Date.parse(b.updated) || 0) - (Date.parse(a.updated) || 0),
        )
        .slice(0, 3)
    : [];
  const evidence = selectEvidenceView(transcript, location);
  const {
    workspace,
    historyButton,
    historyPane,
    conversationPane,
    evidencePane,
    rememberEvidence,
    layout,
    historyVisible,
    conversationVisible,
    evidenceVisible,
    setHistoryOpen,
    closeEvidence,
    openEvidence,
    rememberFocus,
  } = panes;
  const historyDrawer = historyVisible && layout === 'narrow';
  // 시안 CH-09: 고르지 않았으면 도구 기본값을 보입니다(Claude는 D-179의 빠르게, Codex는 보통).
  const effort: AiEffort =
    model.runtime?.settings.effort ??
    (model.runtime?.activeProvider === 'claude' ? 'low' : 'medium');
  const providerStatus = getAiConnectionPresentation(
    ai.provider === model.runtime?.activeProvider ? ai.level : 'unknown',
    '',
  ).word;
  const failedRun =
    model.run?.status === 'failed' || model.run?.local.status === 'failed';
  const answerCount = model.run?.answers.length ?? 0;
  const working =
    running || model.settling || (model.busy && Boolean(model.phase));
  // 답변 중과 자동 재조회 중에는 저장이 아직 끝나지 않은 것이 정상이므로 미확인으로 알리지 않습니다.
  const unconfirmed =
    model.thread.startUnconfirmed ||
    (uncertainRun && !running && !model.settling);
  const problem = chatProblem(model, unconfirmed, failedRun, aiUnavailable);
  const idle = !working && !aiUnavailable && !problem;
  // 시안 CH: 앱 머리글이 ‘AI 채팅 › 대화 제목’을 보입니다.
  useRouteTitle(
    chatTitleKey,
    navigationError
      ? '찾을 수 없음'
      : !locationMatches
        ? null
        : loading && model.thread.title === '새 대화'
          ? '대화 불러오는 중'
          : model.thread.title,
  );
  const connectFirst =
    aiUnavailable &&
    !problem &&
    !loading &&
    turns.length === 0 &&
    !model.submittedQuestion;
  const showStart =
    !disabled && idle && turns.length === 0 && !model.submittedQuestion;
  const showRetry =
    !model.submittedQuestion &&
    !!model.thread.questionTurnId &&
    !running &&
    !uncertainRun &&
    answerCount === 0 &&
    model.run?.status !== 'complete' &&
    model.run?.status !== 'cancelled';
  const { messages, awayFromLatest, rememberPosition, jumpToLatest } =
    useAnswerScroll(model, active);
  const latestMessage = transcript.at(-1);
  const latest = latestMessage?.turn;
  const latestSearch =
    latestMessage?.kind === 'answer' &&
    latestMessage.questionTurnId !== null &&
    latestMessage.questionTurnId === model.thread.questionTurnId
      ? model.thread.searchNotice
      : '';
  /** 후속 질문과 재시도는 같은 대화에서 이전 실행·답변을 고정한 주소 선택만 해제합니다. */
  function clearRunSelection(): void {
    if (
      activity.current &&
      (location.questionRunId ||
        location.answer ||
        location.evidence ||
        location.use)
    )
      onNavigate(
        {
          ...chatLocationForThread(model.thread),
          questionRunId: undefined,
          panel: location.panel,
        },
        true,
      );
  }
  /** 입력창에서 보낼 수 있는 질문만 전송합니다. */
  function sendQuestion(): void {
    if (!canSend) {
      // 답변이 먼저 보여도 실행이 끝날 때까지 초안만 유지하고 자동 전송하지 않습니다.
      if (waitingForRun && model.run) setBlockedRunId(model.run.id);
      return;
    }
    void model.send();
  }
  /** IME 조합 중 Enter는 질문 제출로 해석하지 않습니다. */
  function handleKey(event: KeyboardEvent<HTMLTextAreaElement>): void {
    if (
      event.key === 'Enter' &&
      !event.shiftKey &&
      !event.nativeEvent.isComposing &&
      !event.repeat
    ) {
      event.preventDefault();
      sendQuestion();
    }
  }
  /** 현재 대화의 근거 선택만 바꾸고 대화 입력이나 실행 상태는 건드리지 않습니다. */
  function selectEvidence(turn: ChatTurn, index?: number, use?: number): void {
    // 닫으면 누른 자리(본문 인용 번호 또는 아래 근거 칩)로 초점을 돌려줍니다.
    rememberEvidence(
      use === undefined
        ? `${turn.id}:${index === undefined ? 'all' : index}`
        : `${turn.id}:use:${use}`,
    );
    onNavigate({
      ...chatLocationForThread(model.thread),
      answer: turn.id,
      evidence: index === undefined ? 'all' : String(index),
      use: use === undefined ? undefined : String(use),
    });
  }
  /** 새 대화를 열고 입력칸에 초점을 둡니다. */
  function startNewChat(): void {
    const target = model.newChat();
    if (target) {
      onNavigate(chatLocationForThread(target));
      textarea.current?.focus();
    }
  }
  /** 명시 대화 선택은 허용된 전환일 때만 주소에 추가합니다. */
  function selectThread(id: string): void {
    const target = model.selectChat(id);
    if (target) onNavigate(chatLocationForThread(target));
  }
  if (model.invalidScope)
    return (
      <EmptyState
        title="현재 접근 권한을 확인해 주세요"
        description={model.error}
        detail="이전 작업 공간의 대화는 이 화면에서 숨겼습니다."
        action={
          <KitButton asChild variant="outline" size="sm">
            <Link to="/settings">연결하기</Link>
          </KitButton>
        }
      />
    );
  return (
    <section
      ref={workspace}
      className={styles.root}
      aria-label="AI 채팅"
      data-layout={layout}
      data-history={historyVisible}
      data-evidence={evidenceVisible}
    >
      {templatePickerOpen && !disabled && (
        <TemplatePicker
          session={access.session}
          templates={templates.data?.items ?? []}
          value={model.thread.template}
          notice={
            templates.error
              ? '등록한 템플릿을 읽지 못했습니다. 연결을 확인해 주세요.'
              : templates.isPending
                ? '템플릿을 읽고 있습니다.'
                : undefined
          }
          onChoose={(id: string): void => {
            model.setTemplate(id);
            setTemplatePickerOpen(false);
            textarea.current?.focus();
          }}
          onClose={(): void => {
            setTemplatePickerOpen(false);
            textarea.current?.focus();
          }}
        />
      )}
      {historyDrawer && (
        <button
          type="button"
          className={styles.historyBackdrop}
          data-slot="history-backdrop"
          tabIndex={-1}
          aria-label="목록 바깥에서 닫기"
          onClick={(): void => setHistoryOpen(false)}
        />
      )}
      <ChatHistoryPanel
        panelRef={historyPane}
        visible={historyVisible}
        narrow={layout === 'narrow'}
        disabled={disabled || !!model.pending}
        threads={listedThreads}
        mark={status.mark}
        summaries={status.summaries}
        selected={navigationError ? null : model.thread.id}
        onClose={(): void => setHistoryOpen(false)}
        onSelect={selectThread}
        onNew={startNewChat}
      />
      <div
        ref={conversationPane}
        tabIndex={-1}
        hidden={!conversationVisible && !historyDrawer}
        inert={historyDrawer}
        className={styles.column}
        data-start={showStart || connectFirst || undefined}
        onFocusCapture={rememberFocus}
      >
        {navigationError ? (
          // 시안 NF-02: 문서용 ‘찾을 수 없음’과 같은 모양(이유 · 최근 대화 · 새 대화)입니다.
          <ChatNotFound
            navigationError={navigationError}
            recentThreads={recentThreads}
            selectThread={selectThread}
            startNewChat={startNewChat}
          />
        ) : !locationMatches ? (
          <>
            <div className={styles.header} aria-hidden="true">
              <SkeletonBar shape="title" />
            </div>
            <div className={styles.messages}>
              <ChatSkeleton />
            </div>
            <div className={composerStyles.composer} aria-hidden="true">
              <SkeletonBar shape="title" />
            </div>
          </>
        ) : (
          <>
            <HeaderActions>
              {evidence && !evidenceVisible && (
                <Hint label="선택한 답변 근거 열기">
                  <KitButton
                    variant="ghost"
                    size="icon-sm"
                    aria-label="선택한 답변 근거 열기"
                    aria-expanded={evidenceVisible}
                    aria-controls="chat-evidence"
                    onClick={(): void => {
                      openEvidence();
                    }}
                  >
                    <PanelRight />
                  </KitButton>
                </Hint>
              )}
              {!historyVisible && (
                <Hint label="대화 목록">
                  <KitButton
                    variant="ghost"
                    size="icon-sm"
                    ref={historyButton}
                    aria-label="대화 목록 열기"
                    aria-expanded={historyVisible}
                    aria-controls="chat-history"
                    onClick={(): void => setHistoryOpen(true)}
                  >
                    <PanelLeft />
                  </KitButton>
                </Hint>
              )}
              <KitButton
                variant="outline"
                size="sm"
                disabled={disabled || !!model.pending}
                onClick={startNewChat}
              >
                <Plus />새 대화
              </KitButton>
            </HeaderActions>
            <div
              className={styles.messages}
              ref={messages}
              onScroll={rememberPosition}
              role="log"
              aria-label="질문과 답변"
              aria-live="polite"
              aria-relevant="additions"
            >
              {loading && <ChatSkeleton />}
              {connectFirst && (
                <div className="flex flex-col items-center gap-2 px-4 pt-5 text-center">
                  <div className="grid size-12 place-items-center rounded-xl bg-muted text-muted-foreground">
                    <Sparkles aria-hidden className="size-6" />
                  </div>
                  <h2 className="m-0 mt-2 text-base font-semibold">
                    AI를 연결하면 질문할 수 있습니다
                  </h2>
                  <p className="m-0 text-sm text-muted-foreground">
                    설정에서 AI 프로그램을 고르고 연결하세요.
                  </p>
                  <KitButton asChild size="sm" className="mt-2">
                    <Link to="/settings?section=ai">
                      <Settings />
                      설정에서 AI 연결
                    </Link>
                  </KitButton>
                </div>
              )}
              {showStart && (
                <div className="flex flex-1 flex-col items-center justify-center gap-4 p-8 text-center">
                  <div className="flex size-12 items-center justify-center rounded-xl bg-primary-soft text-primary [&_svg]:size-6">
                    <Sparkles aria-hidden="true" />
                  </div>
                  <div className="grid gap-1">
                    <h2 className="m-0 text-xl font-semibold">
                      무엇을 찾아볼까요?
                    </h2>
                    <p className="m-0 text-muted-foreground">
                      위키 문서에서 근거를 찾아 답합니다.
                    </p>
                  </div>
                  <div className="flex w-full max-w-form flex-wrap justify-center gap-2">
                    {EXAMPLE_QUESTIONS.map((text: string): JSX.Element => (
                      <KitButton
                        key={text}
                        variant="outline"
                        size="sm"
                        className="rounded-full"
                        disabled={actionsDisabled}
                        onClick={(): void => {
                          model.setDraft(text);
                          textarea.current?.focus();
                        }}
                      >
                        {text}
                      </KitButton>
                    ))}
                  </div>
                </div>
              )}
              <ChatTranscript
                visibleMessages={visibleMessages}
                model={model}
                failedRun={failedRun}
                working={working}
                problem={problem}
                actionsDisabled={actionsDisabled}
                textarea={textarea}
                setPickedAnswers={setPickedAnswers}
                location={location}
                onNavigate={onNavigate}
                access={access}
                latest={latest}
                downloading={downloading}
                selectedUse={evidence?.use}
                selectEvidence={selectEvidence}
                downloadAnswer={downloadAnswer}
                setDownloadError={setDownloadError}
              />
              {model.submittedQuestion && (
                <ChatQuestionMessage
                  key={model.submittedQuestion.id}
                  question={
                    model.clarification
                      ? {
                          question: model.submittedQuestion.content,
                          attachments: [],
                          template: null,
                          noEvidence: false,
                        }
                      : splitQuestion(model.submittedQuestion.content)
                  }
                />
              )}
              <ChatRunFeedback
                session={access.session}
                model={model}
                working={working}
                running={running}
                preview={livePreview}
                problem={problem}
                disabled={disabled}
                showRetry={showRetry}
              />
            </div>
            {showRetry && idle && (
              <StatusNotice
                variant="box"
                tone="info"
                className={styles.footerNotice}
                action={
                  <KitButton
                    variant="outline"
                    size="sm"

                    type="button"
                    disabled={disabled}
                    onClick={(): void => {
                      void model.retry();
                    }}
                  >
                    답변 요청
                  </KitButton>
                }
              >
                저장된 질문을 이어서 실행할 수 있어요.
              </StatusNotice>
            )}
            {draftChanged && (
              <StatusNotice
                variant="box"
                tone="info"
                className={styles.footerNotice}
                action={
                  <KitButton
                    variant="outline"
                    size="sm"

                    type="button"
                    disabled={disabled}
                    onClick={model.acknowledgeConversation}
                  >
                    갱신된 대화 확인 · 질문 유지
                  </KitButton>
                }
              >
                질문 작성 중 대화가 갱신되었어요. 위 대화를 먼저 확인해 주세요.
              </StatusNotice>
            )}
            {!model.ready && model.recoveryNotice && (
              <KitButton
                variant="outline"
                size="sm"

                type="button"
                onClick={model.retryRecovery}
              >
                보관된 초안 다시 읽기
              </KitButton>
            )}
            {awayFromLatest && (
              <button
                className={styles.jumpToLatest}
                type="button"
                aria-label="최신 답변으로 이동"
                title="최신 답변으로 이동"
                onClick={jumpToLatest}
              >
                <Icon name="chevron-down" />
              </button>
            )}
            {aiUnavailable && !problem && !connectFirst && (
              <ConnectionNotice
                kind={
                  ai.level === 'error' ? 'chat-ai-error' : 'chat-ai-required'
                }
                action={
                  <KitButton asChild variant="outline" size="sm">
                    <Link to="/settings?section=ai">AI 연결하기</Link>
                  </KitButton>
                }
              />
            )}
            {/* 채팅 맨 위에는 안내를 두지 않습니다. 보내기를 막는 상태만 입력칸 바로 위에서 알립니다. */}
            {serverUnreachable ? (
              <StatusNotice
                variant="box"
                tone="error"
                className={styles.footerNotice}
                data-chat-disconnected
                action={
                  <KitButton
                    variant="outline"
                    size="sm"
                    type="button"
                    onClick={(): void => {
                      window.dispatchEvent(
                        new Event('wiki-connection-changed'),
                      );
                    }}
                  >
                    다시 연결
                  </KitButton>
                }
              >
                서버와 연결이 끊겼습니다. 입력한 내용은 그대로 남아 있고, 연결은
                자동으로 다시 확인합니다.
              </StatusNotice>
            ) : (
              (problem === 'pending' || problem === 'uncertain') && (
                <ChatSaveStatus
                  key={`${model.thread.id}:${problem}`}
                  model={model}
                  disabled={disabled}
                  problem={problem}
                />
              )
            )}
            {waitingForRun && blockedRunId === model.run?.id && (
              <StatusNotice
                variant="box"
                tone="info"
                className={styles.footerNotice}
              >
                이전 응답을 마치는 중이에요. 질문 보내기 버튼이 나타나면 Enter를
                다시 눌러 주세요.
              </StatusNotice>
            )}
            {model.clarification ? (
              <ChatClarification
                key={model.clarification.id}
                turn={model.clarification}
                awaiting
                draft={model.thread.draft}
                onDraft={model.setDraft}
                disabled={scopeDisabled || !canWrite || aiUnavailable}
                canSend={canSend}
                onSend={sendQuestion}
                textareaRef={textarea}
                onKeyDown={handleKey}
              />
            ) : (
              <ChatComposer
                mention={mention}
                key={model.thread.id}
                draft={model.thread.draft}
                onDraft={model.setDraft}
                attachments={model.thread.attachments}
                onAddAttachment={(text: string, name?: string): AddResult =>
                  model.addAttachment({ kind: 'text', text, name })
                }
                onPickFile={
                  supportsFileAttachment()
                    ? (): Promise<string | null> => attachChatFiles(model)
                    : undefined
                }
                onDropFiles={
                  supportsAttachmentDrop()
                    ? (files: File[]): Promise<string | null> =>
                        attachChatFiles(model, files)
                    : undefined
                }
                onRemoveAttachment={model.removeAttachment}
                template={model.thread.template}
                registeredTemplates={templates.data?.items ?? []}
                onTemplate={model.setTemplate}
                onOpenTemplates={(): void => setTemplatePickerOpen(true)}
                webEnabled={model.thread.webEnabled}
                onWebEnabled={model.setWebEnabled}
                provider={model.runtime?.activeProvider ?? null}
                providerStatus={providerStatus}
                effort={effort}
                onProvider={(value: AiProvider): void => {
                  void model.selectProvider(value);
                }}
                onEffort={(value: AiEffort): void => {
                  void model.selectEffort(value);
                }}
                modelDisabled={modelDisabled}
                scope={scope}
                locked={aiUnavailable}
                disabled={
                  model.busy ||
                  !model.ready ||
                  model.invalidScope ||
                  aiUnavailable
                }
                canSend={canSend}
                running={running}
                inConversation={turns.length > 0}
                afterError={!!(model.error || failedRun)}
                sessionHint={sessionContinuationHint({
                  messages: turns.length,
                  unavailable:
                    aiUnavailable ||
                    !!problem ||
                    !!model.pending ||
                    loading ||
                    !canWrite,
                  working,
                  resumable: model.resumable,
                  replaying:
                    running && model.run?.local.historyReplayed === true,
                  restarted:
                    model.run?.local.resumeFailed === true &&
                    (!model.busy || running),
                })}
                fileHint={
                  latest?.role === 'assistant' &&
                  splitOutputDirective(latest.content).format !== null
                }
                stopping={model.run?.local.status === 'stopping'}
                onSend={sendQuestion}
                onStop={(): void => {
                  void model.cancel();
                }}
                textareaRef={textarea}
                onKeyDown={handleKey}
              />
            )}
            {downloadError && (
              <StatusNotice
                variant="box"
                tone="warning"
                className={styles.footerNotice}
              >
                {downloadError}
              </StatusNotice>
            )}
          </>
        )}
      </div>
      {evidence && !model.invalidScope && !navigationError && (
        <ChatEvidencePanel
          panelRef={evidencePane}
          returnTo={
            '/chat?' +
            chatLocationSearch({
              conversationId: location.conversationId,
              threadId: location.threadId,
              questionRunId: location.questionRunId,
              answer: location.answer,
              evidence: location.evidence,
              use: location.use,
            })
          }
          citationNumber={evidence.citationNumber}
          visible={evidenceVisible}
          narrow={layout === 'narrow'}
          title={evidence.title}
          searchSummary={evidence.turn?.id === latest?.id ? latestSearch : ''}
          citations={evidence.citations}
          total={evidence.total}
          all={location.evidence === 'all'}
          use={evidence.use}
          loading={model.loading}
          onClose={closeEvidence}
          onSelect={(index?: number): void => {
            if (evidence.turn) selectEvidence(evidence.turn, index);
          }}
        />
      )}
    </section>
  );
}
