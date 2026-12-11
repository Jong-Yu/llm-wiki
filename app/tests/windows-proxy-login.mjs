// 공개 ZIP의 실제 Windows 앱이 Chromium 프록시를 통해 로그인하고 인증 조회까지 마치는지 검사한다.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const [executable, reportFile] = process.argv.slice(2);
assert(process.platform === 'win32' && executable && reportFile, 'Windows EXE and report path required');
const profile = await mkdtemp(join(tmpdir(), 'wiki-proxy-login-'));
const account = 'Proxy smoke';
const token = 'synthetic-proxy-test-token-1234567890';
const access = {
  user_id: 'proxy-smoke', display_name: account, memberships: {}, default_tenant: null,
  policy_revision: 'a'.repeat(64), access_revision: 'b'.repeat(64),
};
const report = { ok: false, directRequests: 0, proxyLogins: 0, proxyAccessReads: 0 };
const deadline = AbortSignal.timeout(75_000);

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening', { signal: deadline });
  return 'http://127.0.0.1:' + server.address().port;
}

// 직접 연결은 항상 실패시킨다. 고친 앱만 로컬 프록시를 통해 성공할 수 있다.
const direct = createServer((_request, response) => {
  report.directRequests++;
  response.writeHead(503).end();
});
let origin;
const proxy = createServer(async (request, response) => {
  let data;
  if (request.url === origin + '/api/v1/auth/login' && request.method === 'POST') {
    let body = '';
    for await (const chunk of request) body += chunk;
    if (body === JSON.stringify({ name: account }) && !request.headers.authorization) {
      report.proxyLogins++;
      data = { ...access, token };
    }
  }
  if (request.url === origin + '/api/v1/access-context' && request.method === 'GET'
      && request.headers.authorization === 'Bearer ' + token && !request.headers.cookie) {
    report.proxyAccessReads++;
    data = access;
  }
  if (!data) return response.writeHead(403).end();
  response.writeHead(200, {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
    'Set-Cookie': 'synthetic-session=unused; Path=/',
  }).end(JSON.stringify({ data, meta: { trace_id: 'c'.repeat(32) } }));
});
// 이 모의 프록시는 외부로 연결을 중계하지 않는다.
proxy.on('connect', (_request, socket) => socket.destroy());

// 배포한 렌더러의 입력과 로그인 폼을 사용하고, 배정 대기 화면에서 기존 bridge로 조회한다.
async function loginFromPage(name, serverUrl) {
  async function waitFor(selector) {
    const end = Date.now() + 20_000;
    while (Date.now() < end) {
      const element = document.querySelector(selector);
      if (element) return element;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error('Timed out waiting for ' + selector);
  }
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  for (const [key, value] of Object.entries({ name, serverUrl })) {
    const input = await waitFor('input[name="' + key + '"]');
    setValue.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }
  (await waitFor('form button[type="submit"]:enabled')).click();
  await waitFor('#assignment-title');
  const result = await window.wiki.connection.refreshAccess();
  return result.ok && result.data.status === 'connected' && result.data.userId === 'proxy-smoke';
}

let application;
let inspector;
try {
  origin = await listen(direct);
  const proxyUrl = await listen(proxy);
  const environment = { ...process.env };
  for (const key of Object.keys(environment)) {
    if (/^(?:https?_proxy|all_proxy|no_proxy|node_use_env_proxy|node_options|electron_run_as_node)$/i.test(key))
      delete environment[key];
  }
  application = spawn(executable, [
    '--user-data-dir=' + profile, '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1',
    '--proxy-server=' + proxyUrl, '--proxy-bypass-list=<-loopback>', '--disable-background-networking',
  ], { env: environment, stdio: ['ignore', 'ignore', 'pipe'] });
  let launchError;
  application.once('error', (error) => { launchError = error; });
  let debuggerPort;
  let startupText = '';
  application.stderr.on('data', (chunk) => {
    startupText = (startupText + chunk.toString()).slice(-4096);
    debuggerPort ??= /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//.exec(startupText)?.[1];
  });
  let page;
  while (!page) {
    if (launchError) throw launchError;
    assert.equal(application.exitCode, null, 'Application stopped before login');
    if (!debuggerPort) {
      // Windows GUI 앱이 stderr를 전달하지 않는 경우에도 새 프로필에서 연 포트만 사용한다.
      const portFile = await readFile(join(profile, 'DevToolsActivePort'), 'utf8').catch(() => '');
      debuggerPort = /^(\d+)\r?\n/.exec(portFile)?.[1];
    }
    if (debuggerPort) {
      const response = await fetch('http://127.0.0.1:' + debuggerPort + '/json/list', { signal: deadline });
      const targets = await response.json();
      page = targets.find((target) => target.type === 'page' && target.url.startsWith('file:')
        && new URL(target.url).pathname.endsWith('/renderer/index.html'));
    }
    if (!page) await delay(100, undefined, { signal: deadline });
  }
  inspector = new WebSocket(page.webSocketDebuggerUrl);
  await once(inspector, 'open', { signal: deadline });
  const expression = '(' + loginFromPage.toString() + ')(' + JSON.stringify(account) + ',' + JSON.stringify(origin) + ')';
  inspector.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate',
    params: { expression, awaitPromise: true, returnByValue: true } }));
  let reply;
  do {
    const [event] = await once(inspector, 'message', { signal: deadline });
    reply = JSON.parse(event.data);
  } while (reply.id !== 1);
  assert.equal(reply.result?.result?.value, true,
    reply.result?.exceptionDetails?.exception?.description ?? 'Packaged app login or refresh failed');
  assert.equal(report.directRequests, 0);
  assert.equal(report.proxyLogins, 1);
  assert(report.proxyAccessReads > 0);
  report.ok = true;
} finally {
  inspector?.close();
  if (application?.pid && application.exitCode === null) {
    // 트레이에 남는 앱과 이번 검사의 자식 프로세스만 종료한다.
    const kill = spawnSync('taskkill.exe', ['/PID', String(application.pid), '/T', '/F'], { timeout: 10_000, stdio: 'ignore' });
    if (kill.status !== 0) {
      report.ok = false;
      report.cleanupFailed = true;
      process.exitCode = 1;
    }
    application.stderr.destroy();
    application.unref();
  }
  for (const server of [proxy, direct]) {
    server.closeAllConnections();
    server.close();
  }
  await writeFile(reportFile, JSON.stringify(report, null, 2) + '\n');
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
