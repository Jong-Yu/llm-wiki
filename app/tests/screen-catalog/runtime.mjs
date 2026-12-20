// 화면 목록 캡처의 실행 환경: 격리 서버·가짜 AI·실제 Electron 앱과 IPC 응답 바꿔 끼우기를 제공합니다.
import { _electron as electron } from '@playwright/test';
import { spawn, execFile } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execute = promisify(execFile);
export const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
export const projectRoot = resolve(appRoot, '..');
export const python = join(projectRoot, '.venv/bin/python');

/** 캡처 전용 임시 폴더를 /private/tmp 아래에 새로 만듭니다. 기존 사용자 자료를 쓰지 않습니다. */
export async function createRoot() {
  return mkdtemp('/private/tmp/wiki-screen-catalog-');
}

/** 새 정책·빈 자료로 격리 서버를 띄우고 주소를 돌려줍니다. */
export async function startServer(root) {
  const child = spawn(
    python,
    ['-u', join(appRoot, 'tests/screen-catalog/server.py'), join(root, 'server')],
    {
      cwd: projectRoot,
      env: { ...process.env, PYTHONPATH: projectRoot },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  let error = '';
  child.stderr.on('data', (bytes) => {
    error = (error + bytes.toString()).slice(-4000);
  });
  const url = await new Promise((accept, reject) => {
    const timer = setTimeout(() => reject(new Error(`서버 시작 시간 초과 ${error}`)), 30_000);
    child.stdout.on('data', (bytes) => {
      const match = /READY (http:\/\/127\.0\.0\.1:\d+)/.exec(bytes.toString());
      if (match) {
        clearTimeout(timer);
        accept(match[1]);
      }
    });
    child.once('exit', () => {
      clearTimeout(timer);
      reject(new Error(`서버 종료 ${error}`));
    });
  });
  return { url, child };
}

/** 가입한 사용자에게 시험 소속을 주고 합성 문서·관계·검토·휴지통을 만듭니다. */
export async function seed(root, userId) {
  const { stdout } = await execute(
    python,
    [join(appRoot, 'tests/screen-catalog/seed.py'), join(root, 'server'), userId],
    { cwd: projectRoot, env: { ...process.env, PYTHONPATH: projectRoot } },
  );
  return stdout.trim();
}

/** 격리 서버에 관리자 표시를 주거나(admin) 배정 요청을 보낸 대기 계정을 만듭니다(request). */
export async function adminFixture(root, action, name, note = '') {
  const { stdout } = await execute(
    python,
    [join(appRoot, 'tests/screen-catalog/admin_fixture.py'), join(root, 'server'), action, name, note],
    { cwd: projectRoot, env: { ...process.env, PYTHONPATH: projectRoot } },
  );
  return stdout.trim();
}

/**
 * 등록 템플릿의 항목별 작성(registered-template-parts) 호출에 답하는 부분입니다.
 * 채팅 E2E 가짜 AI는 이 규약 이전 형식으로만 답하므로 캡처용 복사본에만 덧붙입니다.
 */
const TEMPLATE_PARTS = `    properties = schema.get("properties", {})
    # 분석 단계가 화면의 다음 상태 조회보다 빨리 끝나지 않게 모의 응답을 잠시 늦춘다.
    if not searching and not any(name in properties for name in ("action", "citations", "evidence_ids")):
        time.sleep(5)
    if "replacements" in properties and "write_fields" in properties.get("action", {}).get("enum", []):
        ids = properties["replacements"]["items"]["properties"]["id"]["enum"]
        value = {"action": "write_fields", "clarification": None,
                 "replacements": [{"id": item, "text": "이번 주 센서 점검 결과: 냉각수 온도 경고 기준 110℃를 확인했습니다." if index == 0 else None}
                                  for index, item in enumerate(ids)]}
        for name in ("clarification_options", "clarification_option_details"):
            if name in properties:
                value[name] = None
        raw = json.dumps(value, ensure_ascii=False)
        if result_path:
            with open(result_path, "w", encoding="utf-8") as stream:
                stream.write(raw)
        emit({"type": "item.completed", "item": {"id": "m1", "type": "agent_message", "text": raw}})
        emit({"type": "turn.completed", "usage": {"input_tokens": 100, "cached_input_tokens": 0, "output_tokens": 50}})
        return 0
`;

/** 채팅 E2E의 가짜 Codex를 복사해 실제 AI 호출 없이 질문 흐름을 실행합니다. */
export async function prepareFakeAi(root) {
  const directory = join(root, 'fake-ai');
  await mkdir(directory, { recursive: true });
  const source = await readFile(join(appRoot, 'tests/chat-e2e/fake-ai/codex'), 'utf8');
  const anchor = '    emit({"type": "thread.started", "thread_id": thread_id})\n';
  if (!source.includes(anchor)) throw new Error('가짜 AI의 응답 위치를 찾지 못했습니다.');
  await writeFile(join(directory, 'codex'), source.replace(anchor, anchor + TEMPLATE_PARTS));
  await chmod(join(directory, 'codex'), 0o755);
  await writeFile(
    join(directory, 'config.json'),
    JSON.stringify({ log_dir: directory, slow_seconds: 600, delay_seconds: 1 }),
  );
  return join(directory, 'codex');
}

/** 실제 빌드 산출물(out/)로 앱을 띄우고 창 본문 크기를 맞춥니다. */
export async function launchApp(root, cli, size = { width: 1280, height: 900 }, build=join(appRoot,'out')) {
  const application = await electron.launch({
    args: [join(build,'main/index.js'), `--user-data-dir=${join(root, 'user')}`],
    cwd: appRoot,
    env: {
      ...process.env,
      WIKI_AI_PROVIDER: 'codex',
      WIKI_QUESTION_CODEX_CLI: cli,
      WIKI_ANALYSIS_CODEX_CLI: cli,
      WIKI_CLIENT_ROOT: projectRoot,
      WIKI_PYTHON: python,
    },
  });
  const page = await application.firstWindow();
  await resize(application, size);
  await installInterceptor(application);
  return { application, page };
}

/** 창 본문 크기를 바꿉니다. Electron은 페이지 뷰포트가 아니라 창을 조절해야 합니다. */
export async function resize(application, size) {
  await application.evaluate(({ BrowserWindow }, value) => {
    const [window] = BrowserWindow.getAllWindows();
    window?.setContentSize(value.width, value.height);
  }, size);
}

/**
 * 등록된 모든 IPC 처리기를 한 번 감싸 규칙이 있는 채널만 응답을 바꿉니다.
 * - hang: 응답하지 않아 로딩 상태를 유지합니다.
 * - replace: 원래 처리기를 부르지 않고 규칙의 값을 돌려줍니다.
 * - transform: 원래 처리기의 실제 응답을 받아 규칙으로 고칩니다.
 */
async function installInterceptor(application) {
  await application.evaluate(({ ipcMain, dialog, BrowserWindow }) => {
    if (globalThis.__catalogInstalled) return;
    globalThis.__catalogInstalled = true;
    globalThis.__catalogRules = {};
    globalThis.__catalogFiles = [];
    globalThis.__catalogPending = [];
    const handlers = ipcMain._invokeHandlers;
    for (const [channel, original] of handlers) {
      // Electron 45는 처리기의 반환값을 그대로 응답으로 보냅니다.
      handlers.set(channel, async (event, ...args) => {
        const rule = globalThis.__catalogRules[channel];
        if (!rule) return original(event, ...args);
        // 응답 객체가 회수되면 Electron이 오류로 끝내므로 대기 중인 요청을 붙잡아 둡니다.
        if (rule.mode === 'hang')
          return new Promise((resolve) => {
            globalThis.__catalogPending.push({ event, resolve });
          });
        const next = () => original(event, ...args);
        // 규칙 안에서 응답을 멈출 때도 요청을 붙잡아 둡니다(hold).
        const hold = () => new Promise((resolve) => globalThis.__catalogPending.push({ event, resolve }));
        if (rule.mode === 'replace') return rule.fn(args, undefined, next, hold);
        // 전달 직전에 값을 복제해 화면별 가상 권한·선택값이 main의 연결 상태에 남지 않게 합니다.
        return rule.fn(args, structuredClone(await next()), next, hold);
      });
    }
    // 파일 선택 창 대신 캡처가 지정한 파일을 돌려줍니다.
    const pick = () =>
      Promise.resolve(
        globalThis.__catalogFiles.length
          ? { canceled: false, filePaths: [globalThis.__catalogFiles.shift()].flat() }
          : { canceled: true, filePaths: [] },
      );
    dialog.showOpenDialog = pick;
    // 미저장 초안의 이탈 확인이 다음 장면의 새로고침을 막지 않게 합니다(초안은 장면마다 버립니다).
    for (const window of BrowserWindow.getAllWindows())
      window.webContents.on('will-prevent-unload', (event) => event.preventDefault());
  });
}

/** 채널별 규칙을 설정합니다. fn은 (args, value, next) => 응답 을 만드는 함수 본문 문자열이며 장면 상태는 globalThis.__catalogState에 둡니다. */
export async function setRules(application, rules = {}) {
  await application.evaluate((_, value) => {
    // 규칙이 장면 안에서만 쓰는 값(호출 횟수·임시 초안)을 장면마다 비웁니다.
    globalThis.__catalogState = {};
    globalThis.__catalogRules = Object.fromEntries(
      Object.entries(value).map(([channel, rule]) => [
        channel,
        {
          mode: rule.mode,
          // 캡처 스크립트가 직접 쓴 규칙만 실행합니다.
          fn: rule.fn ? new Function('args', 'value', 'next', 'hold', rule.fn) : null,
        },
      ]),
    );
  }, rules);
}

/** 다음 파일 선택 창이 돌려줄 파일 경로를 지정합니다. */
export async function queueFiles(application, paths) {
  await application.evaluate((_, value) => {
    globalThis.__catalogFiles.push(...value);
  }, paths);
}

/** 문서 등록용 원본(PDF·그림·스캔 PDF·엑셀·PPTX)을 임시 폴더에 만듭니다. */
export async function makeFixtures(root) {
  const directory = join(root, 'files');
  await execute(python, [join(appRoot, 'tests/screen-catalog/fixtures.py'), directory], {
    cwd: projectRoot,
    env: { ...process.env, PYTHONPATH: projectRoot },
  });
  const { default: PptxGenJS } = await import('pptxgenjs');
  const deck = new PptxGenJS();
  const titles = ['주간 진행 보고', '경고 처리 흐름', '다음 주 계획'];
  titles.forEach((title, index) => {
    const slide = deck.addSlide();
    slide.addText(title, { x: 0.5, y: 0.4, w: 9, h: 0.8, fontSize: 28, bold: true });
    slide.addText(`항목 ${index + 1}: 센서 경고 기준을 정리했습니다.`, { x: 0.5, y: 1.4, w: 9, h: 0.6, fontSize: 18 });
    if (index === 1) slide.addImage({ path: join(directory, '계기판-경고.png'), x: 1, y: 2.2, w: 6, h: 3 });
  });
  await deck.writeFile({ fileName: join(directory, '주간-진행-보고.pptx') });
  return directory;
}
