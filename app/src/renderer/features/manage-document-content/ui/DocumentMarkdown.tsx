import { Children, memo, useEffect, useRef } from 'react';
import type { ComponentPropsWithoutRef, JSX, ReactNode } from 'react';
import type { Element, ElementContent, Root, RootContent } from 'hast';
import Markdown from 'react-markdown';
import type { Components, ExtraProps, Options } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { DocumentEvidenceMatch } from '@renderer/shared/lib/documentEvidence';
import { MarkdownPre } from '@renderer/shared/ui';
import styles from './ManageDocumentContent.module.scss';

type DocumentMarkdownProps = {
  content: string;
  displayName?: string;
  bodyStartLine?: number;
  evidence?: DocumentEvidenceMatch | null;
  evidenceKey?: string;
  active?: boolean;
};
type TextLinkProps = ComponentPropsWithoutRef<'a'> & ExtraProps;
type TextImageProps = ComponentPropsWithoutRef<'img'> & ExtraProps;
type TextCodeProps = ComponentPropsWithoutRef<'code'> & ExtraProps;
/** 본문 링크는 데이터로 표시하며 외부 실행·탐색을 자동으로 시작하지 않습니다. */
function TextLink({ children, href }: TextLinkProps): JSX.Element {
  return (
    <span className={styles.textLink}>
      {children}
      {href && <small> ({href})</small>}
    </span>
  );
}
/** 원격 이미지를 요청하지 않아 문서 열람이 외부 전송을 만들지 않습니다. */
function TextImage({ alt, src }: TextImageProps): JSX.Element {
  return (
    <span className={styles.imageText}>
      이미지 · {alt || '설명 없음'}
      {typeof src === 'string' && <small> ({src})</small>}
    </span>
  );
}
/** 긴 코드 원문도 해당 행으로 이동하도록 텍스트와 개행을 그대로 나눠 표시합니다. */
function TextCode({ node, children, ...props }: TextCodeProps): JSX.Element {
  const firstLine = node?.properties.dataSourceCodeStartLine;
  const parts = Children.toArray(children);
  if (
    typeof firstLine !== 'number' ||
    !parts.every((part: ReactNode): part is string => typeof part === 'string')
  )
    return <code {...props}>{children}</code>;
  const lines = parts.join('').split('\n');
  return (
    <code {...props}>
      {lines.map((text: string, index: number): JSX.Element => (
        <span
          key={index}
          data-source-start-line={firstLine + index}
          data-source-end-line={firstLine + index}
        >
          {text}
          {index < lines.length - 1 ? '\n' : ''}
        </span>
      ))}
    </code>
  );
}
/** 표시 전용 URL은 원문 그대로 남깁니다. */
function textUrl(url: string): string {
  return url;
}
const components: Components = {
  a: TextLink,
  img: TextImage,
  code: TextCode,
  pre: MarkdownPre,
};
// ‘-20~110°C’ 같은 범위 표기가 취소선으로 바뀌지 않게 물결 두 개만 취소선으로 읽습니다.
const plugins: Options['remarkPlugins'] = [[remarkGfm, { singleTilde: false }]];
const positionTags = new Set([
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'p',
  'pre',
  'li',
  'blockquote',
  'table',
  'td',
  'th',
]);

type MatchedEvidence = Extract<DocumentEvidenceMatch, { status: 'matched' }>;
type SourcePositionOptions = {
  bodyStartLine: number;
  content: string;
  displayName?: string;
  evidence: DocumentEvidenceMatch | null;
};

/** 앱 제목과 같은 첫 제목은 생략합니다. 근거가 그 제목에 걸려 있으면 그대로 보입니다. */
function repeatsTitle(
  first: RootContent | undefined,
  { bodyStartLine, displayName, evidence }: SourcePositionOptions,
): boolean {
  return (
    first?.type === 'element' &&
    first.tagName === 'h1' &&
    first.children.length === 1 &&
    first.children[0]?.type === 'text' &&
    first.children[0].value === displayName &&
    (evidence?.status !== 'matched' ||
      (!!first.position &&
        first.position.end.line + bodyStartLine - 1 < evidence.startLine))
  );
}

