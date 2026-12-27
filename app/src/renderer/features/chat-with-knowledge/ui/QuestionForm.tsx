import { useId } from 'react';
import type {
  ChangeEvent,
  JSX,
  KeyboardEvent,
  ReactNode,
  RefObject,
  SubmitEvent,
} from 'react';
import { Icon } from '@renderer/shared/ui/Icon';
import composerStyles from './ChatComposer.module.scss';
import styles from './KnowledgeChat.module.scss';

export type QuestionOption = {
  label: string;
  description?: string;
  recommended?: boolean;
};
type QuestionFormProps = {
  /** 화면 읽기 프로그램에 전하는 창 이름입니다. */
  label: string;
  question: ReactNode;
  options: QuestionOption[];
  /** 고른 선택지 순번이며 없으면 -1입니다. */
  selected: number;
  onSelect: (index: number) => void;
  /** 직접 적는 칸입니다. 고르기만 하는 질문에서는 뺍니다. */
  direct?: {
    value: string;
    onChange: (value: string) => void;
    onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
    maxLength: number;
  };
  textareaRef?: RefObject<HTMLTextAreaElement | null>;
  disabled: boolean;
  canSend: boolean;
  onSend: () => void;
  /** 대화가 답을 기다리며 입력창 자리를 대신할 때 켭니다. */
  awaiting?: boolean;
  notice?: string;
};

/** 채팅에서 사람에게 묻는 모든 질문이 쓰는 창입니다. 보내기 전에는 아무것도 저장하거나 실행하지 않습니다. */
export function QuestionForm({
  label,
  question,
  options,
  selected,
  onSelect,
  direct,
  textareaRef,
  disabled,
  canSend,
  onSend,
  awaiting = false,
  notice,
}: QuestionFormProps): JSX.Element {
  const formId = useId();
  return (
    <form
      className={styles.question}
      aria-label={label}
      data-chat-question
      data-chat-clarification={awaiting || undefined}
      data-chat-awaiting-input={awaiting || undefined}
      onSubmit={(event: SubmitEvent<HTMLFormElement>): void => {
        event.preventDefault();
        if (!disabled && canSend) onSend();
      }}
    >
      {awaiting && (
        <span role="status" className={styles.srOnly}>
          답변을 기다리고 있어요
        </span>
      )}
      <div className={styles.questionBody}>
        <div id={`${formId}-question`} className={styles.questionTitle}>
          {question}
        </div>
        {options.length > 0 && (
          <fieldset
            className={styles.questionChoices}
            disabled={disabled}
            aria-describedby={`${formId}-question`}
          >
            <legend className={styles.srOnly}>답변 선택</legend>
            {options.map(
              (option: QuestionOption, index: number): JSX.Element => {
                const optionId = `${formId}-option-${index}`;
                const described = [
                  option.description && `${optionId}-description`,
                  option.recommended && `${optionId}-recommendation`,
                ].filter(Boolean);
                return (
                  <label key={index} className={styles.questionChoice}>
                    <input
                      type="radio"
                      name={formId}
                      value={option.label}
                      aria-labelledby={`${optionId}-label`}
                      aria-describedby={described.join(' ') || undefined}
                      checked={selected === index}
                      onChange={(): void => onSelect(index)}
                    />
                    <span className={styles.questionChoiceText}>
                      <span
                        id={`${optionId}-label`}
                        className={styles.questionLabel}
                      >
                        {option.label}
                      </span>
                      {option.description && (
                        <span
                          id={`${optionId}-description`}
                          className={styles.questionDescription}
                        >
                          {option.description}
                        </span>
                      )}
                    </span>
                    {option.recommended && (
                      <span
                        id={`${optionId}-recommendation`}
                        className={styles.questionRecommendation}
                      >
                        AI 추천
                      </span>
                    )}
                  </label>
                );
              },
            )}
          </fieldset>
        )}
      </div>
      <div className={styles.questionInput}>
        {direct && (
          <>
            <label htmlFor={`${formId}-answer`} className={styles.srOnly}>
              답변
            </label>
            <textarea
              ref={textareaRef}
              id={`${formId}-answer`}
              aria-describedby={`${formId}-question`}
              value={direct.value}
              placeholder={
                options.length > 0 ? '직접 답하기' : '답변을 입력하세요'
              }
              maxLength={direct.maxLength}
              rows={1}
              disabled={disabled}
              onChange={(event: ChangeEvent<HTMLTextAreaElement>): void =>
                direct.onChange(event.currentTarget.value)
              }
              onKeyDown={direct.onKeyDown}
            />
          </>
        )}
        {notice && (
          <span role="status" className={styles.questionNotice}>
            {notice}
          </span>
        )}
        <button
          type="submit"
          className={composerStyles.send}
          aria-label="답변 보내기"
          disabled={disabled || !canSend}
        >
          <Icon name="arrow-up" size={16} />
        </button>
      </div>
    </form>
  );
}
