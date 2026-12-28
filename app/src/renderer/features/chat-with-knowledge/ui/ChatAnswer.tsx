import { createContext, memo, useContext, useMemo } from 'react';
import type { ComponentPropsWithoutRef, JSX } from 'react';
import Markdown from 'react-markdown';
import type { Components } from 'react-markdown';
import type { Root, RootContent } from 'mdast';
import remarkGfm from 'remark-gfm';
import { MarkdownPre } from '@renderer/shared/ui';
import styles from './ChatAnswer.module.scss';
import { ArrowUpRight, FileText } from 'lucide-react';
import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from '@renderer/shared/ui/kit';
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
  /** 인용 번호 대신 보일 문서 이름(시안 CH-12 Inline Citation)입니다. */
  citationLabel?: (citation: number) => string;
  /** 올려 두면 보이는 원문 미리보기(시안 CH-12 Hover Card)의 인용문과 위치입니다. */
  citationPreview?: (citation: number) => { quote: string; place: string };
  /** 누를 수 없는 `[n]` 표시(n ≤ 이 수)는 본문에서 숨깁니다. 근거는 아래 근거 목록에 모입니다. */
  hideCitationNumbers?: number;
};
/** 서버가 구절을 확인하지 못한 문장 끝에 붙이는 꼬리표(question_quote_check.py UNVERIFIED_NOTE)입니다. */
const UNVERIFIED_NOTE = '(근거 구절 확인 안 됨)';
const UNVERIFIED_HREF = '#chat-unverified';
/** 꼬리표는 문구를 바꾸지 않고 경고 글자로만 구분합니다(시안 H-1). */
function markUnverified(source: string): string {
  return source
    .split(UNVERIFIED_NOTE)
    .join(`[${UNVERIFIED_NOTE}](${UNVERIFIED_HREF})`);
}
/** 답변에 들어 있는 외부 링크를 실행하거나 미디어를 자동 전송하지 않습니다. */
function AnswerLink({
  children,
  href,
}: ComponentPropsWithoutRef<'a'>): JSX.Element {
  if (href === UNVERIFIED_HREF)
    return <span className={styles.unverified}>{children}</span>;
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
  label?: (citation: number) => string;
  preview?: (citation: number) => { quote: string; place: string };
};
const CitationUses = createContext<CitationContext>({ uses: [], prefix: '' });
/** 본문이 만든 링크는 실행하지 않고, 서버 위치와 맞춘 인용 번호만 버튼으로 바꿉니다.
 * 선택이 바뀌어도 버튼을 다시 만들지 않도록 문맥으로 상태를 받습니다(초점 유지). */
