import type { App, BrowserWindow, Event } from 'electron';

export type AppLifetimeOptions = {
  activeCount: () => number;
  confirmQuit: (count: number) => Promise<boolean>;
  shutdown: () => Promise<void>;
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
): ((window: BrowserWindow) => void) & { requestRestart: () => void } {
  let readyToQuit = false;
  let checkingQuit = false;
  /** 재시작 요청은 이번 종료 시도에만 유효하며 정리가 끝나야 예약합니다. */
  const requestQuit = (restart: boolean): void => {
    if (readyToQuit || checkingQuit) return;
    checkingQuit = true;
    void (async (): Promise<void> => {
      try {
        const count = options.activeCount();
        if (count > 0 && !(await options.confirmQuit(count))) return;
        await options.shutdown();
        if (restart) application.relaunch();
        readyToQuit = true;
        application.quit();
      } finally {
        checkingQuit = false;
      }
    })().catch((): void => {
      /* 정리 실패 시 종료하지 않고 기존 창과 복구 기록을 유지합니다. */
    });
  };
  application.on('before-quit', (event: Event): void => {
    if (readyToQuit) return;
    event.preventDefault();
    requestQuit(false);
  });
  const attach = (window: BrowserWindow): void => {
    window.on('close', (event: Event): void => {
      if (readyToQuit) return;
      event.preventDefault();
      window.hide();
    });
  };
  return Object.assign(attach, {
    requestRestart: (): void => requestQuit(true),
  });
}
