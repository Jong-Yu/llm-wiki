import { useLayoutEffect, useRef, useState } from 'react';
import type { JSX, KeyboardEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Check } from 'lucide-react';
import type { QuestionSession } from '@contracts/questionRuns.contract';
import { useReadQueries } from '@renderer/shared/lib/readQueries';
import { Button } from '@renderer/shared/ui/kit';
import { answerTermNames, readTermNames } from '../api/termNames.api';
import { termForAnswer, termQuestion } from '../model/termNames';
import type { TermAnswer, TermNames } from '../model/termNames';
import type { ChatTurn } from '../model/chatState';
import { QuestionForm } from './QuestionForm';
import type { QuestionOption } from './QuestionForm';
import styles from './KnowledgeChat.module.scss';

const ANSWERS = ['same', 'different', 'unknown'] as const;
const OPTIONS: QuestionOption[] = [
  {
    label: '같아요',
    description: '앞으로 두 말을 같은 것으로 보고 답합니다.',
  },
  { label: '달라요', description: '앞으로 두 말을 구분해서 답합니다.' },
  { label: '모르겠어요', description: '확실하지 않은 용어로 남겨 둡니다.' },
];
const SAVED: Record<TermAnswer, string> = {
  same: '두 말을 같은 것으로 기억했습니다',
  different: '두 말을 다른 것으로 기억했습니다',
  explained: '적어 주신 설명을 기억했습니다',
  unknown: '확실하지 않은 용어로 남겨 두었습니다',
};
type TermQuestionProps = { session: QuestionSession; turn: ChatTurn };

/** 답변이 걸린 두 말이 같은 것인지 답 아래에서 묻습니다. 답하지 않아도 채팅은 이어집니다. */
export function TermQuestion({
  session,
  turn,
}: TermQuestionProps): JSX.Element | null {
  const { cache, snapshot } = useReadQueries();
  const row = useRef<HTMLDivElement>(null);
  const moveFocus = useRef(false);
  const [selected, setSelected] = useState(-1);
  const [text, setText] = useState('');
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const { data, refetch } = useQuery({
    queryKey: cache.key('topic-names', session),
    enabled: !snapshot.failure,
    retry: false,
    queryFn: (): Promise<TermNames[]> => readTermNames(session),
  });
  const term = termForAnswer(data ?? [], turn.content, turn.recorded_at);
  const answer = term?.answer ?? null;

  // 누른 단추가 사라지므로 바뀐 창의 첫 조작 자리로 초점을 옮깁니다.
  useLayoutEffect((): void => {
    if (!moveFocus.current) return;
    moveFocus.current = false;
    row.current?.querySelector<HTMLElement>('button, input')?.focus();
  }, [answer]);

  if (!term) return null;
  const { names } = term;

  async function save(value: TermAnswer | null, note?: string): Promise<void> {
    if (saving) return;
    setSaving(true);
    setFailed(false);
    moveFocus.current = true;
    try {
      await answerTermNames(session, names, value, note);
      setSelected(-1);
      setText('');
    } catch {
      moveFocus.current = false;
      setFailed(true);
    }
    // 응답을 잃었거나 다른 사람이 먼저 정했어도 저장된 상태를 다시 읽어 보여 줍니다.
    await refetch();
    setSaving(false);
  }
  function send(): void {
    if (selected >= 0) void save(ANSWERS[selected]);
    else if (text.trim()) void save('explained', text.trim());
  }

  return (
    <div ref={row} data-chat-term aria-busy={saving}>
      {answer === null ? (
        <QuestionForm
          label="용어 확인"
          question={termQuestion(names)}
          options={OPTIONS}
          selected={selected}
          onSelect={(index: number): void => {
            setSelected(index);
            setText('');
          }}
          direct={{
            value: text,
            onChange: (value: string): void => {
              setText(value);
              setSelected(-1);
            },
            onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>): void => {
              if (
                event.key !== 'Enter' ||
                event.shiftKey ||
                event.nativeEvent.isComposing ||
                event.repeat
              )
                return;
              event.preventDefault();
              send();
            },
            maxLength: 1000,
          }}
          disabled={saving}
          canSend={selected >= 0 || !!text.trim()}
          onSend={send}
          notice={failed ? '저장하지 못했습니다. 다시 보내 주세요.' : undefined}
        />
      ) : (
        <div className={styles.answered}>
          {answer !== 'unknown' && <Check aria-hidden="true" />}
          <span role="status">
            {failed ? '되돌리지 못했습니다. 다시 눌러 주세요.' : SAVED[answer]}
          </span>
          <Button
            variant="ghost"
            className="h-7 px-2 text-[13px] font-normal text-muted-foreground"
            aria-disabled={saving}
            onClick={(): void => void save(null)}
          >
            되돌리기
          </Button>
        </div>
      )}
    </div>
  );
}
