import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import type { QuestionDetail } from '@contracts/questionRuns.contract';
import { useAiConnection } from '@renderer/platform/aiConnection';
import type {
  AiEffort,
  AiProvider,
  RuntimeSnapshot,
} from '@contracts/runtime.contract';
import type { WorkspaceRequest } from '@contracts/workspace.contract';
import { isDocumentPath } from '@contracts/documents.contract';
import { createChatRecovery } from '../api/chatRecovery';
import {
  buildQuestion,
  draftStillSent,
  prepareQuestionBasis,
} from './chatQuestion';
import { personalRecord, readConversation } from './chatRecords';
import type { ChatAttachment } from './attachments';
import { chatDraftActions } from './chatDraftActions';
import { useSessionAvailability } from './useSessionAvailability';
import { useChatRunPolling } from './useChatRunPolling';
import { useAnswerArtifacts } from './useAnswerArtifacts';
import { registeredTemplateId } from './templateSnapshot';
import { splitQuestion } from './externalMaterial';
import {
  appendRefused,
  ChatRequestError,
  chatRunsApi,
  readChatRuntime,
  selectChatEffort,
  selectChatProvider,
  requestChat,
  runChat,
} from '../api/knowledgeChat.api';
import type { AnswerArtifact, ChatAccess } from '../api/knowledgeChat.api';
import {
  chatAwaitingClarification,
  chatId,
  chatQuestionSchema,
  chatRunActive,
  chatRunStartable,
  chatRunUncertain,
  chatTurns,
  emptyChat,
} from './chatState';
import type {
  ChatEnvelope,
  ChatPending,
  ChatRecovery,
  ChatThread,
  ChatTurn,
} from './chatState';
import {
  canAdvanceChatDraft,
  mergeChatRunLocal,
  rememberChatRunNotice,
} from './chatRunFeedback';
import { visibleSubmittedQuestion } from './chatTranscript';
import type {
  SubmittedChatDraft,
  SubmittedChatQuestion,
} from './chatTranscript';

export type KnowledgeChatModel = {
  thread: ChatThread;
  threads: ChatThread[];
  conversation: ChatEnvelope | null;
  run: QuestionDetail | null;
  /** 마지막 서버 메시지가 명시한 추가 질문입니다. 진행 문장으로 추측하지 않습니다. */
  clarification: ChatTurn | null;
  /** 서버 저장 전에도 방금 보낸 질문을 보여 주는 표시 전용 상태입니다. */
  submittedQuestion: SubmittedChatQuestion | null;
  busy: boolean;
  loading: boolean;
  ready: boolean;
  invalidScope: boolean;
  phase: string;
  /** 이번 질문에서 찾은 문서 수입니다. 찾는 중이면 null입니다. */
  foundCount: number | null;
  error: string;
  recoveryNotice: string;
  /** 끝난 실행의 저장 여부를 자동으로 다시 읽는 중인지 나타냅니다. */
  settling: boolean;
  runtime: RuntimeSnapshot | null;
  /** 이 PC에서 이어 갈 AI 세션이 있는지입니다. 확인 전·불가·실패는 null입니다. */
  resumable: boolean | null;
  /** 시안 CH-09: 입력창에서 답할 AI를 바꿉니다. */
  selectProvider: (value: AiProvider) => Promise<void>;
  /** 시안 CH-09: 입력창에서 생각 깊이를 바꿉니다. */
  selectEffort: (value: AiEffort) => Promise<void>;
  pending: ChatPending | null;
  setDraft: (value: string) => void;
  /** 붙여넣은 글이나 파일에서 읽은 글을 첨부 칩으로 더합니다. 한도를 넘으면 앞부분만 담고 알립니다. */
  addAttachment: (draft: {
    kind: ChatAttachment['kind'];
    name?: string;
    text: string;
    truncated?: boolean;
  }) => 'added' | 'truncated' | 'full';
  attachmentRoom: () => number;
  removeAttachment: (id: string) => void;
  setTemplate: (value: string) => void;
  setWebEnabled: (value: boolean) => void;
  setWebQuery: (value: string) => void;
  send: () => Promise<void>;
  /** 근거가 부족했던 질문을 사용자가 허락한 경우에만 웹을 켜고 한 번 다시 묻습니다(D-186). */
  askWithWebOnce: (question: string) => Promise<void>;
  askWithoutTemplate: () => Promise<void>;
  retry: () => Promise<void>;
  refresh: () => Promise<void>;
  confirm: () => Promise<void>;
  cancel: () => Promise<void>;
  newChat: (document?: string) => ChatThread | null;
  selectChat: (id: string) => ChatThread | null;
  openConversation: (
    id: string,
    questionRunId?: string,
  ) => Promise<ChatThread | null>;
  clearDocumentScope: (document?: string) => void;
  setDocumentScope: (documents: readonly string[]) => void;
  /** 입력창 ‘@문서’로 고른 문서를 질문 범위에 더합니다(최대 8개). */
  addDocumentScope: (document: string) => 'added' | 'full' | 'rejected';
  diagnose: () => Promise<void>;
  acknowledgeConversation: () => void;
  retryRecovery: () => void;
  ensureAnswerArtifact: (turn: ChatTurn) => Promise<AnswerArtifact | null>;
};

