import type { Mermaid } from 'mermaid';

/** 화면과 파일 내보내기가 함께 쓰는 Mermaid 그림 변환입니다. 브라우저 없이도 SVG를 만들고 네트워크를 쓰지 않습니다. */
export type DiagramSvg = { svg: string; width: number; height: number };

/** 큰 그림이 화면이나 저장을 멈추게 하지 않도록 원문 길이와 선 수를 제한합니다. */
const MAX_TEXT = 20000;
const MAX_EDGES = 300;
let sequence = 0;
let ready: Promise<Mermaid> | null = null;

/** 그림이 있는 문서에서만 도구를 읽어 앱 시작을 늦추지 않습니다. */
async function load(): Promise<Mermaid> {
  const { default: mermaid } = await import('mermaid');
  mermaid.initialize({
    startOnLoad: false,
    // 그림 원문은 모델·문서 자료이므로 클릭 동작과 HTML을 쓰지 않습니다.
    securityLevel: 'strict',
    maxTextSize: MAX_TEXT,
    maxEdges: MAX_EDGES,
    fontFamily: '"Malgun Gothic","Apple SD Gothic Neo",sans-serif',
  });
  return mermaid;
}

/** 해석할 수 없는 그림은 null이며, 호출자는 원문 글자를 그대로 보여 줍니다. */
export async function renderDiagram(code: string): Promise<DiagramSvg | null> {
  if (!code.trim() || code.length > MAX_TEXT) return null;
  try {
    ready ??= load();
    const mermaid = await ready;
    sequence += 1;
    const { svg } = await mermaid.render(`wiki-diagram-${sequence}`, code);
    const box =
      /\bviewBox="\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)/.exec(
        svg,
      );
    const width = Number(box?.[1]);
    const height = Number(box?.[2]);
    if (!(width > 0) || !(height > 0)) return null;
    // 기본 SVG는 부모 너비를 따르므로 그림으로 불러올 때 쓸 실제 크기를 적습니다.
    const sized = svg.replace(/<svg\b[^>]*>/, (tag: string): string =>
      tag
        .replace(/\s(?:width|height)="[^"]*"/g, '')
        .replace(/^<svg/, `<svg width="${width}" height="${height}"`),
    );
    return { svg: sized, width, height };
  } catch {
    return null;
  }
}
