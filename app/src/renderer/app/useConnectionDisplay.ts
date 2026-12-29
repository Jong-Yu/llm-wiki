import { useEffect, useState } from 'react';
import type {
  ConnectionResult,
  ConnectionSnapshot,
} from '@contracts/connection.contract';
import { connectionGateway } from '@renderer/platform/connection';

type ConnectionDisplay =
  | { status: 'loading' }
  | { status: 'ready'; snapshot: ConnectionSnapshot; checking?: boolean }
  | { status: 'error' };

/** 공개 연결 상태만 관찰하며 화면의 권한·자료 조회는 각 feature에 맡깁니다. */
export function useConnectionDisplay(path: string): ConnectionDisplay {
  const [display, setDisplay] = useState<ConnectionDisplay>({
    status: 'loading',
  });
  const unreachable =
    display.status === 'ready' &&
    display.snapshot.status === 'connected' &&
    display.snapshot.serverUnreachable === true;
  useEffect((): (() => void) => {
    let active = true;
    let pending = false;

    /** 중복 요청과 이전 경로의 늦은 응답이 현재 연결 표시를 덮지 않게 합니다. */
    const refresh = (): void => {
      if (!active || pending || document.visibilityState === 'hidden') return;
      pending = true;
      // 잠깐의 새로고침은 상태줄을 깜빡이지 않고, 응답이 늦으면 기존 선택을 유지한 채 확인 중을 표시합니다.
      const delayed = window.setTimeout((): void => {
        if (active && pending)
          setDisplay((prior: ConnectionDisplay): ConnectionDisplay =>
            prior.status === 'ready'
              ? { ...prior, checking: true }
              : { status: 'loading' },
          );
      }, 250);
      void connectionGateway
        .getState()
        .then(
          (result: ConnectionResult): void => {
            if (active)
              setDisplay(
                result.ok
                  ? { status: 'ready', snapshot: result.data }
                  : { status: 'error' },
              );
          },
          (): void => {
            if (active) setDisplay({ status: 'error' });
          },
        )
        .finally((): void => {
          window.clearTimeout(delayed);
          pending = false;
        });
    };

    refresh();
    // getState는 네트워크 요청 없이 main의 공개 snapshot을 읽습니다.
    // 실제 권한 재확인은 각 feature의 자료 요청이 담당합니다.
    // 끊김 표시는 직접 확인합니다. 연결 변경을 알리면 같은 권한에서도 작성 중인 폼이 초기화됩니다.
    const poll = unreachable ? window.setInterval(refresh, 8000) : undefined;
    window.addEventListener('focus', refresh);
    window.addEventListener('wiki-connection-changed', refresh);
    document.addEventListener('visibilitychange', refresh);
    return (): void => {
      active = false;
      window.clearInterval(poll);
      window.removeEventListener('focus', refresh);
      window.removeEventListener('wiki-connection-changed', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [path, unreachable]);

  return display;
}