/** 초안·설정·실행 기록이 전혀 없는 새 대화만 다시 쓸 수 있습니다. */
function pristineChat(item: ChatThread): boolean {
  return (
    item.conversationId === null &&
    item.title === '새 대화' &&
    !item.draft &&
    !item.attachments.length &&
    !item.template &&
    !item.webEnabled &&
    !item.webQuery &&
    item.retrievalScope === 'workspace' &&
    !item.documents.length &&
    item.draftRevision === null &&
    item.questionTurnId === null &&
    item.runId === null &&
    !item.runNotices.length &&
    !item.startUnconfirmed &&
    item.noEvidenceQuestion === null &&
    !item.searchNotice
  );
}

/** 질문·접수 요청을 보호 저장하고 조회만으로 CLI를 재실행하지 않습니다. */
export function useKnowledgeChat(
  access: ChatAccess,
  onArtifact: (id: string) => void,
  onReplaceRun: () => void,
): KnowledgeChatModel {
  const { session } = access;
  const recovery = useMemo(
    (): ReturnType<typeof createChatRecovery> => createChatRecovery(session),
    [session],
  );
  const [state, setState] = useState<ChatRecovery>((): ChatRecovery => {
    const thread = emptyChat();
    return { activeId: thread.id, threads: [thread], pending: null };
  });
  const stateRef = useRef(state);
  const [conversation, setConversation] = useState<ChatEnvelope | null>(null);
  const conversationRef = useRef<ChatEnvelope | null>(null);
  const [run, setRun] = useState<QuestionDetail | null>(null);
  const [submitted, setSubmitted] = useState<SubmittedChatDraft | null>(null);
  const runtime = useAiConnection.useSnapshot();
  const [ready, setReady] = useState(false);
  const [recoveryAttempt, setRecoveryAttempt] = useState(0);
  const [loadedThread, setLoadedThread] = useState('');
  const loading = ready && loadedThread !== state.activeId;
  const [busy, setBusy] = useState(false);
  const [phase, setPhase] = useState('');
  // 이번 질문에서 찾은 문서 수입니다. 찾는 중이거나 질문이 없으면 null이며 저장하지 않습니다.
  const [foundCount, setFoundCount] = useState<number | null>(null);
  const [error, setError] = useState('');
  const [recoveryNotice, setRecoveryNotice] = useState('');
  const [invalidScope, setInvalidScope] = useState(false);
  const locked = useRef(false);
  const alive = useRef(true);
  const readSerial = useRef(0);
  const selected = state.threads.find(
    (item: ChatThread): boolean => item.id === state.activeId,
  );
  const thread = selected ?? state.threads[0];
  if (!thread) throw new Error('대화 복구 항목이 없습니다.');
  const ensureAnswerArtifact = useAnswerArtifacts(
    access,
    conversation,
    thread.title,
  );

  /** 입력 직후의 값도 같은 요청에 고정하며 React 렌더 지연에 의존하지 않습니다. */
  function update(next: ChatRecovery): void {
    stateRef.current = next;
    if (alive.current) setState(next);
  }
  /** 대상 대화의 초안만 바꾸며 이전 대화와 미확인 요청을 보존합니다. */
  function patchThread(patch: Partial<ChatThread>): void {
    const current = stateRef.current;
    update({
      ...current,
      threads: current.threads.map((item: ChatThread): ChatThread =>
        item.id === current.activeId ? { ...item, ...patch } : item,
      ),
    });
  }
  /** 실제 대화 조회의 이전 판본을 초안 기준 검증에만 보관합니다. */
  function acceptConversation(value: ChatEnvelope | null): void {
    conversationRef.current = value;
    setConversation(value);
  }
  /** 서버에서 읽은 실행을 표시하고 종료 상태를 기록합니다. */
  function acceptRun(detail: QuestionDetail | null): void {
    setRun((previous: QuestionDetail | null): QuestionDetail | null =>
      mergeChatRunLocal(detail, previous?.id, previous?.local),
    );
    if (detail) rememberRun(detail);
  }
  /** 같은 질문의 종료 상태를 보호 저장에 남겨 다음 질문 뒤에도 확인할 수 있게 합니다. */
  function rememberRun(detail: QuestionDetail): void {
    const current = stateRef.current.threads.find(
      (item: ChatThread): boolean => item.id === stateRef.current.activeId,
    );
    if (
      !current ||
      current.conversationId !== detail.conversationId ||
      current.runId !== detail.id ||
      current.questionTurnId !== detail.questionTurnId
    )
      return;
    const runNotices = rememberChatRunNotice(current.runNotices, detail);
    if (JSON.stringify(runNotices) !== JSON.stringify(current.runNotices))
      patchThread({ runNotices });
  }
  /** 종료 전에 요청 ID를 먼저 보존하며 복구 저장 실패 시 쓰기를 시작하지 않습니다. */
  async function preservePending(pending: ChatPending | null): Promise<void> {
    const previous = stateRef.current.pending;
    const next = { ...stateRef.current, pending };
    update(next);
    try {
      await recovery.save(next);
    } catch (reason: unknown) {
      // 보존 실패 전에는 POST를 보내지 않습니다. 저장 후 clear 실패는 이전 pending을 남깁니다.
      update({ ...stateRef.current, pending: previous });
      setRecoveryNotice(
        '보호 저장을 확인하지 못했습니다. 현재 질문은 메모리에 보존했습니다.',
      );
      throw reason;
    }
  }
  /** 권한 변경 시 이전 본문을 감추고 다른 범위로 재요청하지 않습니다. */
  function fail(reason: unknown): void {
    if (!alive.current) return;
    const code = reason instanceof ChatRequestError ? reason.code : '';
    if (
      [
        'scope_changed',
        'connection_changed',
        'forbidden',
        'unauthorized',
        'access_changed',
      ].includes(code)
    ) {
      setInvalidScope(true);
      acceptConversation(null);
      acceptRun(null);
      setSubmitted(null);
    }
    setError(
      reason instanceof Error ? reason.message : '응답을 확인하지 못했습니다.',
    );
  }
  /** 비동기 작업을 한 번만 시작하고 실패해도 질문과 기존 답변을 그대로 둡니다. */
  async function perform(operation: () => Promise<void>): Promise<void> {
    if (locked.current || !ready || invalidScope) return;
    locked.current = true;
    setBusy(true);
    setError('');
    try {
      await operation();
    } catch (reason: unknown) {
      fail(reason);
    } finally {
      locked.current = false;
      if (alive.current) {
        setBusy(false);
        setPhase('');
      }
    }
  }
  /** 같은 요청의 복구 기록을 먼저 보존하고, 확정 거절만 미확인 표시에서 해제합니다. */
  async function requestPending<T>(
    pending: ChatPending,
    operation: () => Promise<T>,
  ): Promise<T> {
    await preservePending(pending);
    try {
      return await operation();
    } catch (reason: unknown) {
      if (!(reason instanceof ChatRequestError) || reason.unknownOutcome)
        throw reason;
      const rejected = pending.step === 'question' && appendRefused(reason);
      // 실행 접수 전 기기 기록 저장에 실패하면 서버에 보낸 요청이 없습니다.
      const notDispatched =
        pending.step === 'run' &&
        reason.status === undefined &&
        reason.code === 'recovery_unavailable';
      if (
        rejected ||
        notDispatched ||
        (reason.status !== undefined &&
          reason.status >= 400 &&
          reason.status < 500 &&
          reason.code !== 'invalid_response')
      )
        await preservePending(null);
      if (rejected && pending.recordId && alive.current)
        acceptConversation(await readConversation(session, pending.recordId));
      throw reason;
    }
  }
  /** 저장 응답도 같은 요청·소유 범위로 검증한 뒤에만 받아들입니다. */
  function write(
    request: WorkspaceRequest,
    pending: ChatPending,
  ): Promise<ChatEnvelope> {
    // 첫 질문도 거절 뒤 새 판본으로 자동 전송하지 않도록 실제 요청 기준을 보존합니다.
    if (
      request.operation === 'appendTurn' &&
      thread.draft &&
      !thread.draftRevision
    )
      patchThread({ draftRevision: request.input.expected_revision });
    return requestPending(pending, async (): Promise<ChatEnvelope> =>
      personalRecord(
        session,
        await requestChat(request),
        pending.step === 'artifact' ? 'saved-results' : 'conversations',
        pending.requestId,
      ),
    );
  }
  /** 질문 실행을 접수한 뒤 별도 시작 명령을 보내며 시작 실패에도 ID를 유지합니다. */
  async function createRun(
    current: ChatEnvelope,
    questionTurnId: string,
  ): Promise<void> {
    const requestId = chatId();
    const detail = await requestPending(
      {
        step: 'run',
        requestId,
        recordId: null,
        threadId: stateRef.current.activeId,
      },
      async (): Promise<QuestionDetail> => {
        setPhase('질문을 보내고 있어요');
        return await runChat((): ReturnType<typeof chatRunsApi.create> =>
          chatRunsApi.create({
            ...session,
            requestId,
            conversationId: current.record.id,
            questionTurnId,
            conversationRevision: current.revision,
            interactionContract: 'user-input-v1',
          }),
        );
      },
    );
    patchThread({ runId: detail.id });
    if (alive.current) acceptRun(detail);
    await preservePending(null);
    await startRun(detail);
  }
  /** 시작 응답 유실은 같은 실행을 다시 읽을 때까지 새 전송과 대화 전환을 잠급니다. */
  async function startRun(detail: QuestionDetail): Promise<void> {
    patchThread({ startUnconfirmed: true });
    await recovery.save(stateRef.current);
    setPhase('AI가 답변을 준비하고 있어요');
    const started = await runChat((): ReturnType<typeof chatRunsApi.start> =>
      chatRunsApi.start({
        ...session,
        questionRunId: detail.id,
        expectedStateRevision: detail.stateRevision,
        reclaim:
          detail.status === 'running' && detail.leaseStatus === 'expired',
      }),
    );
    if (alive.current) acceptRun(started);
    patchThread({ startUnconfirmed: false });
  }

  /** 서버가 저장한 추가 질문에 원문 답변을 붙이며 근거·자료·템플릿은 서버가 승계합니다. */
  async function replyToClarification(clarification: ChatTurn): Promise<void> {
    if (!thread.conversationId)
      throw new Error('답변할 대화를 다시 확인해 주세요.');
    const content = thread.draft;
    if (content.length > 16000)
      throw new Error('답변은 16,000자 이내로 입력해 주세요.');
    const questionTurnId = chatId();
    readSerial.current += 1;
    setSubmitted({ id: questionTurnId, content, threadId: thread.id });
    setFoundCount(null);
    setPhase('답변을 보내고 있어요');
    let current = await readConversation(session, thread.conversationId);
    if (
      chatAwaitingClarification(current)?.id !== clarification.id ||
      (thread.draftRevision && thread.draftRevision !== current.revision)
    ) {
      acceptConversation(current);
      throw new Error(
        '답변 작성 중 대화가 변경되었습니다. 갱신된 대화를 확인한 뒤 다시 보내 주세요.',
      );
    }
    current = await write(
      {
        ...session,
        operation: 'appendTurn',
        input: {
          record_id: current.record.id,
          request_id: questionTurnId,
          expected_revision: thread.draftRevision ?? current.revision,
          role: 'user',
          content,
          status: 'complete',
          clarification_turn_id: clarification.id,
        },
      },
      {
        step: 'question',
        sentQuestion: content,
        requestId: questionTurnId,
        recordId: current.record.id,
        threadId: thread.id,
      },
    );
    patchThread({
      draft: '',
      draftRevision: null,
      questionTurnId,
      runId: null,
    });
    if (alive.current) {
      acceptConversation(current);
      acceptRun(null);
      setSubmitted(null);
    }
    await preservePending(null);
    await createRun(current, questionTurnId);
  }

  /** 검색과 고정 근거 준비가 성공한 질문만 저장 후 명시 실행합니다. */
  async function send(once?: {
    question: string;
    web: boolean;
    attachments: ChatAttachment[];
  }): Promise<void> {
    await perform(async (): Promise<void> => {
      // 웹 검색을 허락한 질문: 첨부·템플릿 없이 원래 질문 문장만, 이 한 번만 웹을 켭니다. 토글 값은 바꾸지 않습니다.
      const webEnabled = once ? once.web : thread.webEnabled;
      if (
        stateRef.current.pending ||
        thread.startUnconfirmed ||
        chatRunActive(run) ||
        (run && chatRunUncertain(run))
      )
        throw new Error('이전 요청의 저장 상태를 먼저 확인해 주세요.');
      if (!access.permissions.includes('conversation_write'))
        throw new Error('현재 작업 공간에 대화 작성 권한이 없습니다.');
      const question = chatQuestionSchema.parse({
        question: once ? once.question : thread.draft,
      }).question;
      onReplaceRun();
      const clarification = chatAwaitingClarification(conversationRef.current);
      if (clarification && !once) {
        await replyToClarification(clarification);
        return;
      }
      const attachments = once ? once.attachments : thread.attachments;
      const { content, snapshot, registeredId } = await buildQuestion(
        session,
        question,
        attachments,
        once ? '' : thread.template,
        webEnabled,
      );
      const questionTurnId = chatId();
      // 전송 전 시작한 읽기가 이후의 낙관적 질문이나 실제 저장 결과를 덮지 못하게 합니다.
      readSerial.current += 1;
      setSubmitted({ id: questionTurnId, content, threadId: thread.id });
      setFoundCount(null);
      setPhase('관련 문서와 연결된 근거를 찾고 있어요');
      const context = await prepareQuestionBasis(session, question, {
        webEnabled,
        retrievalScope: thread.retrievalScope,
        documents: thread.documents,
        onPhase: setPhase,
        onSearch: (): void =>
          patchThread({
            noEvidenceQuestion: null,
            searchNotice: '관련 문서와 검토 근거를 준비하고 있어요.',
          }),
        onFound: (count: number, searchNotice: string): void => {
          setFoundCount(count);
          patchThread({ searchNotice });
        },
      });
      let current: ChatEnvelope;
      if (thread.conversationId)
        current = await readConversation(session, thread.conversationId);
      else {
        const requestId = chatId();
        current = await write(
          {
            ...session,
            operation: 'createConversation',
            input: { request_id: requestId, title: question.slice(0, 200) },
          },
          {
            step: 'conversation',
            requestId,
            recordId: null,
            threadId: thread.id,
          },
        );
        patchThread({
          conversationId: current.record.id,
          title: question.slice(0, 60),
        });
        if (alive.current) acceptConversation(current);
        await preservePending(null);
      }
      if (thread.draftRevision && thread.draftRevision !== current.revision) {
        acceptConversation(current);
        throw new Error(
          '질문 작성 중 대화가 변경되었습니다. 갱신된 대화를 확인한 뒤 질문을 다시 보내 주세요.',
        );
      }
      const previous = current;
      current = await write(
        {
          ...session,
          operation: 'appendTurn',
          input: {
            record_id: current.record.id,
            request_id: questionTurnId,
            expected_revision: thread.draftRevision ?? current.revision,
            role: 'user',
            content,
            status: 'complete',
            context_request: context,
            ...(snapshot
              ? {
                  template_ref: {
                    id: snapshot.template.id,
                    revision: snapshot.template.revision,
                  },
                }
              : {}),
          },
        },
        {
          step: 'question',
          sentQuestion: content,
          requestId: questionTurnId,
          recordId: current.record.id,
          threadId: thread.id,
        },
      );
      // 일회성 질문만 추가된 경우에 한해 보존한 초안의 기준을 옮깁니다. 답변은 refresh에서 영수증과 대조합니다.
      let draftRevision: string | null = null;
      if (once && (thread.draftRevision || thread.draft)) {
        const added = current.record.events.at(-1);
        const ownQuestion =
          current.record.id === previous.record.id &&
          current.record.events.length === previous.record.events.length + 1 &&
          added?.role === 'user' &&
          added.id === questionTurnId &&
          added.content === content;
        draftRevision = ownQuestion ? current.revision : previous.revision;
      }
      patchThread({
        ...(once
          ? {}
          : {
              draft: '',
              attachments: [],
              template: registeredId ? thread.template : '',
            }),
        draftRevision,
        questionTurnId,
        runId: null,
      });
      if (alive.current) {
        acceptConversation(current);
        acceptRun(null);
        setSubmitted(null);
      }
      await preservePending(null);
      await createRun(current, questionTurnId);
    });
  }
  /** 재조회는 서버 기록만 읽으며 작성 중인 다음 질문은 바꾸지 않습니다. */
  async function refresh(): Promise<void> {
    const serial = ++readSerial.current;
    const current = stateRef.current.threads.find(
      (item: ChatThread): boolean => item.id === stateRef.current.activeId,
    );
    if (!current || invalidScope) return;
    try {
      const detail = current.runId
        ? await runChat((): ReturnType<typeof chatRunsApi.read> =>
            chatRunsApi.read({
              ...session,
              questionRunId: current.runId ?? '',
            }),
          )
        : null;
      const saved = current.conversationId
        ? await readConversation(session, current.conversationId)
        : null;
      if (
        !alive.current ||
        serial !== readSerial.current ||
        current.id !== stateRef.current.activeId
      )
        return;
      const latest = stateRef.current.threads.find(
        (item: ChatThread): boolean => item.id === current.id,
      );
      if (
        latest &&
        canAdvanceChatDraft(
          conversationRef.current,
          saved,
          detail,
          latest.draftRevision,
        )
      )
        patchThread({ draftRevision: saved?.revision ?? null });
      acceptRun(detail);
      if (detail && current.startUnconfirmed)
        patchThread({ startUnconfirmed: false });
      acceptConversation(saved);
      setError('');
    } catch (reason: unknown) {
      if (serial === readSerial.current) fail(reason);
    }
  }
  /** 저장 불명 요청은 동일 ID의 수신 기록만 조회하고 자동으로 AI를 시작하지 않습니다. */
  async function confirm(): Promise<void> {
    await perform(async (): Promise<void> => {
      const pending = stateRef.current.pending;
      if (!pending) return;
      if (pending.step === 'run') {
        const detail = await runChat(
          (): ReturnType<typeof chatRunsApi.creationReceipt> =>
            chatRunsApi.creationReceipt({
              ...session,
              requestId: pending.requestId,
            }),
        );
        patchThread({ runId: detail.id });
        acceptRun(detail);
        await preservePending(null);
        return;
      }
      const value = await requestChat({
        ...session,
        operation: 'personalReceipt',
        input: {
          kind: pending.step === 'artifact' ? 'saved-results' : 'conversations',
          request_id: pending.requestId,
          ...(pending.recordId ? { record_id: pending.recordId } : {}),
        },
      });
      if (
        value.request_confirmed !== true ||
        value.request_id !== pending.requestId
      )
        throw new Error('동일 요청의 저장 결과를 아직 확인하지 못했습니다.');
      const saved = personalRecord(
        session,
        value,
        pending.step === 'artifact' ? 'saved-results' : 'conversations',
        pending.requestId,
      );
      if (pending.step === 'artifact') {
        await preservePending(null);
        onArtifact(saved.record.id);
        return;
      }
      const patch: Partial<ChatThread> = { conversationId: saved.record.id };
      if (pending.step === 'question') {
        patch.questionTurnId = pending.requestId;
        patch.runId = null;
        // 영수증을 기다리는 동안 바뀐 초안은 그대로 둡니다.
        const current = stateRef.current.threads.find(
          (item: ChatThread): boolean => item.id === pending.threadId,
        );
        if (current && pending.sentQuestion) {
          const clarification = chatTurns(saved).some(
            (turn: ChatTurn): boolean =>
              turn.id === pending.requestId && !!turn.clarification_turn_id,
          );
          if (draftStillSent(current, pending.sentQuestion, clarification)) {
            patch.draft = '';
            patch.draftRevision = null;
            if (!clarification) {
              patch.attachments = [];
              patch.template = registeredTemplateId(current.template)
                ? current.template
                : '';
            }
          }
        }
      }
      patchThread(patch);
      acceptConversation(saved);
      if (pending.step === 'question') {
        acceptRun(null);
        setSubmitted(null);
      }
      await preservePending(null);
    });
  }
  /** 사용자가 재시도할 때 상태를 먼저 읽고 저장 답변/미확인 영수증을 우회하지 않습니다. */
  async function retry(): Promise<void> {
    await perform(async (): Promise<void> => {
      if (stateRef.current.pending)
        throw new Error('같은 요청 확인으로 저장 여부를 먼저 확인해 주세요.');
      if (submittedQuestion || !thread.conversationId || !thread.questionTurnId)
        throw new Error('질문을 입력창에서 다시 보내 주세요.');
      const current = await readConversation(session, thread.conversationId);
      const detail = thread.runId
        ? await runChat((): ReturnType<typeof chatRunsApi.read> =>
            chatRunsApi.read({ ...session, questionRunId: thread.runId ?? '' }),
          )
        : null;
      acceptConversation(current);
      acceptRun(detail);
      if (
        detail &&
        (chatRunActive(detail) ||
          chatRunUncertain(detail) ||
          detail.answers.length > 0 ||
          detail.receipts.some(
            (receipt: QuestionDetail['receipts'][number]): boolean =>
              receipt.saved === true,
          ))
      )
        throw new Error(
          '진행 중이거나 저장된 답변이 있습니다. 새 실행을 만들지 않았습니다.',
        );
      if (detail && chatRunStartable(detail)) {
        await startRun(detail);
      } else if (
        !detail ||
        ((detail.status === 'failed' || detail.status === 'cancelled') &&
          detail.receipts.length === 0 &&
          detail.local.requestId === null)
      ) {
        onReplaceRun();
        await createRun(current, thread.questionTurnId);
      } else
        throw new Error(
          '답변 저장 결과를 먼저 확인해 주세요. 현재 실행은 재시작할 수 없습니다.',
        );
    });
  }
  /** 실행 중단은 현재 상태 판본과 명시 사용자 동작에 연결합니다. */
  async function cancel(): Promise<void> {
    await perform(async (): Promise<void> => {
      if (!run) return;
      // 취소 전 시작한 폴링이 늦게 도착해 실행 중 상태를 되살리지 않게 합니다.
      readSerial.current += 1;
      const detail = await runChat((): ReturnType<typeof chatRunsApi.cancel> =>
        chatRunsApi.cancel({
          ...session,
          questionRunId: run.id,
          expectedStateRevision: run.stateRevision,
          requestId: chatId(),
        }),
      );
      // 취소 응답을 기다리는 동안 시작된 읽기도 확정된 취소 응답보다 앞선 조회입니다.
      readSerial.current += 1;
      acceptRun(detail);
    });
  }
  /** 진단은 모델 호출 없이 현재 적용된 개인 CLI의 준비 상태를 확인합니다. */
  async function diagnose(): Promise<void> {
    await perform(async (): Promise<void> => {
      setPhase('개인 CLI 연결을 확인하고 있습니다');
      await readChatRuntime(true);
    });
  }
  /** 새 대화로 이동해도 이전 질문 초안과 저장 기록의 참조를 남깁니다. */
  function newChat(document?: string): ChatThread | null {
    if (locked.current || stateRef.current.pending) return null;
    if (document !== undefined && !isDocumentPath(document)) {
      setError('질문에 사용할 문서 참조가 올바르지 않습니다.');
      return null;
    }
    const current = stateRef.current;
    const threads = current.threads.filter(
      (item: ChatThread): boolean => !pristineChat(item),
    );
    if (threads.length >= 100) {
      setError('보존된 대화 100개에 도달했습니다. 기존 대화를 사용해 주세요.');
      return null;
    }
    const reusable =
      current.threads.find(
        (item: ChatThread): boolean =>
          item.id === current.activeId && pristineChat(item),
      ) ?? current.threads.find(pristineChat);
    const next = {
      ...(reusable ?? emptyChat()),
      documents: document ? [document] : [],
    };
    update({
      ...current,
      activeId: next.id,
      threads: [...threads, next],
    });
    acceptConversation(null);
    acceptRun(null);
    setSubmitted(null);
    setError('');
    return next;
  }
  /** 이력 선택은 해당 범위의 기록만 읽으며 기존 초안을 삭제하지 않습니다. */
  function selectChat(id: string): ChatThread | null {
    const target = stateRef.current.threads.find(
      (item: ChatThread): boolean => item.id === id,
    );
    if (target && stateRef.current.activeId === id) return target;
    if (locked.current || stateRef.current.pending || !target) return null;
    update({ ...stateRef.current, activeId: id });
    acceptConversation(null);
    acceptRun(null);
    setSubmitted(null);
    setError('');
    return target;
  }
  /** 주소로 지정한 저장 대화를 읽되 다른 대화의 초안이나 진행 중 요청을 교체하지 않습니다. */
  async function openConversation(
    id: string,
    questionRunId?: string,
  ): Promise<ChatThread | null> {
    if (
      !/^[a-f0-9]{32}$/.test(id) ||
      (questionRunId && !/^[a-f0-9]{32}$/.test(questionRunId))
    ) {
      setError('대화 참조 형식이 올바르지 않습니다.');
      return null;
    }
    const previous = stateRef.current.threads.find(
      (item: ChatThread): boolean => item.conversationId === id,
    );
    if (previous && (!questionRunId || previous.runId === questionRunId))
      return selectChat(previous.id);
    if (locked.current || stateRef.current.pending) return null;
    let restored: ChatThread | null = null;
    await perform(async (): Promise<void> => {
      const reclaim = !previous && stateRef.current.threads.length >= 100;
      if (reclaim && !stateRef.current.threads.some(pristineChat))
        throw new Error(
          '보존된 대화 100개에 도달했습니다. 기존 대화를 사용해 주세요.',
        );
      const [current, detail] = await Promise.all([
        readConversation(session, id),
        questionRunId
          ? runChat((): ReturnType<typeof chatRunsApi.read> =>
              chatRunsApi.read({ ...session, questionRunId }),
            )
          : null,
      ]);
      if (detail && detail.conversationId !== id)
        throw new Error(
          '요청한 실행과 대화가 일치하지 않습니다. 다른 대화의 실행으로 바꾸지 않았습니다.',
        );
      if (!alive.current) return;
      restored = {
        ...(previous ?? emptyChat()),
        conversationId: id,
        ...(detail
          ? { runId: detail.id, questionTurnId: detail.questionTurnId }
          : {}),
        title:
          typeof current.record.data.title === 'string'
            ? current.record.data.title
            : '저장된 대화',
      };
      // 조회에 성공한 뒤에만 빈 대화를 회수합니다.
      const threads = reclaim
        ? stateRef.current.threads.filter(
            (item: ChatThread): boolean => !pristineChat(item),
          )
        : stateRef.current.threads;
      update({
        ...stateRef.current,
        activeId: restored.id,
        threads: previous
          ? threads.map((item: ChatThread): ChatThread =>
              item.id === restored?.id ? restored : item,
            )
          : [...threads, restored],
      });
      acceptConversation(current);
      acceptRun(detail);
      setSubmitted(null);
    });
    return restored;
  }
  useEffect((): (() => void) => {
    alive.current = true;
    let valid = true;
    void recovery
      .load()
      .then(async (saved: ChatRecovery | null): Promise<void> => {
        if (!valid || !alive.current) return;
        if (saved) {
          if (
            !saved.threads.some(
              (item: ChatThread): boolean => item.id === saved.activeId,
            )
          )
            throw new Error('복원할 대화 참조를 확인할 수 없습니다.');
          update(saved);
        }
        setRecoveryNotice('');
        setReady(true);
      })
      .catch((reason: unknown): void => {
        if (valid && alive.current)
          setRecoveryNotice(
            reason instanceof Error ? reason.message : '보호 복구 조회 실패',
          );
      });
    void readChatRuntime().catch((reason: unknown): void => {
      if (valid && alive.current) fail(reason);
    });
    return (): void => {
      valid = false;
      alive.current = false;
      readSerial.current += 1;
    };
  }, [recovery, recoveryAttempt]);
  useEffect((): void => {
    if (!ready) return;
    // 화면 이동 직전 입력도 보호 저장 큐에 넣고 지연 타이머로 버리지 않습니다.
    void recovery.save(stateRef.current).catch((reason: unknown): void => {
      if (alive.current)
        setRecoveryNotice(
          reason instanceof Error ? reason.message : '초안 복구 저장 실패',
        );
    });
  }, [state, ready, recovery]);
  // 결과물은 "내려받기"를 누를 때만 만듭니다. 대화 기록(답변 본문·근거)은 서버에 항상 저장되므로 답변마다 복사본을 쌓지 않습니다.
  const refreshFromEffect = useEffectEvent(refresh);
  useEffect((): (() => void) | undefined => {
    if (!ready) return;
    let active = true;
    const id = state.activeId;
    void refreshFromEffect().finally((): void => {
      if (active) setLoadedThread(id);
    });
    return (): void => {
      active = false;
      readSerial.current += 1;
    };
  }, [state.activeId, ready]);
  const settling = useChatRunPolling({
    session,
    state,
    stateRef,
    thread,
    run,
    ready,
    busy,
    invalidScope,
    alive,
    locked,
    readSerial,
    refresh,
    rememberRun,
    setRun,
  });
  const resumable = useSessionAvailability(
    conversation?.record.id,
    runtime?.activeProvider,
    conversation?.record.events.length ?? 0,
    ready && !busy && !loading && !chatRunActive(run) && !invalidScope,
  );
  const draftActions = chatDraftActions({
    stateRef,
    conversationRef,
    alive,
    locked,
    activeId: state.activeId,
    thread,
    run,
    revision: conversation?.revision ?? null,
    patchThread,
    clearError: (): void => setError(''),
  });

  const submittedQuestion = invalidScope
    ? null
    : visibleSubmittedQuestion(
        submitted,
        state.pending,
        thread.id,
        chatTurns(conversation),
      );
  return {
    resumable,
    settling,
    thread,
    threads: state.threads,
    conversation,
    run,
    clarification: invalidScope
      ? null
      : chatAwaitingClarification(conversation),
    submittedQuestion,
    busy,
    loading,
    ready,
    invalidScope,
    phase,
    foundCount,
    error,
    recoveryNotice,
    runtime,
    pending: state.pending,
    ensureAnswerArtifact,
    ...draftActions,
    /** 고른 AI·생각 깊이를 바로 저장해 다음 질문부터 씁니다. 실패하면 이전 선택을 유지하고 알립니다. */
    selectProvider: async (value: AiProvider): Promise<void> => {
      if (!runtime || busy || chatRunActive(run)) return;
      if (value === runtime.activeProvider) return;
      try {
        await selectChatProvider(value);
      } catch (cause: unknown) {
        setError(
          cause instanceof Error
            ? cause.message
            : '답할 AI를 바꾸지 못했습니다.',
        );
      }
    },
    selectEffort: async (value: AiEffort): Promise<void> => {
      if (!runtime || busy || chatRunActive(run)) return;
      try {
        await selectChatEffort(value);
      } catch (cause: unknown) {
        setError(
          cause instanceof Error
            ? cause.message
            : '생각 깊이를 바꾸지 못했습니다.',
        );
      }
    },
    retryRecovery: (): void => {
      if (!ready) setRecoveryAttempt(recoveryAttempt + 1);
    },
    send: (): Promise<void> => send(),
    askWithWebOnce: (question: string): Promise<void> =>
      send({ question, web: true, attachments: [] }),
    // 원래 질문과 첨부만 재사용합니다. 템플릿이나 외부 검색 허락을 이어 쓰지 않습니다.
    askWithoutTemplate: async (): Promise<void> => {
      if (
        !run ||
        run.id !== thread.runId ||
        run.questionTurnId !== thread.questionTurnId ||
        (run.status !== 'failed' && run.local.status !== 'failed') ||
        run.answers.length ||
        run.receipts.some(
          (receipt: QuestionDetail['receipts'][number]): boolean =>
            receipt.saved !== false,
        ) ||
        chatAwaitingClarification(conversationRef.current)
      )
        return;
      const original = chatTurns(conversationRef.current).find(
        (turn: ChatTurn): boolean =>
          turn.id === run.questionTurnId && turn.role === 'user',
      );
      if (!original) return;
      const question = splitQuestion(original.content);
      if (!question.registeredTemplate) return;
      await send({
        question: question.question,
        web: false,
        attachments: question.attachments,
      });
    },
    retry,
    refresh,
    confirm,
    cancel,
    newChat,
    selectChat,
    openConversation,
    diagnose,
  };
}
