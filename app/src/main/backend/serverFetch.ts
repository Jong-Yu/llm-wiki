import type { Session } from 'electron';

let serverSession: Pick<Session, 'fetch'> | undefined;

/** Electron이 준비된 뒤 Windows의 서버 요청에 사용할 전용 세션을 연결합니다. */
export function useServerApiSession(session: Pick<Session, 'fetch'>): void {
  serverSession = session;
}

/** 기존 인증 헤더를 유지하고 Windows에서는 시스템 네트워크 설정을 적용합니다. */
function fetchServer(url: string | URL, init: RequestInit): Promise<Response> {
  if (!serverSession) return globalThis.fetch(url, init);
  return serverSession.fetch(url.toString(), {
    ...init,
    credentials: 'omit',
    redirect: 'error',
    cache: 'no-store',
  });
}

type ServerRequest = {
  method: string;
  /** 로그인 전 요청만 비웁니다. */
  token: string | null;
  signal: AbortSignal;
  /** 글은 JSON으로, 파일은 FormData로 보냅니다. */
  body?: string | FormData;
  accept?: string;
};

/** 다른 주소로 넘어가거나 보관된 응답을 쓰지 않고 우리 서버에 한 번만 요청합니다. */
export function requestServer(
  url: string | URL,
  request: ServerRequest,
): Promise<Response> {
  const { method, token, signal, body, accept = 'application/json' } = request;
  return fetchServer(url, {
    method,
    redirect: 'error',
    cache: 'no-store',
    signal,
    headers: {
      ...(token === null ? {} : { Authorization: `Bearer ${token}` }),
      Accept: accept,
      ...(typeof body === 'string'
        ? { 'Content-Type': 'application/json' }
        : {}),
    },
    ...(body === undefined ? {} : { body }),
  });
}
