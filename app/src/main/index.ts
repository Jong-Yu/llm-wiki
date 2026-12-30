import { app, BrowserWindow, dialog, protocol, session } from 'electron';
import { installAppLifetime, showAppWindow } from './windows/appLifetime';
import type { Event, WebContents } from 'electron';
import appIcon from '../../design/brand/llm-wiki-icon.png?asset';
import appDarkIcon from '../../design/brand/llm-wiki-icon-dark.png?asset';
import windowsIcon from '../../design/brand/llm-wiki-icon.ico?asset';
import windowsDarkIcon from '../../design/brand/llm-wiki-icon-dark.ico?asset';
import { registerRuntimeHandlers } from './ipc/registerRuntimeHandlers';
import { registerAppHandlers } from './ipc/registerAppHandlers';
import { registerConnectionHandlers } from './ipc/registerConnectionHandlers';
import { createAppWindow } from './windows/createAppWindow';
import { ensureInstallFolderAccess } from './windows/installFolderAccess';
import { createAppTray } from './windows/createAppTray';
import { watchSystemIconTheme } from './windows/watchSystemIconTheme';
import { getRendererLocation } from './windows/rendererLocation';
import { createAppUpdater } from './updates/AppUpdater';
import { registerUpdateHandlers } from './ipc/registerUpdateHandlers';
import { useServerApiSession } from './backend/serverFetch';
import { registerOfficeScheme } from './backend/OfficeDocument';
import {
  officePagesCommand,
  officePagesRequest,
  renderOfficePages,
} from './officePagesCommand';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {
  clearRunningInstance,
  isSameVersionRunning,
  recordRunningInstance,
} from './windows/runningInstance';

/** 창 없이 꺼지는 대신 이유를 알리고 종료합니다. */
function failStartup(message: string, error: unknown): void {
  console.error(message, error);
  dialog.showErrorBox(
    'LLM Wiki를 열지 못했습니다',
    `${message}\n\n${error instanceof Error ? error.message : String(error)}\n\n이 창의 내용을 관리자에게 알려 주세요. 저장된 자료와 설정은 그대로 있습니다.`,
  );
  app.quit();
}