/** 블록에 원문 행 범위를 붙이고, 코드 블록에는 첫 코드 줄의 행 번호도 붙입니다. */
function markBlock(
  node: Element,
  offset: number,
  source: readonly string[],
  evidence: MatchedEvidence,
): void {
  if (!node.position || !positionTags.has(node.tagName)) return;
  const start = node.position.start.line + offset;
  const end = node.position.end.line + offset;
  node.properties.dataSourceStartLine = start;
  node.properties.dataSourceEndLine = end;
  if (node.tagName !== 'pre') return;
  // 근거가 그림 원문 안에 있으면 그 행을 표시할 수 있게 그림으로 바꾸지 않습니다.
  node.properties.dataKeepSource =
    start <= evidence.endLine && end >= evidence.startLine;
  const code = node.children.find(
    (child: ElementContent): boolean =>
      child.type === 'element' && child.tagName === 'code',
  );
  if (code?.type !== 'element') return;
  const fenced = /^\s*(?:`{3,}|~{3,})/.test(
    source[node.position.start.line - 1] ?? '',
  );
  code.properties.dataSourceCodeStartLine = fenced ? start + 1 : start;
}

/** 한 문단에 여러 원문 행이 있을 수 있어, 서식을 유지하며 근거에 걸친 글만 행별로 나눕니다. */
function splitEvidenceText(
  child: ElementContent,
  offset: number,
  evidence: MatchedEvidence,
): ElementContent[] {
  if (child.type !== 'text' || !child.position) return [child];
  const start = child.position.start.line + offset;
  const end = child.position.end.line + offset;
  if (start > evidence.endLine || end < evidence.startLine) return [child];
  const lines = child.value.split(/\r\n?|\n/u);
  if (lines.length !== end - start + 1) return [child];
  const pieces: ElementContent[] = [];
  for (const [index, value] of lines.entries()) {
    const number = start + index;
    if (index) pieces.push({ type: 'text', value: '\n' });
    if (!value) continue;
    if (number < evidence.startLine || number > evidence.endLine) {
      pieces.push({ type: 'text', value });
      continue;
    }
    pieces.push({
      type: 'element',
      tagName: 'span',
      properties: { dataSourceStartLine: number, dataSourceEndLine: number },
      children: [{ type: 'text', value }],
    });
  }
  return pieces;
}

/** Markdown 블록에 원본 파일 행 좌표를 붙이며 HTML 원문은 실행하지 않습니다. */
function sourcePositions(options: SourcePositionOptions): (tree: Root) => void {
  return (tree: Root): void => {
    if (repeatsTitle(tree.children[0], options)) tree.children.shift();
    const { evidence } = options;
    if (evidence?.status !== 'matched') return;
    const matched = evidence;
    const offset = options.bodyStartLine - 1;
    const source = options.content.split(/\r\n|\r|\n/);
    function visit(node: Root | RootContent): void {
      if (node.type === 'element') markBlock(node, offset, source, matched);
      if ('children' in node) node.children.forEach(visit);
      if (
        node.type === 'element' &&
        node.tagName !== 'pre' &&
        node.tagName !== 'code'
      )
        node.children = node.children.flatMap(
          (child: ElementContent): ElementContent[] =>
            splitEvidenceText(child, offset, matched),
        );
    }
    visit(tree);
  };
}

/** 화면의 다른 값이 바뀔 때마다 긴 본문을 다시 해석하지 않도록 본문·근거가 바뀔 때만 그립니다. */
const DocumentBody = memo(function DocumentBody({
  content,
  displayName,
  bodyStartLine,
  evidence,
}: Pick<DocumentMarkdownProps, 'content' | 'displayName' | 'evidence'> & {
  bodyStartLine: number;
}): JSX.Element {
  return (
    <Markdown
      remarkPlugins={plugins}
      rehypePlugins={[
        [sourcePositions, { bodyStartLine, content, displayName, evidence }],
      ]}
      components={components}
      urlTransform={textUrl}
    >
      {content}
    </Markdown>
  );
});

/** 안전한 Markdown으로 저장된 본문을 표시하며 HTML을 실행하지 않습니다. */
export function DocumentMarkdown({
  content,
  displayName,
  bodyStartLine = 1,
  evidence = null,
  evidenceKey = 'document-evidence',
  active = true,
}: DocumentMarkdownProps): JSX.Element {
  const article = useRef<HTMLElement>(null);
  const revealed = useRef<string | null>(null);
  useEffect((): (() => void) | undefined => {
    if (!active || evidence?.status !== 'matched' || !article.current) return;
    const blocks = [
      ...article.current.querySelectorAll<HTMLElement>(
        '[data-source-start-line]',
      ),
    ];
    const lines = blocks.filter((element: HTMLElement): boolean => {
      const line = Number(element.dataset.sourceStartLine);
      return (
        element.tagName === 'SPAN' &&
        line >= evidence.startLine &&
        line <= evidence.endLine
      );
    });
    const matching = blocks.filter((element: HTMLElement): boolean => {
      const start = Number(element.dataset.sourceStartLine);
      const end = Number(element.dataset.sourceEndLine);
      return start <= evidence.startLine && end >= evidence.startLine;
    });
    matching.sort(
      (a: HTMLElement, b: HTMLElement): number =>
        Number(a.dataset.sourceEndLine) -
        Number(a.dataset.sourceStartLine) -
        (Number(b.dataset.sourceEndLine) - Number(b.dataset.sourceStartLine)),
    );
    const target = lines[0] ?? matching[0];
    if (!target) return;
    const highlights = lines.length ? lines : [target];
    for (const line of highlights) line.dataset.evidenceTarget = 'true';
    target.tabIndex = -1;
    if (revealed.current !== evidenceKey) {
      target.scrollIntoView({ block: 'center', behavior: 'instant' });
      target.focus({ preventScroll: true });
      revealed.current = evidenceKey;
    }
    return (): void => {
      for (const line of highlights) delete line.dataset.evidenceTarget;
      target.removeAttribute('tabindex');
    };
  }, [content, bodyStartLine, evidence, evidenceKey, active]);
  return (
    <article
      ref={article}
      className={styles.markdown}
      aria-label="저장된 문서 본문"
    >
      {content.length === 0 ? (
        <div className={styles.empty}>
          <h2>본문이 비어 있습니다</h2>
          <p>
            문서를 읽었지만 아직 표시할 본문이 없습니다. 본문 편집으로 내용을
            작성할 수 있습니다.
          </p>
        </div>
      ) : (
        <DocumentBody
          content={content}
          displayName={displayName}
          bodyStartLine={bodyStartLine}
          evidence={evidence}
        />
      )}
    </article>
  );
}
