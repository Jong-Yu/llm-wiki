import { setTimeout } from 'node:timers/promises';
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

/** 다른 저장이 끝나기를 기다리는 간격(ms). 서버의 저장 잠금 대기(5초)에 더해 기다립니다. */
export const BUSY_PAUSES = [1_000, 2_000, 4_000, 8_000];

/** 저장소가 바쁘다는 응답이면 같은 요청을 간격을 늘려 다시 보냅니다. 다른 실패는 다시 보내지 않습니다. */
export async function sendWhenFree<T>(
  send: () => Promise<T>,
  busy: (sent: T) => boolean,
  signal?: AbortSignal,
): Promise<T> {
  let sent = await send();
  for (const pause of BUSY_PAUSES) {
    if (!busy(sent)) break;
    await setTimeout(pause, undefined, { signal });
    sent = await send();
  }
  return sent;
}