/** Electron 시작·종료와 창/IPC 조립의 진입점입니다. */
async function startApp(): Promise<void> {
  // Windows 알림의 앱 식별자를 설치 패키지 appId와 맞춥니다.
  if (process.platform === 'win32')
    app.setAppUserModelId('local.llm-wiki.desktop');
  await app.whenReady();
  if (process.platform === 'win32')
    useServerApiSession(
      session.fromPartition('wiki-server-api', { cache: false }),
    );
  // 실행 중 Dock은 시스템 테마를 따르며 Finder의 정적 번들 아이콘은 별도입니다.
  if (process.platform === 'darwin') {
    const stopTheme = watchSystemIconTheme((dark: boolean): void => {
      app.dock?.setIcon(dark ? appDarkIcon : appIcon);
    });
    app.once('will-quit', stopTheme);
  }
  // 개인 실행기가 AI에 붙일 PPT 쪽 그림을 이 앱으로 그리게 합니다.
  process.env.WIKI_OFFICE_PAGES_COMMAND = officePagesCommand();
  // 명시한 외부 환경의 별칭을 맞춥니다. 설치 패키지의 기본 환경은 설정 초기화에서 선택합니다.
  const clientRoot =
    process.env.WIKI_CLIENT_ROOT || process.env.WIKI_ANALYSIS_PROJECT_ROOT;
  const clientPython =
    process.env.WIKI_PYTHON ||
    process.env.WIKI_CLIENT_PYTHON ||
    process.env.WIKI_ANALYSIS_PYTHON;
  if (clientRoot) {
    process.env.WIKI_CLIENT_ROOT = clientRoot;
    process.env.WIKI_ANALYSIS_PROJECT_ROOT = clientRoot;
  }
  if (clientPython) {
    process.env.WIKI_PYTHON = clientPython;
    process.env.WIKI_CLIENT_PYTHON = clientPython;
    process.env.WIKI_ANALYSIS_PYTHON = clientPython;
  }
  const rendererLocation = getRendererLocation();
  let window: BrowserWindow | null = null;

  session.defaultSession.setPermissionRequestHandler(
    (
      _contents: WebContents,
      _permission: string,
      respond: (allowed: boolean) => void,
    ): void => respond(false),
  );
  session.defaultSession.setPermissionCheckHandler((): boolean => false);
  session.defaultSession.on('will-download', (event: Event): void =>
    event.preventDefault(),
  );
  const runtime = await registerRuntimeHandlers(
    (): BrowserWindow | null => window,
    rendererLocation,
  );
  const clearConnection = await registerConnectionHandlers(
    (): BrowserWindow | null => window,
    rendererLocation,
  );
  const attachLifetime = installAppLifetime(app, {
    activeCount: clearConnection.activeCount,
    confirmQuit: async (count: number): Promise<boolean> => {
      // 숨긴 창에서 종료를 요청해도 확인 창을 바로 볼 수 있게 합니다.
      if (window) showAppWindow(window);
      const options = {
        type: 'question' as const,
        title: '진행 중인 AI 작업 및 원본 변환',
        message: `${count}개의 작업이 진행 또는 접수 중입니다.`,
        detail:
          '종료하면 실행을 중단하고 저장된 결과와 복구 기록은 보존합니다. 계속 실행하려면 창을 닫아 숨길 수 있습니다.',
        buttons: ['계속 실행', '작업을 중단하고 종료'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      };
      const result = window
        ? await dialog.showMessageBox(window, options)
        : await dialog.showMessageBox(options);
      return result.response === 1;
    },
    shutdown: async (): Promise<void> => {
      await Promise.all([runtime.shutdown(), clearConnection()]);
    },
    resume: runtime.resume,
  });
  const updater = createAppUpdater(
    (): BrowserWindow | null => window,
    attachLifetime.requestQuit,
  );
  registerUpdateHandlers(
    (): BrowserWindow | null => window,
    rendererLocation,
    updater,
  );
  registerAppHandlers(
    (): BrowserWindow | null => window,
    rendererLocation,
    attachLifetime.requestRestart,
  );

  /** 창 닫기는 숨김이며 연결과 실행은 명시 종료까지 유지합니다. */
  const openWindow = (): void => {
    window = createAppWindow(rendererLocation);
    attachLifetime(window);
    window.on('closed', (): void => {
      window = null;
    });
    void window.loadURL(rendererLocation).catch((error: unknown): void => {
      failStartup('앱 화면을 열 수 없습니다.', error);
    });
  };
  /** 트레이와 OS의 재열기는 같은 창과 진행 중인 작업을 유지합니다. */
  const showWindow = (): void => {
    if (!window || window.isDestroyed()) openWindow();
    else showAppWindow(window);
  };
  openWindow();
  if (process.platform === 'win32') {
    createAppTray(app, {
      iconPath: windowsIcon,
      darkIconPath: windowsDarkIcon,
      showWindow,
    });
  }
  updater.start();
  app.on('activate', showWindow);
}

app.on('window-all-closed', (): void => {
  if (officePages === null && process.platform !== 'darwin') app.quit();
});

const instancePath = join(app.getPath('userData'), 'running-instance.json');

/** 다른 버전이 켜져 있으면 새 앱이 열리지 않은 이유와 종료 방법을 알립니다. */
async function explainRunningInstance(): Promise<void> {
  // 연달아 두 번 누른 경우 먼저 켜진 앱이 버전을 남길 시간을 줍니다.
  await delay(500);
  if (!(await isSameVersionRunning(instancePath, app.getVersion()))) {
    await app.whenReady();
    await dialog.showMessageBox({
      type: 'info',
      title: 'LLM Wiki',
      message: '다른 버전의 LLM Wiki가 이미 켜져 있습니다.',
      detail: `지금 연 버전은 ${app.getVersion()}입니다. ${process.platform === 'win32' ? '화면 오른쪽 아래 시계 옆의 LLM Wiki 아이콘을 마우스 오른쪽 단추로 누르고 ‘종료’를 고른 뒤' : '켜져 있는 LLM Wiki를 종료한 뒤'} 다시 열어 주세요. 창만 닫으면 종료되지 않습니다.`,
      buttons: ['확인'],
    });
  }
  app.quit();
}

const officePages = officePagesRequest();
registerOfficeScheme(protocol);

if (officePages !== null) {
  void renderOfficePages(officePages).then(
    (): void => app.exit(0),
    (): void => app.exit(1),
  );
} else if (!ensureInstallFolderAccess()) {
  app.exit(1);
  // 같은 사용자 설정 경로를 두 프로세스가 동시에 갱신하지 않습니다.
} else if (app.requestSingleInstanceLock()) {
  app.on('second-instance', (): void => {
    // 원본을 그리는 숨은 창은 별도 세션을 쓰므로 앱 화면만 고릅니다.
    const existing = BrowserWindow.getAllWindows().find(
      (window: BrowserWindow): boolean =>
        window.webContents.session === session.defaultSession,
    );
    if (existing) showAppWindow(existing);
  });
  void recordRunningInstance(instancePath, app.getVersion());
  app.once('will-quit', (): void => clearRunningInstance(instancePath));
  void startApp().catch((error: unknown): void =>
    failStartup('앱을 시작할 수 없습니다.', error),
  );
} else {
  void explainRunningInstance();
}
