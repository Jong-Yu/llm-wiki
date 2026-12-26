import type { Token } from 'markdown-it';
import { isDiagramLanguage } from '../../shared/markdownOutline';
import { renderDiagram } from '../../shared/mermaidDiagram';
import type { DiagramSvg } from '../../shared/mermaidDiagram';

/** 문서에 넣을 PNG와 원래 그림 크기(px)입니다. */
export type DiagramImage = { png: Uint8Array; width: number; height: number };
/** 열쇠는 코드 블록 원문입니다. 그리지 못한 그림은 들어 있지 않습니다. */
export type DiagramSvgs = ReadonlyMap<string, DiagramSvg>;
export type DiagramImages = ReadonlyMap<string, DiagramImage>;

/** 한 문서에서 그리는 그림 수와 PNG 한 변의 한도입니다. 넘는 그림은 원문 글자로 남깁니다. */
const MAX_DIAGRAMS = 50;
const MAX_PIXELS = 6000;

/** 목록·인용 안을 포함해 그림 코드 블록을 원문 순서로 찾아 SVG로 바꿉니다. */
export async function diagramSvgs(tokens: Token[]): Promise<DiagramSvgs> {
  const output = new Map<string, DiagramSvg>();
  const sources = new Set(
    tokens
      .filter(
        (token: Token): boolean =>
          token.type === 'fence' && isDiagramLanguage(token.info),
      )
      .map((token: Token): string => token.content),
  );
  for (const source of [...sources].slice(0, MAX_DIAGRAMS)) {
    const drawn = await renderDiagram(source);
    if (drawn) output.set(source, drawn);
  }
  return output;
}

/** 숨은 창 안에서만 실행하는 고정 코드입니다. SVG와 크기는 JSON 인수로 넘깁니다. */
const RASTERIZE = `(async (svg, width, height, scale) => {
  const image = new Image();
  image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  await image.decode();
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(width * scale);
  canvas.height = Math.ceil(height * scale);
  const context = canvas.getContext('2d');
  context.fillStyle = 'white';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/png').split(',')[1];
})`;

/** Word·PowerPoint에 넣을 PNG를 네트워크가 막힌 숨은 창에서 만듭니다. 그림이 없으면 창을 열지 않습니다. */
export async function diagramImages(tokens: Token[]): Promise<DiagramImages> {
  const drawings = await diagramSvgs(tokens);
  const output = new Map<string, DiagramImage>();
  if (!drawings.size) return output;
  const { BrowserWindow, session } = await import('electron');
  const partition = `export-diagram-${Date.now()}-${Math.random()}`;
  session
    .fromPartition(partition)
    .webRequest.onBeforeRequest(
      (
        details: { url: string },
        callback: (response: { cancel: boolean }) => void,
      ): void => callback({ cancel: !details.url.startsWith('data:') }),
    );
  const window = new BrowserWindow({
    show: false,
    webPreferences: {
      partition,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
    },
  });
  try {
    window.webContents.setWindowOpenHandler((): { action: 'deny' } => ({
      action: 'deny',
    }));
    await window.loadURL(
      `data:text/html;charset=utf-8,${encodeURIComponent(
        `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">`,
      )}`,
    );
    for (const [source, { svg, width, height }] of drawings) {
      const scale = Math.min(2, MAX_PIXELS / Math.max(width, height));
      const encoded: unknown = await window.webContents
        .executeJavaScript(
          `${RASTERIZE}(${JSON.stringify(svg)},${width},${height},${scale})`,
        )
        .catch((): string => '');
      if (typeof encoded === 'string' && encoded)
        output.set(source, {
          png: new Uint8Array(Buffer.from(encoded, 'base64')),
          width,
          height,
        });
    }
    return output;
  } finally {
    if (!window.isDestroyed()) window.destroy();
  }
}
