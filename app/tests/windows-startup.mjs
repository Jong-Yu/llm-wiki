// 공개 포터블이 실제 Windows에서 창을 띄우는지 확인한다. 이전 버전의 설정·서버 끊김·남아 있는 앱을 함께 재현한다.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const [previous, current, reportFile] = process.argv.slice(2);
assert(process.platform === 'win32' && previous && current && reportFile, 'Windows EXE paths and report path required');
const root = await mkdtemp(join(tmpdir(), 'wiki-startup-'));
const account = 'Startup smoke';
const access = {
  user_id: 'startup-smoke', display_name: account, memberships: {}, default_tenant: null,
  policy_revision: 'a'.repeat(64), access_revision: 'b'.repeat(64),
};
const report = { previous, current, scenarios: [] };
let hang = false;
let requests = 0;
const server = createServer(async (request, response) => {
  requests++;
  for await (const _chunk of request);
  if (hang) return;
  const data = request.url.endsWith('/auth/login')
    ? { ...access, token: 'synthetic-startup-test-token-1234567890' } : access;
  response.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
    .end(JSON.stringify({ data, meta: { trace_id: 'c'.repeat(32) } }));
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const origin = 'http://127.0.0.1:' + server.address().port;

function start(executable, profile, extra = []) {
  const child = spawn(executable, ['--user-data-dir=' + profile, '--disable-background-networking', ...extra],
    { stdio: ['ignore', 'pipe', 'pipe'] });
  child.text = '';
  for (const stream of [child.stdout, child.stderr])
    stream.on('data', (chunk) => { child.text = (child.text + chunk).slice(-3000); });
  child.on('error', (error) => { child.text += error.message; });
  return child;
}
/** MainWindowHandle은 화면에 보이는 창(안내 창 포함)이 있을 때만 0이 아니다. */
function windowOf(pid) {
  const result = spawnSync('powershell.exe', ['-NoProfile', '-Command',
    `[Console]::OutputEncoding=[Text.Encoding]::UTF8; $p = Get-Process -Id ${pid} -ErrorAction SilentlyContinue; "$($p.MainWindowHandle)|$($p.MainWindowTitle)"`], { encoding: 'utf8' });
  const [handle, title = ''] = result.stdout.trim().split('|');
  return Number(handle || 0) !== 0 ? { title } : null;
}
/** 안내 창의 제목은 항상 같으므로 화면에 적힌 글을 읽는다. */
function dialogText(pid) {
  return spawnSync('powershell.exe', ['-NoProfile', '-Command',
    `[Console]::OutputEncoding=[Text.Encoding]::UTF8; Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes; $w = [Windows.Automation.AutomationElement]::FromHandle((Get-Process -Id ${pid}).MainWindowHandle); $w.FindAll('Descendants', [Windows.Automation.Condition]::TrueCondition) | ForEach-Object { $_.Current.Name }`],
  { encoding: 'utf8' }).stdout;
}
const visible = (pid) => windowOf(pid) !== null;
async function observe(child, seconds) {
  const begin = Date.now();
  while (Date.now() - begin < seconds * 1000) {
    if (child.exitCode !== null) return { visible: false, exited: child.exitCode, seconds: (Date.now() - begin) / 1000 };
    const window = windowOf(child.pid);
    if (window) return { visible: true, title: window.title, seconds: (Date.now() - begin) / 1000 };
    await delay(200);
  }
  return { visible: false, exited: null, seconds };
}
/** 새 프로필에 기록된 디버깅 포트로 앱 화면에서 식을 실행한다. */
async function evaluate(profile, expression) {
  let page;
  for (let attempt = 0; !page && attempt < 200; attempt++) {
    const port = /^(\d+)/.exec(await readFile(join(profile, 'DevToolsActivePort'), 'utf8').catch(() => ''))?.[1];
    if (port) page = (await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json()).catch(() => []))
      .find((item) => item.type === 'page');
    if (!page) await delay(200);
  }
  assert(page, 'App page did not open');
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  await once(socket, 'open');
  try {
    socket.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
    const [event] = await once(socket, 'message', { signal: AbortSignal.timeout(60_000) });
    return JSON.parse(event.data).result?.result?.value;
  } finally {
    socket.close();
  }
}
async function stop(child) {
  if (child.exitCode !== null) return;
  spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  await delay(1000);
}
async function scenario(name, executable, profile, seconds = 40) {
  const before = requests;
  const child = start(executable, profile);
  const result = await observe(child, seconds);
  const text = result.title === 'Error' ? dialogText(child.pid) : undefined;
  report.scenarios.push({ name, ...result, text, serverRequests: requests - before, output: child.text });
  await stop(child);
  return requests - before;
}
async function login(profile) {
  const child = start(previous, profile, ['--remote-debugging-port=0']);
  try {
    const run = async (name, serverUrl) => {
      const wait = async (selector) => {
        for (let i = 0; i < 200; i++) {
          const item = document.querySelector(selector);
          if (item) return item;
          await new Promise((done) => setTimeout(done, 100));
        }
        throw new Error('Timed out: ' + selector);
      };
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      for (const [key, value] of Object.entries({ name, serverUrl })) {
        const input = await wait('input[name="' + key + '"]');
        set.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }
      (await wait('form button[type="submit"]:enabled')).click();
      await wait('#assignment-title');
      return true;
    };
    assert.equal(await evaluate(profile, `(${run})(${JSON.stringify(account)},${JSON.stringify(origin)})`), true);
    // 보호 저장 키가 든 Local State는 약 10초 뒤에 기록되므로, 그전에 끄면 저장한 로그인을 다시 열 수 없다.
    await delay(12_000);
  } finally {
    await stop(child);
  }
}
/** 앱 폴더의 접근 권한을 바꾸고 걸린 시간을 남긴다. */
function changeAccess(folder, ...options) {
  const begin = Date.now();
  const result = spawnSync('icacls.exe', [folder, ...options, '/Q'], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  return (Date.now() - begin) / 1000;
}
const pageText = 'document.body.innerText.slice(0, 600)';

try {
  await scenario('current-new-profile', current, join(root, 'fresh-current'));
  const saved = join(root, 'saved');
  await login(saved);
  const copy = async (name) => {
    const target = join(root, name);
    await cp(saved, target, { recursive: true });
    await rm(join(target, 'DevToolsActivePort'), { force: true });
    return target;
  };

  // 저장한 로그인은 다시 입력하지 않아도 복원돼야 한다.
  let profile = await copy('upgraded');
  let before = requests;
  let child = start(current, profile, ['--remote-debugging-port=0']);
  let result = await observe(child, 40);
  const restored = await evaluate(profile, `new Promise((done) => { const end = Date.now() + 15000; (function look() {
    if (document.querySelector('#assignment-title')) done(true); else if (Date.now() > end) done(false); else setTimeout(look, 100); })(); })`);
  assert(requests > before, 'Saved login was not used, so the offline scenario would prove nothing');
  report.scenarios.push({ name: 'current-upgraded-profile', ...result, restored, page: await evaluate(profile, pageText) });
  await stop(child);

  hang = true;
  profile = await copy('hang-current');
  child = start(current, profile, ['--remote-debugging-port=0']);
  result = await observe(child, 40);
  await delay(1000);
  const waitingPage = await evaluate(profile, pageText);
  await delay(12_000);
  report.scenarios.push({ name: 'current-server-not-responding', ...result, waitingPage, page: await evaluate(profile, pageText) });
  await stop(child);
  hang = false;

  // 창을 닫아 트레이에만 남은 앱이 있을 때 새 앱을 실행한다.
  for (const [name, running] of [['previous-app-in-tray', previous], ['same-app-in-tray', current]]) {
    const shared = await copy(name);
    const old = start(running, shared);
    const opened = await observe(old, 40);
    spawnSync('powershell.exe', ['-NoProfile', '-Command', `(Get-Process -Id ${old.pid}).CloseMainWindow()`]);
    await delay(2000);
    const hidden = old.exitCode === null && !visible(old.pid);
    const next = start(current, shared);
    result = await observe(next, 20);
    report.scenarios.push({ name, firstOpened: opened.visible, firstHidden: hidden, ...result,
      firstWindowShown: visible(old.pid), output: next.text });
    await stop(next);
    await stop(old);
  }

  const damaged = await copy('damaged');
  await writeFile(join(damaged, 'notification-device.json'), '');
  await scenario('current-damaged-device-file', current, damaged, 20);

  // 다른 프로그램이 상위 폴더에 남긴 앱 패키지 권한을 물려받은 상태를 만든다.
  const stray = '*S-1-15-2-999-999-999:(OI)(CI)(RX)';
  for (const [name, app] of [['previous-stray-package-access', previous], ['current-stray-package-access', current]]) {
    const changeSeconds = changeAccess(dirname(app), '/grant', stray);
    await scenario(name, app, join(root, name));
    report.scenarios.at(-1).changeSeconds = changeSeconds;
  }
  await scenario('current-after-repair', current, join(root, 'after-repair'));
  // 소유자까지 권한을 바꿀 수 없으면 창 없이 꺼지는 대신 이유를 알려야 한다. 검사용 컴퓨터의 폴더라 되돌리지 않는다.
  changeAccess(dirname(current), '/remove', '*S-1-15-2-1');
  changeAccess(dirname(current), '/deny', '*S-1-3-4:(WDAC)', '*S-1-1-0:(WDAC)');
  await scenario('current-unrepairable-access', current, join(root, 'unrepairable'));

  const found = Object.fromEntries(report.scenarios.map((item) => [item.name, item]));
  assert(found['current-new-profile'].visible);
  assert(found['current-upgraded-profile'].visible && restored, 'Saved login was not restored');
  const offline = found['current-server-not-responding'];
  assert(offline.visible && offline.seconds < 6, 'Window waited for the server');
  assert(found['previous-app-in-tray'].firstHidden && found['previous-app-in-tray'].visible, 'Older running app was not explained');
  assert(found['same-app-in-tray'].firstHidden && !found['same-app-in-tray'].visible && found['same-app-in-tray'].firstWindowShown,
    'Second launch of the same version must only show the open app');
  assert.match(found['current-damaged-device-file'].text ?? '', /알림 기기 파일/, 'Startup error was not shown');
  assert(found['current-stray-package-access'].visible, 'Stray package access was not repaired');
  assert(found['current-after-repair'].visible);
  assert.match(found['current-unrepairable-access'].text ?? '', /접근 권한/, 'Unrepairable access was not explained');
} catch (error) {
  report.error = String(error?.stack ?? error);
  process.exitCode = 1;
} finally {
  server.closeAllConnections();
  server.close();
  await writeFile(reportFile, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }).catch(() => {});
}
