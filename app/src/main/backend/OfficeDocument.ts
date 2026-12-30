import { readFile } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import type { BrowserWindow, Protocol, Session } from 'electron';
import { z } from 'zod';
import { officePageImageSchema } from '@contracts/officeViewer.contract';
import type { OfficeFormat } from '@contracts/officeViewer.contract';

export type OfficePage = { png: Buffer; label?: string };
/** 열어 둔 문서 하나입니다. 다 쓰면 close로 숨은 창과 메모리를 돌려줍니다. */
export type OfficeDocument = {
  pageCount: number;
  render: (
    page: number,
    width: number,
    signal?: AbortSignal,
  ) => Promise<OfficePage>;
  close: () => void;
};
export type OpenOfficeDocument = (
  format: OfficeFormat,
  bytes: Uint8Array,
  signal?: AbortSignal,
) => Promise<OfficeDocument>;

const SCHEME = 'wiki-office';
const ORIGIN = `${SCHEME}://viewer`;
const PAGE = '/office-viewer/index.html';
const TIMEOUT_MS = 120_000;
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.wasm': 'application/wasm',
  '.woff2': 'font/woff2',
};
/** 문서를 해석하는 데 필요한 앱 파일과 그 문서만 읽습니다. 바깥 주소와 매크로는 실행할 길이 없습니다. */
const POLICY = [
  "default-src 'none'",
  "script-src 'self' 'wasm-unsafe-eval' blob:",
  "worker-src 'self' blob:",
  "connect-src 'self' blob: data:",
  "font-src 'self' blob: data:",
  "img-src 'self' blob: data:",
  "style-src 'unsafe-inline'",
].join('; ');

/** 앱이 준비되기 전에 한 번만 불러 숨은 창 전용 주소에서 모듈과 fetch를 쓸 수 있게 합니다. */
export function registerOfficeScheme(
  protocol: Pick<Protocol, 'registerSchemesAsPrivileged'>,
): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: SCHEME,
      privileges: { standard: true, secure: true, supportFetchAPI: true },
    },
  ]);
}

/** 화면 묶음 폴더 안의 정해진 형식만 돌려줍니다. */
async function viewerFile(path: string): Promise<Response> {
  const type = TYPES[extname(path)];
  if (!type) return new Response(null, { status: 404 });
  const root = join(import.meta.dirname, '../renderer');
  const file = resolve(root, `.${path}`);
  if (!file.startsWith(root + sep)) return new Response(null, { status: 404 });
  try {
    return new Response(new Uint8Array(await readFile(file)), {
      headers: { 'content-type': type, 'content-security-policy': POLICY },
    });
  } catch {
    return new Response(null, { status: 404 });
  }
}

/** 개발 중에는 묶음 파일 대신 고정된 로컬 개발 서버의 파일을 씁니다. */
async function developmentFile(url: URL): Promise<Response> {
  const { net } = await import('electron');
  return net.fetch(`http://127.0.0.1:5173${url.pathname}${url.search}`);
}

function serve(session: Session, bytes: Uint8Array): void {
  session.protocol.handle(SCHEME, (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    if (url.host !== 'viewer')
      return Promise.resolve(new Response(null, { status: 404 }));
    if (url.pathname === '/document')
      return Promise.resolve(new Response(Uint8Array.from(bytes)));
    return __WIKI_DEV__ ? developmentFile(url) : viewerFile(url.pathname);
  });
  session.webRequest.onBeforeRequest(
    (
      details: { url: string },
      callback: (response: { cancel: boolean }) => void,
    ): void =>
      callback({
        cancel: ![`${ORIGIN}/`, `blob:${ORIGIN}/`, 'data:'].some(
          (allowed: string): boolean => details.url.startsWith(allowed),
        ),
      }),
  );
}

/** 창이 멈추거나 꺼지거나 취소되면 기다리지 않고 실패로 끝냅니다. */
function settle<T>(
  window: BrowserWindow,
  operation: Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  return new Promise<T>(
    (done: (value: T) => void, fail: (error: Error) => void): void => {
      const stop = (code: string): void => {
        clean();
        fail(new Error(code));
      };
      const gone = (): void => stop('office_preview_failed');
      const aborted = (): void => stop('preview_cancelled');
      const timer = setTimeout(gone, TIMEOUT_MS);
      const clean = (): void => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', aborted);
        if (window.isDestroyed()) return;
        window.webContents.off('render-process-gone', gone);
        window.off('closed', gone);
      };
      window.webContents.once('render-process-gone', gone);
      window.once('closed', gone);
      signal?.addEventListener('abort', aborted);
      if (signal?.aborted) aborted();
      operation.then((value: T): void => {
        clean();
        done(value);
      }, gone);
    },
  );
}

/**
 * Word·Excel·PPT를 네트워크와 앱 권한이 없는 숨은 창에서 열고 쪽을 PNG로 그립니다.
 * 문서는 메모리로만 넘기고 파일로 남기지 않습니다.
 */
export const openOfficeDocument: OpenOfficeDocument = async (
  format: OfficeFormat,
  bytes: Uint8Array,
  signal?: AbortSignal,
): Promise<OfficeDocument> => {
  const { BrowserWindow, session } = await import('electron');
  // 문서마다 새 메모리 세션을 써서 앱 세션과 다른 문서에서 분리합니다.
  const isolated = session.fromPartition(
    `office-${Date.now()}-${Math.random()}`,
  );
  isolated.setPermissionRequestHandler(
    (
      _contents: unknown,
      _permission: string,
      respond: (allowed: boolean) => void,
    ): void => respond(false),
  );
  serve(isolated, bytes);
  const window = new BrowserWindow({
    show: false,
    webPreferences: {
      session: isolated,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      backgroundThrottling: false,
    },
  });
  const close = (): void => {
    if (!window.isDestroyed()) window.destroy();
    // 메모리 세션은 앱이 끝날 때까지 남으므로 붙잡은 문서를 놓아 줍니다.
    if (isolated.protocol.isProtocolHandled(SCHEME))
      isolated.protocol.unhandle(SCHEME);
    isolated.webRequest.onBeforeRequest(null);
    isolated.setPermissionRequestHandler(null);
  };
  const run = async (script: string, stop?: AbortSignal): Promise<unknown> =>
    settle(window, window.webContents.executeJavaScript(script), stop);
  try {
    window.webContents.setWindowOpenHandler((): { action: 'deny' } => ({
      action: 'deny',
    }));
    await settle(window, window.loadURL(ORIGIN + PAGE), signal);
    const pageCount = z
      .number()
      .int()
      .min(1)
      .max(100_000)
      .parse(
        await run(
          `window.officeViewer.open(${JSON.stringify(format)})`,
          signal,
        ),
      );
    return {
      pageCount,
      render: async (
        page: number,
        width: number,
        stop?: AbortSignal,
      ): Promise<OfficePage> => {
        if (stop?.aborted) throw new Error('preview_cancelled');
        const image = officePageImageSchema.parse(
          await run(
            `window.officeViewer.render(${Number(page)},${Number(width)})`,
            stop,
          ),
        );
        return { png: Buffer.from(image.png, 'base64'), label: image.label };
      },
      close,
    };
  } catch (error: unknown) {
    close();
    throw error instanceof Error && error.message === 'preview_cancelled'
      ? error
      : new Error('office_preview_failed');
  }
};
