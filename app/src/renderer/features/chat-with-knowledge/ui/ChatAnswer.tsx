import { createContext, useContext, useMemo } from 'react';
import type { ComponentPropsWithoutRef, JSX } from 'react';
import Markdown from 'react-markdown';
import type { Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import styles from './ChatAnswer.module.scss';
import { citationUseIndex, linkCitationUses } from '../model/citationUses';
import type { CitationUse } from '../model/citationUses';

type ChatAnswerProps = {
  content: string;
  secondaryEnding?: boolean;
  /** 본문 `[n]` 위치와 맞춰 검사한 인용 사용입니다. 있으면 번호를 눌러 근거를 엽니다. */
  citationUses?: readonly CitationUse[];
  selectedUse?: number;
  triggerPrefix?: string;
  onCitation?: (use: number) => void;
};
/** 답변에 들어 있는 외부 링크를 실행하거나 미디어를 자동 전송하지 않습니다. */
function AnswerLink({ children }: ComponentPropsWithoutRef<'a'>): JSX.Element {
  return <span>{children}</span>;
}
/** 이미지 주소는 네트워크 요청 없이 대체 설명으로 보여 줍니다. */
function AnswerImage({ alt }: ComponentPropsWithoutRef<'img'>): JSX.Element {
  return <span>[이미지: {alt || '설명 없음'}]</span>;
}
/** 넓은 표만 답변 안에서 가로로 읽도록 표의 행과 열은 그대로 유지합니다. */
function AnswerTable({
  children,
}: ComponentPropsWithoutRef<'table'>): JSX.Element {
  return (
    <div className={styles.tableScroll}>
      <table>{children}</table>
    </div>
  );
}
type CitationContext = {
  uses: readonly CitationUse[];
  selected?: number;
  prefix: string;
  onCitation?: (use: number) => void;
};
const CitationUses = createContext<CitationContext>({ uses: [], prefix: '' });
/** 본문이 만든 링크는 실행하지 않고, 서버 위치와 맞춘 인용 번호만 버튼으로 바꿉니다.
 * 선택이 바뀌어도 버튼을 다시 만들지 않도록 문맥으로 상태를 받습니다(초점 유지). */
function CitationLink(props: ComponentPropsWithoutRef<'a'>): JSX.Element {
  const { uses, selected, prefix, onCitation } = useContext(CitationUses);
  const index = citationUseIndex(props.href);
  const use = index === null ? undefined : uses[index];
  if (index === null || !use || !onCitation) return <AnswerLink {...props} />;
  return (
    <button
      type="button"
      className={styles.citationUse}
      aria-pressed={selected === index}
      aria-label={`근거 ${use.citation}에서 이 문장의 구절 보기`}
      title="이 문장의 근거 구절 보기"
      data-chat-evidence-trigger={`${prefix}:use:${index}`}
      onClick={(): void => onCitation(index)}
    >
      [{use.citation}]
    </button>
  );
}
const components: Components = {
  a: AnswerLink,
  img: AnswerImage,
  table: AnswerTable,
};
const linkedComponents: Components = { ...components, a: CitationLink };
/** 모델 출력의 HTML을 실행하지 않는 읽기 전용 Markdown 본문입니다. */
export function ChatAnswer({
  content,
  secondaryEnding = false,
  citationUses = [],
  selectedUse,
  triggerPrefix = '',
  onCitation,
}: ChatAnswerProps): JSX.Element {
  const clickable = !!onCitation && citationUses.length > 0;
  const source = useMemo(
    (): string =>
      clickable ? linkCitationUses(content, citationUses) : content,
    [clickable, content, citationUses],
  );
  const citation = useMemo(
    (): CitationContext => ({
      uses: citationUses,
      selected: selectedUse,
      prefix: triggerPrefix,
      onCitation,
    }),
    [citationUses, selectedUse, triggerPrefix, onCitation],
  );
  return (
    <div
      className={styles.markdown}
      data-secondary-ending={secondaryEnding || undefined}
    >
      <CitationUses.Provider value={citation}>
        <Markdown
          skipHtml
          remarkPlugins={[remarkGfm]}
          components={clickable ? linkedComponents : components}
        >
          {source}
        </Markdown>
      </CitationUses.Provider>
    </div>
  );
}
