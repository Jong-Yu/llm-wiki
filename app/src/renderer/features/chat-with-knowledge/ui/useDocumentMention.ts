import { useEffect, useEffectEvent, useState } from 'react';
import type { KeyboardEvent, RefObject } from 'react';
import type { MentionSearch } from '../api/knowledgeChat.api';
import type { ChatDraftActions } from '../model/chatDraftActions';

/** 입력창의 ‘@문서이름’으로 질문 범위에 문서를 더합니다(시안 CH-03). */
export type DocumentMention = {
  find: (query: string) => Promise<MentionSearch>;
  onPick: ChatDraftActions['addDocumentScope'];
  disabled: boolean;
};
type DocumentMentionState = {
  query: string | null;
  results: MentionSearch | null;
  open: boolean;
  /** 지금 가리키는 후보의 순번입니다. */
  index: number;
  /** 고를 수 있는 문서 수를 이미 채웠는지입니다. */
  full: boolean;
  read: (value: string, caret: number) => void;
  pick: (document: string) => void;
  close: () => void;
  handleKey: (event: KeyboardEvent<HTMLTextAreaElement>) => boolean;
};

/** 커서 앞 ‘@이름’으로 문서를 찾고, 고르면 입력한 글자를 지워 범위에 옮깁니다. */
export function useDocumentMention(
  mention: DocumentMention,
  draft: string,
  onDraft: (value: string) => void,
  textareaRef: RefObject<HTMLTextAreaElement | null>,
): DocumentMentionState {
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [results, setResults] = useState<MentionSearch | null>(null);
  const mentionOptions = results?.paths ?? [];
  const [mentionIndex, setMentionIndex] = useState(0);
  const [mentionFull, setMentionFull] = useState(false);
  // 고를 문서는 글자가 멈춘 뒤(0.2초) 한 번 찾고, 늦게 온 이전 응답은 버립니다.
  const findMention = useEffectEvent((query: string): Promise<MentionSearch> =>
    mention.find(query),
  );
  useEffect((): (() => void) | undefined => {
    if (mentionQuery === null || mentionQuery === '') return;
    let live = true;
    const timer = window.setTimeout((): void => {
      findMention(mentionQuery).then(
        (found: MentionSearch): void => {
          if (!live) return;
          setResults(found);
          setMentionIndex(0);
        },
        (): void => {
          if (live) setResults(null);
        },
      );
    }, 200);
    return (): void => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [mentionQuery]);
  const mentionOpen =
    !mention.disabled &&
    mentionQuery !== null &&
    mentionQuery !== '' &&
    mentionOptions.length > 0;

  /** 커서 앞 글자가 ‘@이름’이면 그 이름으로 문서를 찾습니다. */
  function readMention(value: string, caret: number): void {
    if (mention.disabled) return;
    const match = /(?:^|\s)@([^\s@]{0,40})$/.exec(value.slice(0, caret));
    const next = match ? match[1] : null;
    setMentionFull(false);
    setMentionQuery(next);
    if (next !== mentionQuery) setResults(null);
  }
  /** 문서가 범위에 추가됐을 때만 입력한 ‘@이름’을 지웁니다. */
  function pickMention(document: string): void {
    const result = mention.onPick(document);
    setMentionFull(result === 'full');
    if (result !== 'added') return;
    const element = textareaRef.current;
    const caret = element?.selectionStart ?? draft.length;
    const before = draft.slice(0, caret).replace(/(^|\s)@[^\s@]{0,40}$/, '$1');
    onDraft(before + draft.slice(caret));
    setMentionQuery(null);
    setResults(null);
    requestAnimationFrame((): void => {
      element?.focus();
      element?.setSelectionRange(before.length, before.length);
    });
  }
  /** 후보가 열려 있어 이 키를 후보 고르기에 썼으면 true입니다. */
  function handleKey(event: KeyboardEvent<HTMLTextAreaElement>): boolean {
    if (!mentionOpen) return false;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setMentionIndex(
        (index: number): number =>
          (index + step + mentionOptions.length) % mentionOptions.length,
      );
    } else if (
      (event.key === 'Enter' && !event.nativeEvent.isComposing) ||
      event.key === 'Tab'
    )
      pickMention(mentionOptions[mentionIndex] ?? mentionOptions[0]);
    else if (event.key === 'Escape') {
      setMentionQuery(null);
      setResults(null);
    } else return false;
    event.preventDefault();
    return true;
  }
  return {
    query: mentionQuery,
    results,
    open: mentionOpen,
    index: mentionIndex,
    full: mentionFull,
    read: readMention,
    pick: pickMention,
    close: (): void => setMentionQuery(null),
    handleKey,
  };
}
