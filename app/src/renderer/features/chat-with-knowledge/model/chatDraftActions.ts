import type { RefObject } from 'react';
import type { QuestionDetail } from '@contracts/questionRuns.contract';
import { isDocumentPath } from '@contracts/documents.contract';
import {
  fitAttachment,
  nextPastedName,
  remainingCapacity,
} from './attachments';
import type { ChatAttachment } from './attachments';
import { chatAwaitingClarification, chatId, chatRunActive } from './chatState';
import type { ChatEnvelope, ChatRecovery, ChatThread } from './chatState';
import type { KnowledgeChatModel } from './useKnowledgeChat';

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
type ChatDraftActions = Pick<
  KnowledgeChatModel,
  | 'setTemplate'
  | 'setWebEnabled'
  | 'setWebQuery'
  | 'attachmentRoom'
  | 'addAttachment'
  | 'removeAttachment'
  | 'setDraft'
  | 'acknowledgeConversation'
  | 'setDocumentScope'
  | 'clearDocumentScope'
  | 'addDocumentScope'
>;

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
  // 파일 선택이나 변환 도중 다른 대화를 열면 이전 결과를 새 대화에 넣지 않는다.
  function currentAttachments(): ChatAttachment[] | undefined {
    const latest = stateRef.current;
    if (
      !alive.current ||
      locked.current ||
      latest.activeId !== activeId ||
      chatAwaitingClarification(conversationRef.current)
    )
      return;
    return latest.threads.find(
      (item: ChatThread): boolean => item.id === latest.activeId,
    )?.attachments;
  }

  return {
    setTemplate: (value: string): void => {
      if (!chatAwaitingClarification(conversationRef.current))
        patchThread({ template: value });
    },
    setWebEnabled: (value: boolean): void => {
      if (!chatAwaitingClarification(conversationRef.current))
        patchThread({ webEnabled: value });
    },
    setWebQuery: (value: string): void => {
      if (!chatAwaitingClarification(conversationRef.current))
        patchThread({ webQuery: value });
    },
    attachmentRoom: (): number => {
      const items = currentAttachments();
      return items ? remainingCapacity(items) : 0;
    },
    addAttachment: (
      draft: Parameters<KnowledgeChatModel['addAttachment']>[0],
    ): 'added' | 'truncated' | 'full' => {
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
      if (!chatAwaitingClarification(conversationRef.current))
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
        locked.current ||
        stateRef.current.pending ||
        chatRunActive(run) ||
        chatAwaitingClarification(conversationRef.current) ||
        !documents.length ||
        documents.length > 8 ||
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
      const current = stateRef.current.threads.find(
        (item: ChatThread): boolean => item.id === stateRef.current.activeId,
      );
      if (!current) return;
      const remaining = document
        ? current.documents.filter((path: string): boolean => path !== document)
        : [];
      if (
        !locked.current &&
        !stateRef.current.pending &&
        !chatRunActive(run) &&
        !chatAwaitingClarification(conversationRef.current)
      )
        patchThread({
          documents: remaining,
          retrievalScope: remaining.length
            ? current.retrievalScope
            : 'workspace',
          noEvidenceQuestion: null,
          searchNotice: '',
        });
    },
    addDocumentScope: (document: string): 'added' | 'full' | 'rejected' => {
      const current = stateRef.current.threads.find(
        (item: ChatThread): boolean => item.id === stateRef.current.activeId,
      );
      if (
        !current ||
        !isDocumentPath(document) ||
        current.documents.includes(document) ||
        locked.current ||
        stateRef.current.pending ||
        chatRunActive(run) ||
        chatAwaitingClarification(conversationRef.current)
      )
        return 'rejected';
      if (current.documents.length >= 8) return 'full';
      patchThread({
        documents: [...current.documents, document],
        noEvidenceQuestion: null,
        searchNotice: '',
      });
      return 'added';
    },
  };
}