function CitationLink(props: ComponentPropsWithoutRef<'a'>): JSX.Element {
  const { uses, selected, prefix, onCitation, label, preview } =
    useContext(CitationUses);
  const index = citationUseIndex(props.href);
  const use = index === null ? undefined : uses[index];
  if (index === null || !use || !onCitation) return <AnswerLink {...props} />;
  const button = (
    <button
      type="button"
      className={styles.citationUse}
      aria-pressed={selected === index}
      aria-label={`근거 ${use.citation}에서 이 문장의 구절 보기`}
      title="이 문장의 근거 구절 보기"
      data-chat-evidence-trigger={`${prefix}:use:${index}`}
      onClick={(): void => onCitation(index)}
    >
      {label ? (
        <>
          <FileText aria-hidden="true" />
          {label(use.citation)}
        </>
      ) : (
        `[${use.citation}]`
      )}
    </button>
  );
  const detail = preview?.(use.citation);
  // AI가 이 문장에 붙인 구절을 먼저 보이고, 없으면 근거 전체 인용문을 보입니다.
  const quote = use.excerpt?.trim() || detail?.quote || '';
  if (!label || !detail || !quote) return button;
  return (
    <HoverCard openDelay={10} closeDelay={100}>
      <HoverCardTrigger asChild>{button}</HoverCardTrigger>
      <HoverCardContent className="grid w-72 gap-2" data-chat-citation-preview>
        <p className="m-0 flex items-center gap-2 text-sm font-medium">
          <FileText
            aria-hidden="true"
            className="size-4 shrink-0 text-muted-foreground"
          />
          <span className="min-w-0 truncate">{label(use.citation)}</span>
        </p>
        <blockquote className="m-0 line-clamp-6 border-l-2 border-primary pl-3 text-sm leading-6">
          {quote}
        </blockquote>
        <button
          type="button"
          data-slot="citation-open"
          className="focus-ring inline-flex w-fit cursor-pointer items-center gap-1 rounded-sm border-0 bg-transparent p-0 text-xs text-primary hover:underline"
          onClick={(): void => onCitation(index)}
        >
          {detail.place ? `${detail.place}에서 열기` : '근거에서 열기'}
          <ArrowUpRight aria-hidden="true" className="size-3" />
        </button>
      </HoverCardContent>
    </HoverCard>
  );
}
const components: Components = {
  a: AnswerLink,
  img: AnswerImage,
  pre: MarkdownPre,
  table: AnswerTable,
};
const linkedComponents: Components = { ...components, a: CitationLink };
/** 위치 기록이 없는 답변은 Markdown 해석 뒤 코드와 링크를 제외한 글에서만 인용 번호를 숨깁니다. */
function hideProseCitations(limit: number): (tree: Root) => void {
  function visit(node: Root | RootContent): void {
    if (node.type === 'link' || node.type === 'linkReference') return;
    if (node.type === 'text')
      node.value = node.value.replace(
        /(?:[ \t]*\[(\d{1,3})\])+/g,
        (run: string): string =>
          [...run.matchAll(/\[(\d{1,3})\]/g)].every(
            (match: RegExpMatchArray): boolean =>
              Number(match[1]) >= 1 && Number(match[1]) <= limit,
          )
            ? ''
            : run,
      );
    else if ('children' in node)
      for (const child of node.children) visit(child);
  }
  return visit;
}

/** 입력창에 글자를 칠 때마다 지난 답변을 모두 다시 해석하지 않도록 글이 바뀔 때만 그립니다. */
const AnswerMarkdown = memo(function AnswerMarkdown({
  source,
  clickable,
  hideCitationNumbers,
}: {
  source: string;
  clickable: boolean;
  hideCitationNumbers: number;
}): JSX.Element {
  return (
    <Markdown
      skipHtml
      remarkPlugins={
        !clickable && hideCitationNumbers > 0
          ? [
              [remarkGfm, { singleTilde: false }],
              [hideProseCitations, hideCitationNumbers],
            ]
          : [[remarkGfm, { singleTilde: false }]]
      }
      components={clickable ? linkedComponents : components}
    >
      {source}
    </Markdown>
  );
});
/** 모델 출력의 HTML을 실행하지 않는 읽기 전용 Markdown 본문입니다. */
export function ChatAnswer({
  content,
  secondaryEnding = false,
  citationUses = [],
  selectedUse,
  triggerPrefix = '',
  onCitation,
  citationLabel,
  citationPreview,
  hideCitationNumbers = 0,
}: ChatAnswerProps): JSX.Element {
  const clickable = !!onCitation && citationUses.length > 0;
  const source = useMemo(
    (): string =>
      markUnverified(
        clickable ? linkCitationUses(content, citationUses) : content,
      ),
    [clickable, content, citationUses],
  );
  const citation = useMemo(
    (): CitationContext => ({
      uses: citationUses,
      selected: selectedUse,
      prefix: triggerPrefix,
      onCitation,
      label: citationLabel,
      preview: citationPreview,
    }),
    [
      citationUses,
      selectedUse,
      triggerPrefix,
      onCitation,
      citationLabel,
      citationPreview,
    ],
  );
  return (
    <div
      className={styles.markdown}
      data-secondary-ending={secondaryEnding || undefined}
    >
      <CitationUses.Provider value={citation}>
        <AnswerMarkdown
          source={source}
          clickable={clickable}
          hideCitationNumbers={hideCitationNumbers}
        />
      </CitationUses.Provider>
    </div>
  );
}
