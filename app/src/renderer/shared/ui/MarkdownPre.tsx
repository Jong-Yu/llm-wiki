import { useEffect, useState } from 'react';
import type { ComponentPropsWithoutRef, JSX } from 'react';
import type { Element, ElementContent } from 'hast';
import type { ExtraProps } from 'react-markdown';
import { isDiagramLanguage } from '../../../shared/markdownOutline';
import { renderDiagram } from '../../../shared/mermaidDiagram';
import type { DiagramSvg } from '../../../shared/mermaidDiagram';

type MarkdownPreProps = ComponentPropsWithoutRef<'pre'> & ExtraProps;

/** mermaid 코드 블록의 원문입니다. 다른 코드 블록이면 null입니다. */
function diagramSource(node: Element | undefined): string | null {
  if (node?.properties.dataKeepSource === true) return null;
  const code = node?.children[0];
  if (code?.type !== 'element' || code.tagName !== 'code') return null;
  const classes = code.properties.className;
  const language = Array.isArray(classes)
    ? classes
        .map(String)
        .find((name: string): boolean => name.startsWith('language-'))
        ?.slice('language-'.length)
    : undefined;
  if (!isDiagramLanguage(language)) return null;
  return code.children
    .map((child: ElementContent): string =>
      child.type === 'text' ? child.value : '',
    )
    .join('');
}

/**
 * mermaid 코드 블록만 그림으로 바꾸고 나머지 코드는 그대로 둡니다.
 * SVG를 문서에 직접 넣지 않고 그림 주소로 불러와 그 안의 스크립트·외부 요청이 실행되지 않습니다.
 */
export function MarkdownPre({
  node,
  children,
  ...props
}: MarkdownPreProps): JSX.Element {
  const source = diagramSource(node);
  const [drawn, setDrawn] = useState<{
    source: string;
    diagram: DiagramSvg | null;
  } | null>(null);
  useEffect((): (() => void) | undefined => {
    if (source === null) return;
    let current = true;
    // 답변이 들어오는 동안 덜 끝난 원문을 매번 그리지 않도록 잠시 기다립니다.
    const timer = setTimeout((): void => {
      void renderDiagram(source).then((diagram: DiagramSvg | null): void => {
        if (current) setDrawn({ source, diagram });
      });
    }, 150);
    return (): void => {
      current = false;
      clearTimeout(timer);
    };
  }, [source]);
  const plain = <pre {...props}>{children}</pre>;
  // 그리기 전이거나 그리지 못한 그림은 원문을 보여 내용이 사라지지 않게 합니다.
  if (source === null || drawn?.source !== source || !drawn.diagram)
    return plain;
  const { svg, width, height } = drawn.diagram;
  return (
    <figure data-slot="markdown-diagram" className="mx-0 my-4 grid gap-2">
      <div className="overflow-x-auto rounded-md border bg-white p-3">
        <img
          src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`}
          width={width}
          height={height}
          alt="문서에 있는 그림. 내용은 아래 그림 원문에서 읽을 수 있습니다."
          className="mx-auto block h-auto max-w-full"
        />
      </div>
      <details className="text-xs text-muted-foreground">
        <summary className="cursor-pointer">그림 원문</summary>
        {plain}
      </details>
    </figure>
  );
}
