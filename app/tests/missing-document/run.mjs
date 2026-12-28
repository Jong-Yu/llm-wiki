import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { join, resolve, dirname } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { build, createServer } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { chromium, expect } from '@playwright/test';

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const project = resolve(appRoot, '..');
const root = await mkdtemp('/private/tmp/wiki-web-verify-missing-');
const evidence = process.env.WIKI_MISSING_CAPTURE_DIR;
if (evidence) await mkdir(evidence, { recursive: true });
const server = spawn(
  join(project, '.venv/bin/python'),
  ['-u', join(appRoot, 'tests/poc-ui/server.py'), join(root, 'fixture')],
  {
    cwd: project,
    env: { ...process.env, PYTHONPATH: project },
    stdio: ['ignore', 'pipe', 'pipe'],
  },
);
let error = '';
server.stderr.on('data', (chunk) => {
  error = (error + chunk).slice(-4000);
});
let vite, browser;
try {
  const url = await new Promise((accept, reject) => {
    const timeout = setTimeout(
      () => reject(new Error('Isolated server startup timeout: ' + error)),
      15000,
    );
    server.stdout.on('data', (chunk) => {
      const match = /READY (http:\/\/127\.0\.0\.1:\d+)/.exec(chunk.toString());
      if (match) {
        clearTimeout(timeout);
        accept(match[1]);
      }
    });
    server.once('exit', () => {
      clearTimeout(timeout);
      reject(new Error(error || 'Isolated server exited'));
    });
  });
  const alias = {
    '@main': join(appRoot, 'src/main'),
    '@contracts': join(appRoot, 'src/shared/contracts'),
    '@renderer': join(appRoot, 'src/renderer'),
  };
  await build({
    configFile: false,
    root: appRoot,
    logLevel: 'error',
    resolve: { alias },
    ssr: { noExternal: true },
    build: {
      ssr: join(appRoot, 'tests/missing-document/fixture.ts'),
      outDir: join(root, 'compiled'),
      rolldownOptions: { output: { entryFileNames: 'fixture.mjs' } },
    },
  });
  const { createFixture } = await import(
    pathToFileURL(join(root, 'compiled/fixture.mjs')).href
  );
  const fixture = await createFixture(root, project, url);
  vite = await createServer({
    configFile: false,
    root: join(appRoot, 'tests/missing-document'),
    logLevel: 'error',
    plugins: [react(), tailwindcss()],
    resolve: { alias },
    server: { host: '127.0.0.1', port: 0 },
  });
  await vite.listen();
  const address = vite.httpServer.address();
  assert(address && typeof address !== 'string');
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage({
    viewport: { width: 1280, height: 900 },
  });
  const failures = [];
  page.on('pageerror', (error) => failures.push(error.message));
  async function prepare(target, recent, execute = fixture.execute) {
    await target.exposeFunction('fixtureState', fixture.state);
    await target.exposeFunction('fixtureList', fixture.listDocuments);
    await target.exposeFunction('fixtureExecute', execute);
    const state = fixture.state();
    assert(state.ok && state.data.status === 'connected');
    await target.addInitScript(
      ({ key, value }) => window.localStorage.setItem(key, value),
      {
        key:
          'wiki.recent-documents.v1:' +
          JSON.stringify([state.data.userId, state.data.selection.tenant]),
        value: JSON.stringify(recent),
      },
    );
  }
  await prepare(page, [
    { document: '배터리-관리-시스템.md', openedAt: '2026-12-06T09:00:00Z' },
  ]);
  await page.goto(`http://127.0.0.1:${address.port}`);
  // 첫 화면은 개발 서버가 코드를 처음 변환하느라 바쁜 컴퓨터에서 5초를 넘기기도 합니다.
  await expect(
    page.getByRole('heading', {
      name: '‘온도센서-인터페이스.md’ 문서를 찾을 수 없습니다',
    }),
  ).toBeVisible({ timeout: 30_000 });
  const similar = page.getByRole('link', { name: /온도-센서-인터페이스/ });
  await expect(similar).toBeVisible();
  await expect(similar).toContainText('이름이 비슷함');
  await expect(
    page.getByRole('link', { name: /배터리-관리-시스템.*이름이 비슷함/ }),
  ).toHaveCount(0);
  const trashRow = page
    .getByRole('listitem')
    .filter({ hasText: '같은 주소가 휴지통에 있음' });
  await expect(trashRow).toBeVisible();
  await expect(
    page.getByRole('region', { name: '최근 연 문서' }).getByRole('link'),
  ).toHaveCount(1);
  console.log('PASS similar name, same-address trash row and recent list');
  for (const width of [1280, 320])
    for (const theme of ['light', 'dark']) {
      const visual = await browser.newPage({ viewport: { width, height: 900 } });
      await prepare(visual, [
        { document: '배터리-관리-시스템.md', openedAt: '2026-12-06T09:00:00Z' },
      ]);
      await visual.goto(`http://127.0.0.1:${address.port}`);
      await visual.evaluate((theme) => {
        document.body.dataset.wikiTheme = theme;
      }, theme);
      await expect(
        visual.getByRole('listitem').filter({ hasText: '같은 주소가 휴지통에 있음' }),
      ).toBeVisible();
      assert(
        await visual.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        `no horizontal overflow ${width}/${theme}`,
      );
      if (evidence)
        await visual.screenshot({
          animations: 'disabled',
          fullPage: true,
          path: join(evidence, `missing-${width}-${theme}.png`),
        });
      await visual.close();
    }
  console.log('PASS layout at 1280/320 light/dark');
  assert(!(await fixture.wiki()).includes('온도센서-인터페이스.md'));
  await trashRow.getByRole('button', { name: /복원$/ }).click();
  await expect.poll(async () => (await fixture.wiki()).includes('온도센서-인터페이스.md')).toBe(true);
  await expect.poll(() => page.evaluate(() => window.restoredCalls)).toBe(1);
  console.log('PASS same-address restore uses real trash API and reloads');
  await similar.click();
  await expect(page.getByTestId('where')).toHaveText(
    '/document?path=' + encodeURIComponent('온도-센서-인터페이스.md'),
  );
  await page.getByRole('button', { name: '문서 찾기' }).click();
  await expect(page.getByTestId('where')).toHaveText('/documents');
  assert.deepEqual(failures, []);
  console.log('PASS open similar document and search hand-off');
  // 비슷한 주소의 복원이 늦게 끝나도 현재 보고 있는 페이지를 유지합니다.
  for (const leave of [true, false]) {
    const retained = await browser.newPage();
    const document = '온도센서-인터페이스-v2.md';
    const release = Promise.withResolvers();
    await prepare(retained, [], async ({ operation, connectionId, expectedScope }) => {
      const restore = operation === 'restoreTrashMany';
      if (restore) await release.promise;
      const item = { kind: 'wiki', document, title: document, revision: 'a'.repeat(64), deleted_at: '2026-12-06T09:00:00Z', purge_at: '2027-01-05T09:00:00Z' };
      const data = restore
        ? { items: [{ kind: 'wiki', document, ok: true }], restored: 1, failed: 0 }
        : { items: operation === 'documentTrash' ? [item] : [], complete: true, truncated: false, skipped: [] };
      return { ok: true, data: { operation, connectionId, access: expectedScope, data } };
    });
    await retained.goto(page.url());
    await retained.getByRole('button', { name: '복원', exact: true }).click();
    if (leave) {
      await retained.getByRole('link', { name: '문서 목록' }).click();
      await expect(retained.getByTestId('where')).toHaveText('/documents');
    }
    release.resolve();
    await expect.poll(() => retained.evaluate(() => window.restoredCalls)).toBe(1);
    await expect(retained.getByTestId('where')).toHaveText(
      leave ? '/documents' : '/document?path=' + encodeURIComponent(document),
    );
    await retained.close();
  }
} finally {
  await browser?.close();
  await vite?.close();
  server.kill('SIGTERM');
  await new Promise((done) =>
    server.exitCode !== null ? done() : server.once('exit', done),
  );
  await rm(root, { recursive: true, force: true });
}
