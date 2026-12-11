import type { Session } from 'electron';

let serverSession: Pick<Session, 'fetch'> | undefined;

/** Electron이 준비된 뒤 Windows의 서버 요청에 사용할 전용 세션을 연결합니다. */
export function useServerApiSession(session: Pick<Session, 'fetch'>): void {
  serverSession = session;
}

/** 기존 인증 헤더를 유지하고 Windows에서는 시스템 네트워크 설정을 적용합니다. */
export function fetchServerApi(
  url: string | URL,
  init: RequestInit,
): Promise<Response> {
  if (!serverSession) return globalThis.fetch(url, init);
  return serverSession.fetch(url.toString(), {
    ...init,
    credentials: 'omit',
    redirect: 'error',
    cache: 'no-store',
  });
}
