import { Children } from 'react';
import type { JSX, ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { MarkdownPre } from '@renderer/shared/ui/MarkdownPre';
import { measuredValue } from '../model/useEvidenceChanges';
import styles from './DocumentArtifactWorkspace.module.scss';

type ArtifactMarkdownProps = {
  content: string;
  /** 저장 뒤 근거에서 바뀐 값과 현재 값입니다. */
  highlights: ReadonlyMap<string, string>;
};
type Content = { children?: ReactNode };

/** 결과물 본문을 읽기용으로 보이며 원래 Markdown과 편집·내려받을 본문은 바꾸지 않습니다. */
export function ArtifactMarkdown({
  content,
  highlights,
}: ArtifactMarkdownProps): JSX.Element {
  const expression = highlights.size
    ? new RegExp('(' + measuredValue.source + ')', 'gu')
    : null;
  /** 저장된 글자 가운데 근거가 바뀐 값만 강조합니다. */
  function markChanges(children: ReactNode): ReactNode {
    if (!expression) return children;
    return Children.map(children, (child: ReactNode): ReactNode =>
      typeof child !== 'string'
        ? child
        : child
            .split(expression)
            .map((part: string, index: number): ReactNode =>
              index % 2 === 1 && highlights.has(part) ? (
                <mark
                  key={index}
                  className="rounded-sm bg-warning-soft px-0.5 text-foreground"
                  title={'현재 근거 값 ' + highlights.get(part)}
                >
                  {part}
                </mark>
              ) : (
                part
              ),
            ),
    );
  }
  return (
    <ReactMarkdown
      remarkPlugins={[[remarkGfm, { singleTilde: false }]]}
      skipHtml
      components={{
        p: ({ children }: Content): JSX.Element => (
          <p>{markChanges(children)}</p>
        ),
        li: ({
          children,
          className,
        }: Content & { className?: string }): JSX.Element => (
          <li className={className}>{markChanges(children)}</li>
        ),
        strong: ({ children }: Content): JSX.Element => (
          <strong>{markChanges(children)}</strong>
        ),
        td: ({ children }: Content): JSX.Element => (
          <td>{markChanges(children)}</td>
        ),
        img: ({ alt }: { alt?: string }): JSX.Element => (
          <span className={styles.notice}>
            이미지: {alt || '외부 이미지는 표시하지 않습니다.'}
          </span>
        ),
        a: ({ children }: Content): JSX.Element => (
          <span className={styles.inlineLink}>{children}</span>
        ),
        pre: MarkdownPre,
        table: ({ children }: Content): JSX.Element => (
          <div className={styles.tableScroll}>
            <table>{children}</table>
          </div>
        ),
      }}
    >
      {content}
    </ReactMarkdown>
  );
}
