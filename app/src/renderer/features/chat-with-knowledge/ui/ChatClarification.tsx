import { useState } from 'react';
import type { JSX, KeyboardEvent, RefObject } from 'react';
import type { QuestionClarificationOptionDetail } from '@contracts/questionRuns.contract';
import { QUESTION_LIMIT } from '../model/chatState';
import type { ChatTurn } from '../model/chatState';
import { AssistantMessage } from './AssistantMessage';
import { ChatAnswer } from './ChatAnswer';
import { QuestionForm } from './QuestionForm';
import type { QuestionOption } from './QuestionForm';

type ClarificationFormProps = {
  turn: ChatTurn;
  awaiting: true;
  draft: string;
  onDraft: (value: string) => void;
  disabled: boolean;
  canSend: boolean;
  onSend: () => void;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
};
type ChatClarificationProps =
  | ClarificationFormProps
  | {
      turn: ChatTurn;
      awaiting: false;
    };

/** 같은 초안을 단일 선택 또는 직접 입력으로 읽으며 제출 전에는 AI를 실행하지 않습니다. */
function ClarificationForm({
  turn,
  draft,
  onDraft,
  disabled,
  canSend,
  onSend,
  textareaRef,
  onKeyDown,
}: ClarificationFormProps): JSX.Element {
  const [typing, setTyping] = useState(false);
  const options = turn.clarification?.options ?? [];
  // 직접 입력 도중 선택지와 같은 글이 완성돼도 입력한 글·IME 조합을 없애지 않습니다.
  const selected = typing ? -1 : options.indexOf(draft);
  return (
    <QuestionForm
      awaiting
      label="AI 추가 질문"
      question={<ChatAnswer content={turn.content} />}
      options={options.map((option: string): QuestionOption => {
        const detail = turn.clarification?.option_details?.find(
          (item: QuestionClarificationOptionDetail): boolean =>
            item.option === option,
        );
        return {
          label: option,
          description: detail?.description,
          recommended: detail?.recommended,
        };
      })}
      selected={selected}
      onSelect={(index: number): void => {
        setTyping(false);
        onDraft(options[index]);
      }}
      direct={{
        value: selected === -1 ? draft : '',
        onChange: (value: string): void => {
          setTyping(true);
          onDraft(value);
        },
        onKeyDown,
        maxLength: QUESTION_LIMIT,
      }}
      textareaRef={textareaRef}
      disabled={disabled}
      canSend={canSend}
      onSend={onSend}
    />
  );
}

/** 활성 질문은 입력창 자리에 폼으로, 답변한 질문은 대화 이력에 본문만 남깁니다. */
export function ChatClarification(props: ChatClarificationProps): JSX.Element {
  if (props.awaiting) return <ClarificationForm {...props} />;
  return (
    <AssistantMessage>
      <section aria-label="AI 추가 질문" data-chat-clarification>
        <ChatAnswer content={props.turn.content} />
      </section>
    </AssistantMessage>
  );
}
