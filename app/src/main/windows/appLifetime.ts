import type { App, BrowserWindow, Event } from 'electron';

export type AppLifetimeOptions = {
  activeCount: () => number;
  confirmQuit: (count: number) => Promise<boolean>;
  shutdown: () => Promise<void>;
  resume?: () => void;
};

/** 숨김·최소화 상태를 복원하고 기존 창에 초점을 돌립니다. */
export function showAppWindow(window: BrowserWindow): void {
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}

/** 창 숨김과 실제 종료를 구분하며 승인한 종료는 실행 정리 뒤 한 번만 완료합니다. */
export function installAppLifetime(
  application: Pick<App, 'on' | 'quit' | 'relaunch'>,
  options: AppLifetimeOptions,
): ((window: BrowserWindow) => void) & {
  requestRestart: () => void;
  requestQuit: (finish: () => void) => Promise<boolean>;
} {
  let readyToQuit = false;
  let checkingQuit = false;
  /** 종료·재시작·설치 모두 이번 요청의 승인과 정리가 끝난 뒤에만 실행합니다. */
  const requestQuit = async (finish: () => void): Promise<boolean> => {
    if (readyToQuit || checkingQuit) return false;
    checkingQuit = true;
    try {
      const count = options.activeCount();
      if (count > 0 && !(await options.confirmQuit(count))) return false;
      await options.shutdown();
      readyToQuit = true;
      finish();
      return true;
    } catch {
      readyToQuit = false;
      options.resume?.();
      return false;
    } finally {
      checkingQuit = false;
    }
  };
  application.on('before-quit', (event: Event): void => {
    if (readyToQuit) return;
    event.preventDefault();
    void requestQuit((): void => application.quit());
  });
  const attach = (window: BrowserWindow): void => {
    window.on('close', (event: Event): void => {
      if (readyToQuit) return;
      event.preventDefault();
      window.hide();
    });
  };
  return Object.assign(attach, {
    requestQuit,
    requestRestart: (): void => {
      void requestQuit((): void => {
        application.relaunch();
        application.quit();
      });
    },
  });
}
