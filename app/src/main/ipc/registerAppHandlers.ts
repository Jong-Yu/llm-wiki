import { app, ipcMain } from 'electron';
import type { BrowserWindow, IpcMainInvokeEvent } from 'electron';
import { version as applicationVersion } from '../../../package.json';
import { IPC_CHANNELS } from '@contracts/app.contract';
import type {
  GetAppInfoResult,
  RelaunchAppResult,
} from '@contracts/app.contract';
import { isAppSender } from './isAppSender';

/** 호출 창·최상위 프레임·정확한 문서와 무인자 요청을 모두 확인합니다. */
export function registerAppHandlers(
  getWindow: () => BrowserWindow | null,
  rendererLocation: string,
): void {
  ipcMain.handle(
    IPC_CHANNELS.appGetInfo,
    (event: IpcMainInvokeEvent, ...args: unknown[]): GetAppInfoResult => {
      if (!isAppSender(event, getWindow, rendererLocation)) {
        return {
          ok: false,
          error: { code: 'forbidden', detail: '허용되지 않은 앱 요청입니다.' },
        };
      }
      if (args.length !== 0) {
        return {
          ok: false,
          error: {
            code: 'invalid_request',
            detail: '앱 정보 요청은 인자를 받지 않습니다.',
          },
        };
      }
      return {
        ok: true,
        data: {
          name: 'LLM Wiki',
          // 빌드 파일을 직접 실행하면 getVersion()은 Electron 버전입니다.
          version: app.isPackaged ? app.getVersion() : applicationVersion,
          electronVersion: process.versions.electron,
          platform: process.platform,
        },
      };
    },
  );
  ipcMain.handle(
    IPC_CHANNELS.appRelaunch,
    (event: IpcMainInvokeEvent, ...args: unknown[]): RelaunchAppResult => {
      if (!isAppSender(event, getWindow, rendererLocation) || args.length !== 0)
        return {
          ok: false,
          error: { code: 'forbidden', detail: '허용되지 않은 앱 요청입니다.' },
        };
      // 응답을 보낸 뒤 닫히도록 다음 차례에 다시 엽니다. 닫기 전 정리는 평소 종료와 같습니다.
      setTimeout((): void => {
        app.relaunch();
        app.quit();
      }, 0);
      return { ok: true };
    },
  );
}
