// 공개 포터블이 실제 Windows에서 창을 띄우는지 확인한다. 이전 버전의 설정·서버 끊김·남아 있는 앱을 함께 재현한다.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
/** MainWindowHandle은 화면에 보이는 창이 있을 때만 0이 아니다. */
function visible(pid) {
  const result = spawnSync('powershell.exe', ['-NoProfile', '-Command',
    `(Get-Process -Id ${pid} -ErrorAction SilentlyContinue).MainWindowHandle`], { encoding: 'utf8' });
  return Number(result.stdout.trim() || 0) !== 0;
}
async function observe(child, seconds) {
  const begin = Date.now();
  while (Date.now() - begin < seconds * 1000) {
    if (child.exitCode !== null) return { visible: false, exited: child.exitCode, seconds: (Date.now() - begin) / 1000 };
    if (visible(child.pid)) return { visible: true, seconds: (Date.now() - begin) / 1000 };
    await delay(200);
  }
  return { visible: false, exited: null, seconds };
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
  report.scenarios.push({ name, ...result, serverRequests: requests - before, output: child.text });
  await stop(child);
  return requests - before;
}
async function login(profile) {
  const child = start(previous, profile, ['--remote-debugging-port=0']);
  try {
    let page;
    for (let attempt = 0; !page && attempt < 200; attempt++) {
      const port = /^(\d+)/.exec(await readFile(join(profile, 'DevToolsActivePort'), 'utf8').catch(() => ''))?.[1];
      if (port) page = (await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json()).catch(() => []))
        .find((item) => item.type === 'page');
      if (!page) await delay(200);
    }
    assert(page, 'Previous app page did not open');
    const socket = new WebSocket(page.webSocketDebuggerUrl);
    await once(socket, 'open');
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
    socket.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: {
      expression: `(${run})(${JSON.stringify(account)},${JSON.stringify(origin)})`, awaitPromise: true, returnByValue: true } }));
    const [event] = await once(socket, 'message', { signal: AbortSignal.timeout(60_000) });
    assert.equal(JSON.parse(event.data).result?.result?.value, true, event.data);
    socket.close();
    // 보호 저장 키가 든 Local State는 약 10초 뒤에 기록되므로, 그전에 끄면 저장한 로그인을 다시 열 수 없다.
    await delay(12_000);
  } finally {
    await stop(child);
  }
}

try {
  await scenario('previous-new-profile', previous, join(root, 'fresh-previous'));
  await scenario('current-new-profile', current, join(root, 'fresh-current'));
  const saved = join(root, 'saved');
  await login(saved);
  const copy = async (name) => {
    const target = join(root, name);
    await cp(saved, target, { recursive: true });
    return target;
  };
  assert(await scenario('current-upgraded-profile', current, await copy('upgraded')) > 0,
    'Saved login was not restored, so the offline scenarios would prove nothing');
  hang = true;
  await scenario('previous-server-not-responding', previous, await copy('hang-previous'));
  await scenario('current-server-not-responding', current, await copy('hang-current'));
  hang = false;

  // 창을 닫아 트레이에만 남은 이전 앱이 있을 때 새 앱을 실행한다.
  const shared = await copy('tray');
  const old = start(previous, shared);
  const opened = await observe(old, 40);
  spawnSync('powershell.exe', ['-NoProfile', '-Command', `(Get-Process -Id ${old.pid}).CloseMainWindow()`]);
  await delay(2000);
  const hidden = old.exitCode === null && !visible(old.pid);
  const next = start(current, shared);
  const result = await observe(next, 20);
  report.scenarios.push({ name: 'previous-app-in-tray', previousOpened: opened.visible, previousHidden: hidden,
    ...result, previousWindowShown: visible(old.pid), output: next.text });
  await stop(next);
  await stop(old);

  const damaged = await copy('damaged');
  await writeFile(join(damaged, 'notification-device.json'), '');
  await scenario('current-damaged-device-file', current, damaged, 20);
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
