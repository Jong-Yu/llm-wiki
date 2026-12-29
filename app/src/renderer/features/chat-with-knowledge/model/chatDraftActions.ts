import type { RefObject } from 'react';
import type { QuestionDetail } from '@contracts/questionRuns.contract';
import { isDocumentPath } from '@contracts/documents.contract';
import {
  fitAttachment,
  nextPastedName,
  remainingCapacity,
} from './attachments';
import type { AddResult, ChatAttachment } from './attachments';
import {
  activeThread,
  chatAwaitingClarification,
  chatId,
  chatRunActive,
  chatTurns,
  DOCUMENT_SCOPE_LIMIT,
} from './chatState';
import type { ChatEnvelope, ChatRecovery, ChatThread } from './chatState';

type ChatDraftOptions = {
  stateRef: RefObject<ChatRecovery>;
  conversationRef: RefObject<ChatEnvelope | null>;
  alive: RefObject<boolean>;
  locked: RefObject<boolean>;
  activeId: string;
  thread: ChatThread;
  run: QuestionDetail | null;
  revision: string | null;
  patchThread: (patch: Partial<ChatThread>) => void;
  clearError: () => void;
};
export type ChatDraftActions = {
  setDraft: (value: string) => void;
  /** 붙여넣은 글이나 파일에서 읽은 글을 첨부 칩으로 더합니다. 한도를 넘으면 앞부분만 담고 알립니다. */
  addAttachment: (draft: {
    kind: ChatAttachment['kind'];
    name?: string;
    text: string;
    truncated?: boolean;
  }) => AddResult;
  attachmentRoom: () => number;
  removeAttachment: (id: string) => void;
  setTemplate: (value: string) => void;
  setWebEnabled: (value: boolean) => void;
  acknowledgeConversation: () => void;
  setDocumentScope: (documents: readonly string[]) => void;
  clearDocumentScope: (document?: string) => void;
  /** 입력창 ‘@문서’로 고른 문서를 질문 범위에 더합니다. */
  addDocumentScope: (document: string) => 'added' | 'full' | 'rejected';
};

/** 보내기 전 초안의 글·첨부·양식·찾을 문서를 바꾸는 동작입니다. 추가 질문에 답하는 중에는 범위를 바꾸지 않습니다. */
export function chatDraftActions({
  stateRef,
  conversationRef,
  alive,
  locked,
  activeId,
  thread,
  run,
  revision,
  patchThread,
  clearError,
}: ChatDraftOptions): ChatDraftActions {
  function awaitingClarification(): boolean {
    return !!chatAwaitingClarification(chatTurns(conversationRef.current));
  }
  /** 보내는 중이거나 답변·추가 질문을 기다리는 동안에는 찾을 문서를 바꾸지 않습니다. */
  function scopeLocked(): boolean {
    return (
      locked.current ||
      !!stateRef.current.pending ||
      chatRunActive(run) ||
      awaitingClarification()
    );
  }
  // 파일 선택이나 변환 도중 다른 대화를 열면 이전 결과를 새 대화에 넣지 않는다.
  function currentAttachments(): ChatAttachment[] | undefined {
    const latest = stateRef.current;
    if (
      !alive.current ||
      locked.current ||
      latest.activeId !== activeId ||
      awaitingClarification()
    )
      return;
    return activeThread(latest)?.attachments;
  }

  return {
    setTemplate: (value: string): void => {
      if (!awaitingClarification()) patchThread({ template: value });
    },
    setWebEnabled: (value: boolean): void => {
      if (!awaitingClarification()) patchThread({ webEnabled: value });
    },
    attachmentRoom: (): number => {
      const items = currentAttachments();
      return items ? remainingCapacity(items) : 0;
    },
    addAttachment: (
      draft: Parameters<ChatDraftActions['addAttachment']>[0],
    ): AddResult => {
      const items = currentAttachments();
      if (!items) return 'full';
      const fitted = fitAttachment(items, {
        id: chatId(),
        kind: draft.kind,
        name: draft.name ?? nextPastedName(items),
        text: draft.text,
        ...(draft.truncated ? { truncated: true } : {}),
      });
      if (!fitted) return 'full';
      patchThread({ attachments: [...items, fitted] });
      return fitted.truncated ? 'truncated' : 'added';
    },
    removeAttachment: (id: string): void => {
      if (!awaitingClarification())
        patchThread({
          attachments: thread.attachments.filter(
            (item: ChatAttachment): boolean => item.id !== id,
          ),
        });
    },
    setDraft: (value: string): void =>
      patchThread({
        draft: value,
        draftRevision: thread.draftRevision ?? revision,
      }),
    acknowledgeConversation: (): void => {
      if (revision !== null && !locked.current) {
        patchThread({ draftRevision: revision });
        clearError();
      }
    },
    setDocumentScope: (documents: readonly string[]): void => {
      if (
        scopeLocked() ||
        !documents.length ||
        documents.length > DOCUMENT_SCOPE_LIMIT ||
        !documents.every(isDocumentPath)
      )
        return;
      patchThread({
        documents: [...new Set(documents)],
        retrievalScope: 'selected',
        noEvidenceQuestion: null,
        searchNotice: '',
      });
    },
    clearDocumentScope: (document?: string): void => {
      const current = activeThread(stateRef.current);
      if (!current || scopeLocked()) return;
      const remaining = document
        ? current.documents.filter((path: string): boolean => path !== document)
        : [];
      patchThread({
        documents: remaining,
        retrievalScope: remaining.length ? current.retrievalScope : 'workspace',
        noEvidenceQuestion: null,
        searchNotice: '',
      });
    },
    addDocumentScope: (document: string): 'added' | 'full' | 'rejected' => {
      const current = activeThread(stateRef.current);
      if (
        !current ||
        !isDocumentPath(document) ||
        current.documents.includes(document) ||
        scopeLocked()
      )
        return 'rejected';
      if (current.documents.length >= DOCUMENT_SCOPE_LIMIT) return 'full';
      patchThread({
        documents: [...current.documents, document],
        noEvidenceQuestion: null,
        searchNotice: '',
      });
      return 'added';
    },
  };
}
