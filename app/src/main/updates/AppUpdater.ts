import { app, dialog } from 'electron';
import type { BrowserWindow } from 'electron';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import electronUpdater from 'electron-updater';
import type { UpdateStatus } from '@contracts/update.contract';

const CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;

export type AppUpdater = {
  start: () => void;
  getStatus: () => UpdateStatus;
  /** 내려받은 업데이트가 있을 때만 앱을 종료하고 설치합니다. */
  install: () => Promise<boolean>;
};

/** 포터블은 설치 프로그램으로 바뀌지 않도록 패키지에 고정한 배포 종류를 확인합니다. */
function supportsAutomaticUpdates(): boolean {
  if (!app.isPackaged) return false;
  try {
    const metadata: unknown = JSON.parse(
      readFileSync(join(app.getAppPath(), 'package.json'), 'utf8'),
    );
    return (
      typeof metadata === 'object' &&
      metadata !== null &&
      !Array.isArray(metadata) &&
      (!('llmWikiDistribution' in metadata) ||
        metadata.llmWikiDistribution !== 'portable')
    );
  } catch (error: unknown) {
    console.error('앱 배포 정보를 확인할 수 없습니다.', error);
    return false;
  }
}

/** 설치된 앱만 GitHub Release의 최신 버전을 확인해 내려받고, 재시작 시 설치합니다. */
export function createAppUpdater(
  getWindow: () => BrowserWindow | null,
  requestQuit: (finish: () => void) => Promise<boolean>,
): AppUpdater {
  let status: UpdateStatus = { state: 'idle' };
  let installFailed = false;

  /** Windows에서는 종료 이벤트 전에 설치기가 실행되므로 먼저 종료 승인을 받습니다. */
  const install = async (): Promise<boolean> => {
    if (status.state !== 'ready') return false;
    return requestQuit((): void => {
      installFailed = false;
      electronUpdater.autoUpdater.quitAndInstall(true, true);
      // 설치기 시작 실패는 예외 대신 동기 error 이벤트로 전달될 수 있습니다.
      if (installFailed)
        throw new Error('업데이트 설치를 시작하지 못했습니다.');
    });
  };

  const start = (): void => {
    if (!supportsAutomaticUpdates()) return;
    const { autoUpdater } = electronUpdater;
    autoUpdater.autoDownload = true;
    autoUpdater.autoInstallOnAppQuit = true;
    autoUpdater.on('error', (error: unknown): void => {
      installFailed = true;
      console.error('업데이트를 확인할 수 없습니다.', error);
    });
    autoUpdater.on('update-available', (info: { version: string }): void => {
      status = { state: 'downloading', version: info.version };
    });
    autoUpdater.on('update-not-available', (): void => {
      if (status.state !== 'ready') status = { state: 'idle' };
    });
    autoUpdater.on('update-downloaded', (info: { version: string }): void => {
      status = { state: 'ready', version: info.version };
      void (async (): Promise<void> => {
        const window = getWindow();
        const options = {
          type: 'info' as const,
          title: '업데이트 준비 완료',
          message: `새 버전 ${info.version}을 내려받았습니다.`,
          detail:
            '지금 재시작하면 설치합니다. 나중에 선택해도 사이드바의 업데이트 항목에서 설치할 수 있고, 앱을 종료할 때도 설치합니다.',
          buttons: ['지금 재시작', '나중에'],
          defaultId: 0,
          cancelId: 1,
          noLink: true,
        };
        const result =
          window && !window.isDestroyed()
            ? await dialog.showMessageBox(window, options)
            : await dialog.showMessageBox(options);
        if (result.response === 0) await install();
      })();
    });
    const check = (): void => {
      autoUpdater.checkForUpdates().catch((error: unknown): void => {
        console.error('업데이트를 확인할 수 없습니다.', error);
      });
    };
    check();
    setInterval(check, CHECK_INTERVAL_MS).unref();
  };

  return { start, getStatus: (): UpdateStatus => status, install };
}
