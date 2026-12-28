import type { Problem } from './ChatRunFeedback';
import type { SetStateAction } from 'react';
import type { ChatMessage } from '../model/chatTranscript';
import type { ChatLocation } from '../model/chatNavigation';
import type { ChatAccess } from '../api/knowledgeChat.api';
import type {
  ChatTurn,
  ChatRunNotice as ChatRunNoticeValue,
} from '../model/chatState';
import type { ExportFormat } from '@contracts/fileExports.contract';
import type { JSX } from 'react';
import { Fragment } from 'react';
import { ChatQuestionMessage } from './ChatQuestionMessage';
import { ChatRunNotice } from './ChatRunFeedback';
import { ChatClarification } from './ChatClarification';
import { ChatReply } from './ChatReply';
import { chatLocationForThread } from '../model/chatNavigation';
import { partialSearch } from '../model/chatCitations';
import { templateById } from '../model/answerTemplates';

import type { KnowledgeChatModel } from '../model/useKnowledgeChat';
import type { RefObject } from 'react';
import type { Dispatch } from 'react';

/** 파일 이름으로 쓸 제목에서 제어 문자를 빼고 비면 기본값을 씁니다. */
export function downloadTitle(title: string): string {
  const cleaned = Array.from(title)
    .filter((character: string): boolean => {
      const code = character.charCodeAt(0);
      return code >= 32 && code !== 127;
    })
    .join('')
    .trim()
    .slice(0, 200);
  return cleaned && cleaned !== '새 대화' ? cleaned : 'AI 답변';
}

type ChatTranscriptProps = {
  visibleMessages: ChatMessage[];
  model: KnowledgeChatModel;
  failedRun: boolean;
  working: boolean;
  problem: Problem | null;
  actionsDisabled: boolean;
  textarea: RefObject<HTMLTextAreaElement | null>;
  setPickedAnswers: Dispatch<SetStateAction<Record<string, string>>>;
  location: ChatLocation;
  onNavigate: (location: ChatLocation, replace?: boolean) => void;
  access: ChatAccess;
  latest: ChatTurn | undefined;
  downloading: boolean;
  selectedUse:
    | {
        citation: number;
        at: number;
        excerpt: string | null;
        match:
          | 'verified'
          | 'not_found'
          | 'no_excerpt'
          | 'unparsed'
          | 'no_quote';
      }
    | undefined;
  selectEvidence: (turn: ChatTurn, index?: number, use?: number) => void;
  downloadAnswer: (turn: ChatTurn, format: ExportFormat) => Promise<void>;
  setDownloadError: Dispatch<SetStateAction<string>>;
};

/** 주고받은 질문과 답을 순서대로 보입니다. */
export function ChatTranscript({
  visibleMessages,
  model,
  failedRun,
  working,
  problem,
  actionsDisabled,
  textarea,
  setPickedAnswers,
  location,
  onNavigate,
  access,
  latest,
  downloading,
  selectedUse,
  selectEvidence,
  downloadAnswer,
  setDownloadError,
}: ChatTranscriptProps): JSX.Element {
  return (
    <>
      {visibleMessages.map((message: ChatMessage): JSX.Element | null => {
        const { turn, question } = message;
        if (message.kind === 'question')
          return (
            <Fragment key={turn.id}>
              <ChatQuestionMessage question={message.question} />
              {model.thread.runNotices
                .filter(
                  (notice: ChatRunNoticeValue): boolean =>
                    notice.questionTurnId === turn.id &&
                    !(
                      notice.runId === model.run?.id &&
                      notice.status === 'failed' &&
                      failedRun &&
                      !working &&
                      (problem === 'failed' || problem === 'connection')
                    ),
                )
                .map((notice: ChatRunNoticeValue): JSX.Element => (
                  <ChatRunNotice
                    key={notice.runId}
                    notice={notice}
                    askDisabled={actionsDisabled || !!model.clarification}
                    onAsk={(): void => {
                      model.setDraft(question?.question ?? '');
                      textarea.current?.focus();
                    }}
                  />
                ))}
            </Fragment>
          );
        if (turn.clarification && model.clarification?.id === turn.id)
          return null;
        if (turn.clarification)
          return (
            <ChatClarification key={turn.id} turn={turn} awaiting={false} />
          );
        return (
          <ChatReply
            key={turn.id}
            turn={turn}
            elapsedMs={message.elapsedMs}
            versions={message.siblings}
            onVersion={(id: string): void => {
              const group = message.siblings?.[0];
              if (!group) return;
              setPickedAnswers(
                (current: Record<string, string>): Record<string, string> => ({
                  ...current,
                  [group]: id,
                }),
              );
              if (location.answer)
                onNavigate(chatLocationForThread(model.thread), true);
            }}
            citations={message.citations}
            noWiki={question?.noEvidence ?? false}
            partialSearch={partialSearch(turn.basis)}
            title={downloadTitle(model.thread.title)}
            suggested={
              templateById(question?.template?.id ?? '')?.suggestedFormat
            }
            templateSnapshot={question?.registeredTemplate}
            templateSession={access.session}
            asksTerms={
              latest?.id === turn.id && access.permissions.includes('write')
            }
            onAllowWeb={
              latest?.id === turn.id && !!question?.question
                ? (): void => {
                    void model.askWithWebOnce(question.question);
                  }
                : undefined
            }
            downloading={downloading}
            disabled={
              actionsDisabled || !!model.clarification || !question?.question
            }
            onAsk={(): void => {
              model.setDraft(question?.question ?? '');
              if (question?.registeredTemplate)
                model.setTemplate(
                  `tpl-${question.registeredTemplate.template.id}`,
                );
              textarea.current?.focus();
            }}
            selectedUse={
              location.answer === turn.id && selectedUse
                ? Number(location.use)
                : undefined
            }
            onEvidence={(index: number, use?: number): void =>
              selectEvidence(turn, index, use)
            }
            onDownload={(format: ExportFormat): void => {
              void downloadAnswer(turn, format);
            }}
            onCopyError={(): void => setDownloadError('복사하지 못했습니다.')}
          />
        );
      })}
    </>
  );
}
