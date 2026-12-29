import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { chromium, expect } from '@playwright/test';
import axe from 'axe-core';

const here = dirname(fileURLToPath(import.meta.url));
const app = resolve(here, '../..');
const diagnostics = resolve(app, '../.local/diagnostics');
await mkdir(diagnostics, { recursive: true });
// 같은 검사를 다시 실행해도 이전 화면·검증 기록을 덮어쓰지 않습니다.
const destination = await mkdtemp(
  resolve(
    diagnostics,
    `${new Date().toISOString().slice(0, 10)}-notification-registration-ui-`,
  ),
);
const temporary = await mkdtemp('/private/tmp/wiki-notification-ui-');
const built = await build({
  configFile: false,
  root: here,
  base: './',
  logLevel: 'error',
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@renderer': resolve(app, 'src/renderer'),
      '@contracts': resolve(app, 'src/shared/contracts'),
    },
  },
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
  build: {
    write: false,
    assetsInlineLimit: 1000000,
    lib: {
      entry: resolve(here, 'registration-renderer.tsx'),
      name: 'NotificationsFixture',
      formats: ['iife'],
    },
  },
});
const output = Array.isArray(built)
  ? built.flatMap((part) => part.output)
  : built.output;
const scripts = output
  .filter((part) => part.type === 'chunk')
  .map((part) => part.code)
  .join('\n');
const css = output
  .filter((part) => part.type === 'asset' && part.fileName.endsWith('.css'))
  .map((part) => part.source)
  .join('\n');
await writeFile(
  resolve(temporary, 'index.html'),
  `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>실제 알림 UI 격리 검증</title><style>body{margin:0}${css}</style></head><body><div id="root"></div><script>${scripts.replaceAll('</script', '<\\/script')}</script></body></html>`,
);
const base = pathToFileURL(resolve(temporary, 'index.html')).href;
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
const checks = [];
const errors = [];
const screenshots = [];
page.on('pageerror', (error) => errors.push(error.message));
// 검증의 reset/open은 명시 폐기이며 저장 복원 검사는 별도로 완료 상태를 기다립니다.
page.on('dialog', (dialog) => dialog.accept());
const detail = `/documents?workflowId=${'1'.repeat(32)}`;
const list = () => page.getByRole('region', { name: '알림', exact: true });
const work = () =>
  page.getByRole('region', { name: '문서 내용 확인', exact: true });
const action = (name) => page.getByRole('button', { name, exact: true });
function pass(name) {
  checks.push(name);
  console.log('PASS', name);
}
async function control(method, argument) {
  return page.evaluate(
    ({ method, argument }) => window.__notifications[method](argument),
    { method, argument },
  );
}
async function snapshot() {
  return control('snapshot');
}
async function open(path = detail) {
  await page.goto('about:blank');
  await page.goto(`${base}#${path}`);
  await expect(page.locator('.wiki-theme')).toBeVisible();
  await expect(
    page.getByRole('navigation', { name: '기본 메뉴' }),
  ).toBeVisible();
}
async function reset(path = detail, prepare) {
  await control('reset');
  if (prepare) await prepare();
  await open(path);
}
async function refreshed() {
  await action('상태 다시 확인').click();
  await expect(work().getByText('작업을 불러오고 있습니다')).toHaveCount(0);
  await expect(action('상태 다시 확인')).toBeEnabled();
}
async function available() {
  await expect(action('이 내용으로 등록 계속')).toBeEnabled();
}
async function settle() {
  await page.evaluate(
    () =>
      new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(done)),
      ),
  );
  await page.evaluate(() =>
    Promise.allSettled(
      document
        .getAnimations()
        .filter((animation) =>
          Number.isFinite(animation.effect?.getComputedTiming().endTime),
        )
        .map((animation) => animation.finished),
    ),
  );
}
/** 시안 대조를 요청한 경우에만 실 앱 프레임에 합성 등록 상태를 남깁니다. */
async function captureReview(id) {
  const output = process.env.WIKI_UI_TEST_CAPTURE_DIR;
  if (!output) return;
  const previous = page.viewportSize();
  await mkdir(output, { recursive: true });
  await page.setViewportSize({ width: 1296, height: 820 });
  await page.mouse.move(0, 0);
  await settle();
  await page.screenshot({ path: resolve(output, id + '.png') });
  await page.setViewportSize(previous);
}
async function layout(name) {
  for (const width of [1280, 720, 320]) {
    await page.setViewportSize({ width, height: 900 });
    for (const theme of ['light', 'dark']) {
      await page.evaluate((value) => {
        localStorage.setItem('llm-wiki.theme-preference', value);
        window.dispatchEvent(
          new StorageEvent('storage', { key: 'llm-wiki.theme-preference' }),
        );
      }, theme);
      await expect(page.locator('.wiki-theme')).toHaveAttribute(
        'data-wiki-theme',
        theme,
      );
      await settle();
      if (name === 'registration-content-editor')
        await page
          .getByRole('textbox', { name: '2페이지 등록할 내용' })
          .scrollIntoViewIfNeeded();
      const overflow = await page.evaluate(() => ({
        document: document.documentElement.scrollWidth - innerWidth,
        main: [
          ...document.querySelectorAll('[role="main"], [data-workspace-page]'),
        ]
          .filter((e) => e.getBoundingClientRect().width > 0)
          .map((e) => e.scrollWidth - e.clientWidth),
      }));
      assert.ok(
        overflow.document <= 1 && overflow.main.every((value) => value <= 1),
        `${name}/${width}/${theme} ${JSON.stringify(overflow)}`,
      );
      const file = `${name}-${width}-${theme}.png`;
      await page.screenshot({ path: resolve(destination, file) });
      screenshots.push(file);
    }
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.evaluate(() => {
    localStorage.setItem('llm-wiki.theme-preference', 'light');
    window.dispatchEvent(
      new StorageEvent('storage', { key: 'llm-wiki.theme-preference' }),
    );
  });
  await settle();
  pass(`${name}: 320/720/1280px light/dark no horizontal overflow`);
}
async function audit(name) {
  await page.evaluate(axe.source);
  const result = await page.evaluate(async () =>
    window.axe.run(document, {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa'] },
    }),
  );
  assert.deepEqual(
    result.violations,
    [],
    `${name} accessibility: ${JSON.stringify(result.violations)}`,
  );
  pass(`${name}: axe WCAG A/AA`);
}

const editor = (number = 2) =>
  work().getByRole('textbox', {
    name: `${number}페이지 등록할 내용`,
    exact: true,
  });
async function recover() {
  await action('저장 결과 확인').click();
  await expect(action('이 내용으로 등록 계속')).toBeEnabled();
}
async function continued() {
  await expect
    .poll(async () => (await snapshot()).detail.workflow.state)
    .toBe('running');
}
try {
  await open('/notifications');
  await expect(list().locator('[data-notification-row]')).toHaveCount(5);
  const rowHeight = await list()
    .locator('[data-notification-row]')
    .first()
    .evaluate((element) => element.getBoundingClientRect().height);
  // 시안 TD-05의 한 줄(점·아이콘·제목/설명·시각·열기) 높이입니다.
  assert.ok(rowHeight >= 44 && rowHeight <= 64, `row height ${rowHeight}`);
  // 시안은 필터 없이 처리할 일 | 소식 탭과 찾기만 둡니다.
  await expect(list().getByRole('group', { name: '알림 필터' })).toHaveCount(0);
  await expect(
    list().getByRole('searchbox', { name: '소식 찾기' }),
  ).toBeVisible();
  await layout('notification-list');
  await audit('notification-list');
  const iconDeleteButton = list().getByRole('button', {
    name: '합성 시스템 아키텍처 알림 삭제',
    exact: true,
  });
  assert.equal((await iconDeleteButton.textContent()).trim(), '');
  await iconDeleteButton.focus();
  await expect(
    page.getByRole('tooltip', {
      name: '합성 시스템 아키텍처 알림 삭제',
      exact: true,
    }),
  ).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('tooltip')).toHaveCount(0);
  await control('longTitle');
  await list().getByRole('button', { name: '새로고침', exact: true }).click();
  const longTitle = list()
    .locator('[data-notification-row] h2 span[tabindex="0"]')
    .first();
  await expect(longTitle).toContainText('매우 긴 파일 이름');
  assert.equal(
    await list()
      .locator('[data-notification-row]')
      .first()
      .evaluate((e) => e.getBoundingClientRect().height),
    rowHeight,
  );
  await longTitle.focus();
  await expect(page.getByRole('tooltip')).toContainText('매우 긴 파일 이름');
  await page.keyboard.press('Escape');
  await layout('notification-long-title');
  await reset('/notifications');
  await expect(list().locator('[data-notification-row]')).toHaveCount(5);
  pass(
    '알림 삭제는 아이콘 전용 / 키보드 설명·Escape / 긴 문서명에도 행·행동 위치 유지',
  );

  const search = list().getByRole('searchbox', { name: '소식 찾기' });
  const mark = list().getByRole('button', { name: '표시된 알림 읽음' });
  const refreshList = list().getByRole('button', {
    name: '새로고침',
    exact: true,
  });
  const entries = list().locator('[data-notification-row]');
  await action('이전 알림 더 보기').click();
  await expect(entries).toHaveCount(9);
  await search.fill('처리 기록 9');
  await expect(entries).toHaveCount(1);
  const reads = (await snapshot()).calls.list;
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect
    .poll(async () => (await snapshot()).calls.list)
    .toBeGreaterThan(reads);
  await expect(refreshList).toBeEnabled();
  await expect(entries).toHaveCount(1);
  await search.fill('');
  await list()
    .getByRole('button', { name: '합성 처리 기록 8 알림 삭제' })
    .click();
  await expect(refreshList).toBeEnabled();
  await expect(entries).toHaveCount(8);
  await search.fill('처리 기록 9');
  // 두 번째 쪽이 실패하면 앞쪽만 교체하지 않고, 접근 거부 때는 보관한 줄도 지웁니다.
  await page.evaluate(() => {
    const bridge = window.wiki.notifications;
    const read = bridge.list;
    bridge.list = async (request) => {
      if (request.cursor) throw new Error('두 번째 쪽 실패');
      return read(request);
    };
  });
  await refreshList.click();
  await expect(list().getByRole('alert')).toContainText('두 번째 쪽 실패');
  await expect(entries).toHaveCount(1);
  await control('deny');
  await refreshList.click();
  await expect(entries).toHaveCount(0);
  pass('포커스 갱신과 부분 실패 때 이전 쪽 검색 결과 유지 / 권한 회수 때 제거');

  // 읽던 목록을 갱신하는 사이 이동해도 같은 접근 범위에서 읽음을 한 번 저장합니다.
  async function openDuringRefresh() {
    await reset('/notifications');
    await expect(entries).toHaveCount(5);
    await page.evaluate(() => {
      const bridge = window.wiki.notifications;
      const read = bridge.list;
      bridge.list = async (request) => {
        if (request.filter !== 'all') return read(request);
        bridge.list = read;
        await new Promise((resolve) => (window.releaseList = resolve));
        return read(request);
      };
      window.dispatchEvent(new Event('focus'));
    });
    await expect(refreshList).toBeDisabled();
    await entries.first().getByRole('button', { name: '내용 확인' }).click();
    await available();
  }
  await openDuringRefresh();
  await page.evaluate(() => window.releaseList());
  await expect.poll(async () => (await snapshot()).calls.markRead).toBe(1);
  await page.goBack();
  await expect(entries).toHaveCount(5);
  await expect(
    entries.first().getByRole('img', { name: '읽지 않음' }),
  ).toHaveCount(0);
  assert.ok((await snapshot()).items[0].read_at);
  pass('갱신 중 연 알림도 이동 후 읽음 저장 및 목록 반영');

  await openDuringRefresh();
  await control('deny');
  await page.evaluate(() => window.releaseList());
  await page.goBack();
  await expect(list().getByText('소식을 불러오지 못했습니다')).toBeVisible();
  await expect(entries).toHaveCount(0);
  assert.equal((await snapshot()).calls.markRead ?? 0, 0);
  pass('갱신 중 접근 회수 시 대기하던 읽음 요청 폐기');

  // 100건씩 나눠 쓰는 중 마지막 요청만 실패하고 목록 재조회는 성공합니다.
  await reset('/notifications');
  await expect(entries).toHaveCount(5);
  await page.evaluate(() => {
    const bridge = window.wiki.notifications;
    const read = bridge.list;
    const template = window.__notifications.snapshot().items[0];
    const items = Array.from({ length: 101 }, (_, index) => ({
      ...template,
      notification_id: index.toString(16).padStart(32, '0'),
      title: `읽음 확인 ${index + 1}`,
    }));
    window.readChunks = [];
    bridge.list = async (request) => {
      const result = await read(request);
      const offset = Number(request.cursor);
      const next = offset + request.limit;
      return {
        ok: true,
        data: {
          ...result.data,
          items: structuredClone(items.slice(offset, next)),
          total_count: items.length,
          next_cursor: next < items.length ? String(next) : null,
          unread_count: items.filter((item) => !item.read_at).length,
        },
      };
    };
    bridge.markRead = async ({ notificationIds }) => {
      window.readChunks.push(notificationIds.length);
      if (window.readChunks.length === 2)
        return {
          ok: false,
          error: {
            code: 'storage_busy',
            message: '읽음 상태를 저장하지 못했습니다.',
          },
        };
      for (const item of items) {
        if (notificationIds.includes(item.notification_id))
          item.read_at = new Date().toISOString();
      }
      return { ok: true, data: { updated: notificationIds.length } };
    };
  });
  await refreshList.click();
  await expect(entries).toHaveCount(50);
  await action('이전 알림 더 보기').click();
  await expect(entries).toHaveCount(100);
  await action('이전 알림 더 보기').click();
  await expect(entries).toHaveCount(101);
  const anchor = entries.nth(71);
  await anchor.scrollIntoViewIfNeeded();
  const position = await anchor.boundingBox();
  const beforeFocus = (await snapshot()).calls.list;
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect
    .poll(async () => (await snapshot()).calls.list)
    .toBeGreaterThan(beforeFocus);
  await expect(refreshList).toBeEnabled();
  await expect(entries).toHaveCount(101);
  assert.deepEqual(await anchor.boundingBox(), position);
  await expect(action('이전 알림 더 보기')).toHaveCount(0);
  pass('포커스 갱신 뒤에도 세 쪽의 알림과 읽던 행 위치 유지');
  await mark.click();
  await expect(entries.getByRole('img', { name: '읽지 않음' })).toHaveCount(1);
  await refreshList.click();
  await expect(refreshList).toBeEnabled();
  await expect(list().getByRole('alert')).toContainText(
    '읽음 상태를 저장하지 못했습니다.',
  );
  await expect(list().getByRole('alert')).toContainText('100건');
  assert.deepEqual(await page.evaluate(() => window.readChunks), [100, 1]);
  await mark.click();
  await expect(entries.getByRole('img', { name: '읽지 않음' })).toHaveCount(0);
  await expect(list().getByRole('alert')).toHaveCount(0);
  assert.deepEqual(await page.evaluate(() => window.readChunks), [100, 1, 1]);
  pass('읽음 일부 실패는 재조회 뒤에도 안내하고 다시 시도할 때 남은 건만 저장');

  await reset('/notifications');
  await expect(entries).toHaveCount(5);
  await page.evaluate(() => {
    window.newsSeen = 0;
    window.newsKeys = ['설계', '검토'];
    window.wiki.workspace = {
      execute: async ({ operation, input }) => {
        if (operation === 'newsSeen') window.newsSeen++;
        if (operation === 'newsDismiss')
          window.newsKeys = window.newsKeys.filter(
            (key) => !input.keys.includes(key),
          );
        const items = window.newsKeys.map((key) => ({
          kind: 'relations_ready',
          key,
          document: key + '.md',
          time: new Date().toISOString(),
          count: 1,
          unread: !window.newsSeen,
        }));
        if (operation === 'newsQuery' && window.delayNews) {
          window.delayNews = false;
          await new Promise((resolve) => (window.releaseNews = resolve));
        }
        return {
          ok: true,
          data: {
            data: {
              items,
              total_count: items.length,
              unread_count: window.newsSeen ? 0 : items.length,
              window_days: 7,
              complete: !window.partialNews,
            },
          },
        };
      },
    };
  });
  await refreshList.click();
  await expect(list().locator('[data-news-row]')).toHaveCount(2);
  await search.fill('처리 기록 2');
  await mark.click();
  await expect(entries.getByRole('img', { name: '읽지 않음' })).toHaveCount(0);
  assert.deepEqual(
    (await snapshot()).items
      .filter((item) => item.read_at)
      .map((item) => item.title),
    ['합성 처리 기록 2'],
  );
  assert.equal(await page.evaluate(() => window.newsSeen), 0);
  await search.fill('설계');
  await expect(list().locator('[data-news-row]')).toHaveCount(1);
  await expect(mark).toBeDisabled();
  const markNews = list().getByRole('button', { name: '문서 소식 모두 읽음' });
  await expect(markNews).toBeDisabled();
  await search.fill('관계 추출 결과');
  await expect(mark).toBeDisabled();
  await markNews.click();
  assert.equal(await page.evaluate(() => window.newsSeen), 1);
  assert.equal((await snapshot()).calls.markRead, 1);
  pass('검색된 미독 알림만 저장 / 미독 소식 전체가 보일 때만 소식 읽음');

  await search.fill('');
  await page.evaluate(() => (window.newsSeen = 0));
  await refreshList.click();
  await expect(markNews).toBeEnabled();
  await mark.click();
  await expect(entries.getByRole('img', { name: '읽지 않음' })).toHaveCount(0);
  assert.equal(await page.evaluate(() => window.newsSeen), 0);
  pass('전체 목록에서도 표시된 알림 읽음과 문서 소식 모두 읽음 분리');

  await page.evaluate(() => (window.delayNews = true));
  await refreshList.click();
  await page.waitForFunction(() => !!window.releaseNews);
  const newsRows = list().locator('[data-news-row]');
  await newsRows.first().getByRole('button', { name: /소식 지우기/ }).click();
  await expect(newsRows).toHaveCount(1);
  await page.evaluate(() => window.releaseNews());
  await settle();
  await expect(newsRows).toHaveCount(1);
  pass('삭제 전 시작한 조회가 늦게 끝나도 지운 소식은 다시 표시하지 않음');

  await page.evaluate(() => {
    window.partialNews = true;
    const bridge = window.wiki.notifications;
    const read = bridge.list;
    bridge.list = async (request) => {
      const result = await read(request);
      return {
        ok: true,
        data: {
          ...result.data,
          items: [],
          total_count: 0,
          unread_count: 0,
          next_cursor: null,
        },
      };
    };
  });
  await refreshList.click();
  const partial = list().getByRole('alert');
  await expect(partial).toContainText('일부 문서');
  await expect(newsRows).toHaveCount(1);
  await search.fill('없는 문서');
  await expect(
    list().getByText('찾는 소식이 없습니다', { exact: true }),
  ).toHaveCount(0);
  await expect(list()).toContainText('확인한 범위');
  await search.fill('');
  await page.evaluate(() => (window.newsKeys = []));
  await partial.getByRole('button', { name: '소식 다시 불러오기' }).click();
  await expect(list().locator('[data-news-row]')).toHaveCount(0);
  await expect(partial).toBeVisible();
  await expect(list()).toContainText('확인한 범위');
  await page.evaluate(() => (window.partialNews = false));
  await partial.getByRole('button', { name: '소식 다시 불러오기' }).click();
  await expect(partial).toHaveCount(0);
  await expect(list().getByText('새 소식이 없습니다')).toBeVisible();
  pass(
    '일부 문서 누락은 조회와 검색 및 빈 결과에 표시하고 완전한 재조회 뒤 해제',
  );
  await reset('/notifications');
  await expect(entries).toHaveCount(5);

  const toolbarPositions = () =>
    list()
      .getByRole('button', { name: /^(표시된 알림 읽음|새로고침)$/ })
      .evaluateAll((buttons) =>
        buttons.map((button) => {
          const { x, y, width, height } = button.getBoundingClientRect();
          return { x, y, width, height };
        }),
      );
  const positions = await toolbarPositions();
  await control('fail', 'list');
  await list().getByRole('button', { name: '새로고침', exact: true }).click();
  await expect(list().getByRole('alert')).toContainText('합성 네트워크 실패');
  await expect(list().locator('[data-notification-row]')).toHaveCount(5);
  assert.deepEqual(await toolbarPositions(), positions);
  await list().getByRole('button', { name: '새로고침', exact: true }).click();
  await expect(list().getByRole('alert')).toHaveCount(0);
  assert.deepEqual(await toolbarPositions(), positions);
  pass(
    '조회 실패 동안 마지막 목록 유지 · 복구 후 안내 사라짐 · 도구줄 위치 유지',
  );
  const beforeDelete = await snapshot();
  const deleteButton = list().getByRole('button', {
    name: '합성 처리 기록 2 알림 삭제',
    exact: true,
  });
  await control('fail', 'dismiss');
  await deleteButton.click();
  await expect(list().getByRole('alert')).toContainText('합성 네트워크 실패');
  await expect(deleteButton).toBeVisible();
  await deleteButton.click();
  await expect(deleteButton).toHaveCount(0);
  assert.deepEqual((await snapshot()).detail, beforeDelete.detail);
  await open('/notifications');
  await expect(deleteButton).toHaveCount(0);
  assert.equal((await snapshot()).items.length, beforeDelete.items.length - 1);
  pass(
    '알림 삭제 실패 시 행 유지 / 삭제 후 재접속 유지 / 문서와 작업 이력 보존',
  );
  await list().getByRole('button', { name: '표시된 알림 읽음' }).click();
  assert.equal((await snapshot()).calls.approve ?? 0, 0);
  assert.equal((await snapshot()).calls.continue ?? 0, 0);
  // 읽어도 내용 확인이 남은 문서는 '내용 확인' 행동을 그대로 둡니다.
  await expect(
    list().getByRole('button', { name: '내용 확인', exact: true }),
  ).toHaveCount(1);
  pass('읽음 처리 후에도 내용 확인이 남은 문서는 내용 확인 행동 유지');
  await list().getByRole('button', { name: '내용 확인', exact: true }).click();
  await available();
  pass(
    '알림 64px 행 유지 / 읽음은 실행하지 않음 / 같은 문서 내용 화면으로 이동',
  );
  assert.equal((await snapshot()).calls.decide ?? 0, 0);
  assert.equal((await snapshot()).calls.approve ?? 0, 0);
  assert.equal((await snapshot()).calls.continue ?? 0, 0);
  assert.ok((await work().getByRole('button').count()) < 10);
  await expect(
    work().getByRole('button', { name: /승인|보류|이 PC/ }),
  ).toHaveCount(0);
  await expect(work().locator('details')).toHaveCount(0);
  await expect(
    work().getByRole('link', { name: '문서로 돌아가기', exact: true }),
  ).toHaveCount(0);
  await expect(
    work().getByRole('img', { name: '등록한 PDF의 2페이지 원본' }),
  ).toBeVisible();
  await expect(editor()).toBeVisible();
  const reviewPosition = page.getByRole('button', {
    name: /^확인 필요\s*1\s*\/\s*30\s*·\s*2페이지$/,
  });
  await expect(reviewPosition).toBeVisible();
  await reviewPosition.click();
  await expect(page.getByText('30개 확인 대상')).toBeVisible();
  await page.getByRole('combobox', { name: '탐색 범위' }).selectOption('all');
  await expect(page.getByText('170개 내용 구간')).toBeVisible();
  await page
    .getByRole('combobox', { name: '탐색 범위' })
    .selectOption('review');
  await page.keyboard.press('Escape');
  pass(
    '읽기만으로 실행하지 않음 / 페이지 30개는 선택 팝업 한곳 / 별도 승인 없음',
  );
  for (const width of [1280, 720, 320]) {
    for (const height of [900, 300]) {
      await page.setViewportSize({ width, height });
      const before = await page.evaluate(() => ({
        width: document.documentElement.scrollWidth,
        height: document.documentElement.scrollHeight,
      }));
      await reviewPosition.click();
      const picker = page.getByRole('group', {
        name: '페이지 선택',
        exact: true,
      });
      await expect(picker).toBeVisible();
      await settle();
      const rect = await picker.boundingBox();
      assert.ok(
        rect.x >= 11 &&
          rect.y >= 11 &&
          rect.x + rect.width <= width - 11 &&
          rect.y + rect.height <= height - 11,
        JSON.stringify({ width, height, rect }),
      );
      assert.deepEqual(
        await page.evaluate(() => ({
          width: document.documentElement.scrollWidth,
          height: document.documentElement.scrollHeight,
        })),
        before,
      );
      await expect(
        picker.getByRole('spinbutton', { name: '이동할 위치' }),
      ).toBeVisible();
      await expect(
        picker.getByRole('spinbutton', { name: '이동할 위치' }),
      ).toBeFocused();
      await expect(
        picker.getByRole('combobox', { name: '탐색 범위' }),
      ).toHaveCount(1);
      if (height === 900) {
        const file = `registration-picker-${width}.png`;
        await page.screenshot({ path: resolve(destination, file) });
        screenshots.push(file);
      }
      await page.keyboard.press('Escape');
      await expect(picker).toHaveCount(0);
      await expect(reviewPosition).toBeFocused();
    }
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(action('이전 확인 페이지')).toHaveText('');
  await expect(action('다음 확인 페이지')).toHaveText('');
  pass(
    '페이지 선택창 3너비·낮은 창 경계 안 배치 / 문서 스크롤 크기 유지 / 닫기 초점 / chevron 탐색',
  );

  await editor().fill('첫 페이지에 사용자가 입력한 수정 내용');
  await action('다음 확인 페이지').click();
  await editor(7).fill('다음 페이지의 독립적인 수정 내용');
  await action('이전 확인 페이지').click();
  await expect(editor()).toHaveValue('첫 페이지에 사용자가 입력한 수정 내용');
  await layout('registration-content-editor');
  await audit('registration-content-editor');
  const before = (await snapshot()).trace.length;
  await action('이 내용으로 등록 계속').evaluate((element) => {
    element.click();
    element.click();
  });
  await continued();
  let state = await snapshot();
  assert.deepEqual(
    state.trace
      .slice(before)
      .filter((kind) =>
        ['correct', 'read', 'decide', 'approve', 'continue'].includes(kind),
      ),
    ['correct', 'read', 'correct', 'read', 'decide', 'approve', 'continue'],
  );
  assert.equal(state.calls.correct, 2);
  assert.equal(state.calls.decide, 1);
  assert.equal(state.calls.approve, 1);
  assert.equal(state.calls.continue, 1);
  assert.ok(
    state.detail.workflow.pages.every((entry) => entry.state === 'usable'),
  );
  assert.match(state.detail.conversion.components.page_2, /UI 검증 전용/);
  pass(
    '여러 페이지 초안 유지 / 보정 저장 확인 뒤 전 페이지 선택 / 한 번의 등록 계속 / 원 보고 보존',
  );

  await expect(page).toHaveURL(/#\/documents\?jobId=9{32}$/);

  const comparison = (reviewed_count) => ({
    status: 'update',
    document: '합성 시스템 아키텍처.md',
    base_revision: 'b'.repeat(64),
    edited: true,
    reviewed_count,
    changed: 1,
    unchanged: 169,
    changes: [
      {
        kind: 'changed',
        title: '쪽 2 · 경고 기준',
        before: '경고 기준은 85도이다.',
        after: '경고 기준은 90도이다.',
        before_line: 11,
        after_line: 11,
        truncated: false,
      },
    ],
    other_documents: ['합성 시스템 아키텍처-2.md'],
  });
  await reset();
  await available();
  await control('updates', [comparison(0), comparison(0), comparison(3), comparison(3), comparison(3)]);
  const dialog = page.getByRole('dialog');
  const save = dialog.getByRole('button', { name: /에 저장$/ });
  await action('이 내용으로 등록 계속').click();
  await expect(dialog.getByText('경고 기준은 90도이다.')).toBeVisible();
  await layout('registration-update-review');
  await audit('registration-update-review');
  await dialog.getByRole('button', { name: '나중에' }).click();
  await expect(dialog).toHaveCount(0);
  assert.equal((await snapshot()).calls.continue ?? 0, 0);
  await action('이 내용으로 등록 계속').click();
  await expect(save).toBeVisible();
  // 비교를 열어 둔 사이에 관계 판단이 늘었으므로 저장하지 않고 새 비교를 다시 보입니다.
  await save.click();
  await expect(dialog.getByText(/직접 판단한 관계 3개/)).toBeVisible();
  assert.equal((await snapshot()).calls.continue ?? 0, 0);
  await save.click();
  await continued();
  assert.deepEqual((await snapshot()).bases, ['b'.repeat(64)]);
  pass(
    '같은 문서를 이어 쓰기 전 비교 / 나중에는 저장 안 함 / 달라진 비교 다시 확인 / 확인한 판본만 전달',
  );
  for (const stage of ['continue', 'clear']) {
    await reset();
    await available();
    await editor().fill('다른 화면에서 등록 완료');
    await page.evaluate((stage) => {
      const bridge =
        stage === 'continue'
          ? window.wiki.notifications
          : window.wiki.registrationDrafts;
      const run = bridge[stage];
      bridge[stage] = async (request) => {
        await new Promise((resolve) => {
          window.releaseRegistration = resolve;
        });
        return run(request);
      };
    }, stage);
    await action('이 내용으로 등록 계속').click();
    await page.waitForFunction(() => !!window.releaseRegistration);
    await page.evaluate(() => {
      location.hash = '/chat';
    });
    await expect(
      page.locator('[data-active=false] [data-workflow-detail]'),
    ).toHaveCount(1);
    await page.evaluate(() => window.releaseRegistration());
    await continued();
    await expect
      .poll(async () =>
        Object.values((await snapshot()).drafts).some(
          ({ data }) => data.cleared === 'registered',
        ),
      )
      .toBe(true);
    await settle();
    await expect(page).toHaveURL(/#\/chat$/);
    assert.equal(
      (await snapshot()).detail.workflow.execution.job_id,
      '9'.repeat(32),
    );
    pass(stage + ' 응답 전 화면 이동 시 등록과 초안 정리만 완료');
  }

  for (const mode of ['fail', 'lose']) {
    await reset();
    await available();
    await editor().fill(`${mode} 뒤에도 보존할 내용`);
    await control(mode, 'correct');
    await action('이 내용으로 등록 계속').click();
    await expect(action('저장 결과 확인')).toBeVisible();
    await expect(editor()).toHaveValue(`${mode} 뒤에도 보존할 내용`);
    state = await snapshot();
    assert.equal(state.calls.decide ?? 0, 0);
    assert.equal(state.calls.approve ?? 0, 0);
    assert.equal(state.calls.continue ?? 0, 0);
    await recover();
    await action('이 내용으로 등록 계속').click();
    await continued();
    state = await snapshot();
    assert.equal(new Set(state.requests.correct).size, 1);
    assert.equal(state.detail.corrections.length, 1);
    pass(`수정 저장 ${mode}: 후속 처리 중단 / 최초 ID·내용으로 복구`);
  }

  await reset();
  await available();
  await editor().fill('저장은 성공하고 조회만 실패한 내용');
  await control('fail', 'read');
  await action('이 내용으로 등록 계속').click();
  await expect(action('저장 결과 확인')).toBeVisible();
  state = await snapshot();
  assert.equal(state.calls.correct, 1);
  assert.equal(state.calls.decide ?? 0, 0);
  await recover();
  await action('이 내용으로 등록 계속').click();
  await continued();
  assert.equal((await snapshot()).calls.correct, 1);
  pass('수정 저장 성공 후 조회 실패: 보정 재저장 없이 확인부터 재개');

  for (const step of ['decide', 'approve', 'continue']) {
    await reset();
    await available();
    await control('lose', step);
    await action('이 내용으로 등록 계속').click();
    await expect(action('저장 결과 확인')).toBeVisible();
    state = await snapshot();
    if (step === 'decide') {
      assert.equal(state.calls.approve ?? 0, 0);
      await page.evaluate(() => {
        const bridge = window.wiki.notifications;
        const read = bridge.read;
        bridge.read = async (request) => {
          await new Promise((resume) => {
            window.resumeRead = resume;
          });
          return read(request);
        };
      });
      await action('저장 결과 확인').click();
      await expect(
        work().getByText(/저장 결과를 서버에서 확인하고 있습니다/),
      ).toBeVisible();
      await captureReview('CR-06');
      await page.waitForFunction(() => typeof window.resumeRead === 'function');
      await page.evaluate(() => window.resumeRead());
      await available();
    }
    if (step !== 'continue') assert.equal(state.calls.continue ?? 0, 0);
    if (step === 'continue') {
      await action('저장 결과 확인').click();
      await continued();
      await expect(action('이 내용으로 등록 계속')).toHaveCount(0);
      assert.equal((await snapshot()).calls.continue, 1);
    } else {
      if (step !== 'decide') await recover();
      await action('이 내용으로 등록 계속').click();
      await continued();
    }
    assert.equal(new Set((await snapshot()).requests[step]).size, 1);
    pass(`${step} 응답 유실: 원래 요청 확인 후 이어가기`);
  }

  await reset();
  await available();
  await editor().fill('충돌해도 지우지 않을 입력');
  await control('otherEdit');
  await action('이 내용으로 등록 계속').click();
  await expect(action('최신 내용과 비교')).toBeVisible();
  await expect(editor()).toHaveValue('충돌해도 지우지 않을 입력');
  state = await snapshot();
  assert.equal(state.calls.decide ?? 0, 0);
  assert.equal(state.calls.approve ?? 0, 0);
  assert.equal(state.calls.continue ?? 0, 0);
  await expect(
    work().getByText(/다른 변경이 먼저 등록할 내용을 수정했습니다/),
  ).toBeVisible();
  await captureReview('CR-07');
  await action('최신 내용과 비교').click();
  await expect(action('비교 닫기')).toBeVisible();
  assert.equal((await snapshot()).calls.correct, 1);
  pass('다른 변경과 충돌하면 입력 보존하고 등록 중단');

  // 보정 성공 직후 다른 기기에서 판본 또는 같은 위치의 내용을 바꿉니다.
  for (const mismatch of ['revision', 'content']) {
    await reset();
    await available();
    const basis = (await snapshot()).detail.workflow.revision;
    await editor().fill('내가 제출한 내용');
    await page.evaluate((mismatch) => {
      const bridge = window.wiki.notifications;
      const correct = bridge.correct;
      const read = bridge.read;
      bridge.correct = async (request) => {
        const result = await correct(request);
        bridge.correct = correct;
        if (mismatch === 'revision') window.__notifications.otherEdit();
        else
          bridge.read = async (request) => {
            const latest = await read(request);
            latest.data.corrections[0].content = '다른 기기의 내용';
            return latest;
          };
        return result;
      };
    }, mismatch);
    await action('이 내용으로 등록 계속').click();
    await action('최신 내용과 비교').click({ timeout: 5000 });
    await expect(action('이 내용으로 등록 계속')).toBeDisabled();
    await expect(editor()).toHaveValue('내가 제출한 내용');
    if (mismatch === 'content')
      await expect(work()).toContainText('다른 기기의 내용');
    state = await snapshot();
    assert.equal(
      Object.values(state.drafts)[0].data.draft.basisRevision,
      basis,
    );
    assert.equal(state.calls.correct, 1);
    for (const step of ['decide', 'approve', 'continue'])
      assert.equal(state.calls[step] ?? 0, 0);
    await action('초안 버리고 다시 작성').click();
    await expect(editor()).toBeEditable();
    if (mismatch === 'content')
      await expect(editor()).toHaveValue('다른 기기의 내용');
    await editor().fill('비교 후 다시 작성한 내용');
    assert.equal((await snapshot()).calls.correct, 1);
    if (mismatch === 'revision') {
      await action('이 내용으로 등록 계속').click();
      await continued();
      state = await snapshot();
      assert.equal(state.calls.correct, 2);
      assert.equal(state.detail.corrections[0].content, '비교 후 다시 작성한 내용');
    }
    pass(`보정 확인 중 ${mismatch} 불일치 시 최초 입력·판본 보존과 비교`);
  }

  await reset();
  await available();
  await control('changeAfterDecision');
  await action('이 내용으로 등록 계속').click();
  await expect(action('저장 결과 확인')).toBeVisible();
  state = await snapshot();
  assert.equal(state.calls.approve ?? 0, 0);
  assert.equal(state.calls.continue ?? 0, 0);
  pass('페이지 선택 응답에 다른 보정 참조가 들어오면 확정·실행 중단');

  await reset(
    `${detail}&initialTarget=${encodeURIComponent('기존 등록 이름.md')}`,
    () => control('clearTarget'),
  );
  await available();
  await expect(
    work().getByRole('textbox', { name: '문서 저장 이름' }),
  ).toHaveCount(0);
  await action('이 내용으로 등록 계속').click();
  await continued();
  assert.equal(
    (await snapshot()).detail.workflow.target_document,
    '기존 등록 이름.md',
  );
  pass('원래 등록의 저장 이름을 재입력 없이 승계');

  await reset(
    `${detail}&initialTarget=${encodeURIComponent('../잘못된 이름.md')}`,
    () => control('clearTarget'),
  );
  await expect(
    work().getByRole('textbox', { name: '문서 저장 이름' }),
  ).toBeVisible();
  await expect(action('이 내용으로 등록 계속')).toBeDisabled();
  pass('검증되지 않은 초기 저장 이름은 사용하지 않고 직접 입력 유지');

  await reset(detail, () => control('clearTarget'));
  await expect(
    work().getByRole('textbox', { name: '문서 저장 이름' }),
  ).toBeVisible();
  await editor().fill('목록으로 돌아와도 유지할 편집 내용');
  await page.evaluate(
    (path) => {
      location.hash = path;
    },
    `${detail}&initialTarget=${encodeURIComponent('나중에 확인한 이름.md')}`,
  );
  await expect(
    work().getByRole('textbox', { name: '문서 저장 이름' }),
  ).toHaveCount(0);
  await expect(editor()).toHaveValue('목록으로 돌아와도 유지할 편집 내용');
  await available();
  await action('이 내용으로 등록 계속').click();
  await continued();
  assert.equal(
    (await snapshot()).detail.workflow.target_document,
    '나중에 확인한 이름.md',
  );
  pass('같은 workflow에 나중에 도착한 저장 이름 적용 / 편집 초안 유지');

  await reset();
  await available();
  await editor().fill('창 복귀 뒤에도 원래 제출로 복구할 내용');
  await control('lose', 'correct');
  await action('이 내용으로 등록 계속').click();
  await expect(action('저장 결과 확인')).toBeVisible();
  await page.evaluate((path) => {
    location.hash = path;
  }, `${detail}&equivalentScope=1`);
  await recover();
  await action('이 내용으로 등록 계속').click();
  await continued();
  assert.equal(new Set((await snapshot()).requests.correct).size, 1);
  pass('동일 접근 범위의 객체가 갱신돼도 최초 제출 요청으로 복구');

  await reset(detail, () => control('missingText'));
  await available();
  await action('이 내용으로 등록 계속').click();
  await expect(
    work().getByText(/2페이지의 내용을 입력하거나 실제로 빈 페이지인지 확인/),
  ).toBeVisible();
  assert.equal((await snapshot()).calls.correct ?? 0, 0);
  await editor().fill('원본을 대조하여 직접 작성한 누락 내용');
  await action('이 내용으로 등록 계속').click();
  await continued();
  assert.equal(
    (await snapshot()).detail.corrections[0].content,
    '원본을 대조하여 직접 작성한 누락 내용',
  );
  pass('보관 문자가 없는 페이지는 입력 없이 진행 차단 / 직접 입력 후 등록');

  await reset(detail, () => control('missingText'));
  await available();
  await work()
    .getByRole('switch', { name: '원본에서 빈 페이지입니다' })
    .click();
  await action('이 내용으로 등록 계속').click();
  await continued();
  assert.equal((await snapshot()).detail.corrections[0].method, 'blank');
  assert.equal((await snapshot()).detail.corrections[0].content, '');
  pass('실제 빈 페이지 명시 확인을 빈 문자열 보정으로 등록');

  await reset(detail, () => control('generalUnit'));
  await available();
  await work()
    .getByRole('textbox', { name: '1문단 등록할 내용' })
    .fill('수정한 일반 문단');
  await action('이 내용으로 등록 계속').click();
  await continued();
  assert.equal(
    (await snapshot()).detail.corrections[0].unit_id,
    'paragraph-one',
  );
  pass('PDF 이외 문단은 원래 unit_id로 수정·등록');

  await reset(detail, () => control('partialWholeDocument'));
  const partialEditor = work().getByRole('textbox', {
    name: '문서 전체 등록할 내용',
  });
  await expect(partialEditor).toHaveValue(
    '첫 슬라이드에 보관한 본문\n\n둘째 슬라이드에 보관한 본문',
  );
  const documentPosition = action(/^(?:확인 필요\s*\d+\s*\/\s*\d+\s*·\s*)?문서 전체$/);
  await documentPosition.click();
  await page.getByRole('combobox', { name: '탐색 범위' }).selectOption('all');
  await page.getByRole('spinbutton', { name: '이동할 위치' }).fill('1');
  await action('이동').click();
  await expect(
    work().getByRole('textbox', { name: '1슬라이드 등록할 내용' }),
  ).toHaveAttribute('readonly', '');
  await expect(
    work().getByText(
      '구간별 내용은 참고용입니다. 수정은 문서 전체에서 이어가세요.',
    ),
  ).toBeVisible();
  await action('1슬라이드').click();
  await page
    .getByRole('combobox', { name: '탐색 범위' })
    .selectOption('review');
  await page.keyboard.press('Escape');
  await expect(
    work()
      .getByRole('status')
      .filter({ hasText: '그림의 내용을 문자로 읽지 못했습니다' }),
  ).toBeVisible();
  await action('이 내용으로 등록 계속').click();
  assert.equal((await snapshot()).calls.approve ?? 0, 0);
  await expect(work().getByText(/문서 전체의 내용을 입력하거나/)).toBeVisible();
  await partialEditor.fill(
    '첫 슬라이드에 보관한 본문\n\n둘째 슬라이드에 보관한 본문\n그림에서 확인한 보완 설명',
  );
  await action('이 내용으로 등록 계속').click();
  await continued();
  pass(
    '문서 전체 경고에도 보관된 부분 본문 표시 / 누락 경고 유지 / 수동 보완 전 확정 금지',
  );

  await reset(detail, async () => {
    await control('partialWholeDocument');
    await control('legacyUnitDraft', false);
  });
  await expect(partialEditor).toHaveValue(
    '사용자가 보완한 첫 슬라이드\n\n둘째 슬라이드에 보관한 본문',
  );
  await partialEditor.fill(`${await partialEditor.inputValue()}\n그림 보완`);
  await action('이 내용으로 등록 계속').click();
  await continued();
  let saved = (await snapshot()).detail.corrections;
  assert.equal(saved.length, 1);
  assert.equal(saved[0].whole_document, true);
  assert.match(saved[0].content, /사용자가 보완한 첫 슬라이드/);
  pass('이전 구간 초안을 전체 입력에 합친 뒤 단일 전체 보정으로 저장');

  await reset(detail, async () => {
    await control('partialWholeDocument');
    await control('legacyUnitDraft', 'recent');
  });
  await expect(work().getByText(/가장 최근에 고친 구간 초안/)).toBeVisible();
  await expect(page.locator('#registration-content')).toHaveValue(
    '사용자가 보완한 첫 슬라이드',
  );
  await captureReview('CR-02');
  await action('전체 초안 보기').click();
  await expect(partialEditor).toHaveValue('이전에 작성한 전체 초안');
  await partialEditor.fill('가장 최근에 보완한 전체 초안');
  await expect(
    work().getByText('이 기기에 초안 저장됨', { exact: true }),
  ).toBeVisible();
  await page.reload();
  await expect(work().getByText(/가장 최근에 고친 전체 초안/)).toBeVisible();
  await expect(partialEditor).toHaveValue('가장 최근에 보완한 전체 초안');
  await action('구간 초안 보기').click();
  await expect(page.locator('#registration-content')).toHaveValue(
    '사용자가 보완한 첫 슬라이드',
  );
  pass(
    '두 초안이 공존하면 마지막 편집 구간 복원 / 전환·재시작 뒤 두 입력 유지',
  );

  await reset(detail, async () => {
    await control('partialWholeDocument');
    await control('legacyUnitDraft', true);
  });
  await expect(partialEditor).toHaveValue('이전에 작성한 전체 초안');
  await expect(action('이 내용으로 등록 계속')).toBeDisabled();
  await expect(
    work().getByText(/전체와 개별 구간의 초안이 함께/),
  ).toBeVisible();
  await partialEditor.fill(
    '이전에 작성한 전체 초안\n사용자가 보완한 첫 슬라이드',
  );
  await documentPosition.click();
  await page.getByRole('spinbutton', { name: '이동할 위치' }).fill('1');
  await action('이동').click();
  await expect(
    work().getByRole('textbox', { name: '1슬라이드 등록할 내용' }),
  ).toHaveValue('사용자가 보완한 첫 슬라이드');
  await action('이 구간의 초안 취소').click();
  await action('이 내용으로 등록 계속').click();
  await continued();
  saved = (await snapshot()).detail.corrections;
  assert.equal(saved.length, 1);
  assert.match(saved[0].content, /사용자가 보완한 첫 슬라이드/);
  pass('이전 전체·구간 초안 공존은 모두 복원하고 명시 정리 전 저장 차단');

  await reset(detail, () => control('partialWholeDocument'));
  await partialEditor.fill('이미 제출한 전체 내용');
  await control('fail', 'correct');
  await action('이 내용으로 등록 계속').click();
  await expect(action('저장 결과 확인')).toBeVisible();
  await control('addUnitToSavedDraft');
  await open(detail);
  await expect(
    work().getByText(/이전에 제출한 문서 전체 내용으로/),
  ).toBeVisible();
  await documentPosition.click();
  await page.getByRole('spinbutton', { name: '이동할 위치' }).fill('1');
  await action('이동').click();
  await expect(action('이 구간의 초안 취소')).toBeDisabled();
  await expect(
    work().getByRole('textbox', { name: '1슬라이드 등록할 내용' }),
  ).toHaveValue('고정 제출과 별도로 남은 구간 초안');
  await action('제출한 전체 내용으로 등록 계속').click();
  await continued();
  const fixedState = await snapshot();
  assert.equal(new Set(fixedState.requests.correct).size, 1);
  assert.equal(
    fixedState.detail.corrections[0].content,
    '이미 제출한 전체 내용',
  );
  assert.equal(
    Object.values(fixedState.drafts)[0].data.draft.contents['unit:slide-one'],
    '고정 제출과 별도로 남은 구간 초안',
  );
  await control('complete');
  await open(detail);
  await expect(
    work().getByText(/등록이 완료되었습니다. 이전에 제출하지 않은/),
  ).toBeVisible();
  await expect(action('제출한 전체 내용으로 등록 계속')).toHaveCount(0);
  assert.equal((await snapshot()).calls.continue, fixedState.calls.continue);
  pass(
    '고정 제출은 구간 취소 차단 / 최초 요청으로 재개 / 별도 구간 초안 완료 뒤 보존',
  );

  await reset(detail, async () => {
    await control('partialWholeDocument');
    await control('laterAnalysisFailed');
  });
  await expect(work().getByText(/구체적인 실패 원인이 없습니다/)).toBeVisible();
  await expect(
    work().getByText(/그림의 내용을 문자로 읽지 못했습니다/),
  ).toHaveCount(0);
  pass('후속 분석 실패를 지난 변환 경고로 오인하지 않음');

  await reset(detail, () => control('conversionFailed'));
  await expect(work().getByText(/메모리 또는 실행 자원이 부족/)).toBeVisible();
  await expect(
    work().getByText('등록할 내용을 불러오고 있습니다…'),
  ).toHaveCount(0);
  await expect(work().getByText(/표시할 변환 내용이 없습니다/)).toBeVisible();
  await expect(action('이 내용으로 등록 계속')).toHaveCount(0);
  assert.equal((await snapshot()).calls.continue ?? 0, 0);
  pass(
    '변환 보고 없는 실패는 실제 원인과 빈 상태 표시 / 무한 로딩·무근거 재실행 없음',
  );

  await reset(detail, () => control('wholeDocument'));
  await available();
  await work()
    .getByRole('textbox', { name: '문서 전체 등록할 내용' })
    .fill('위치를 판별할 수 없어 원본 전체를 직접 작성한 내용');
  await action('이 내용으로 등록 계속').click();
  await continued();
  assert.equal((await snapshot()).detail.corrections[0].whole_document, true);
  pass('위치 불명 실패는 문서 전체 입력 후 등록');

  await reset(detail, () => control('wholeDocument', 170));
  await available();
  const wholeEditor = work().getByRole('textbox', {
    name: '문서 전체 등록할 내용',
  });
  const firstOriginal = work().getByRole('img', {
    name: '등록한 PDF의 1페이지 원본',
  });
  await expect(firstOriginal).toBeVisible();
  const firstSource = await firstOriginal.getAttribute('src');
  await wholeEditor.fill('원본 여러 페이지를 대조하며 작성하는 전체 문서 초안');
  await action('원본 1 / 170페이지').click();
  await page.getByRole('spinbutton', { name: '이동할 위치' }).fill('100.5');
  await expect(action('이동')).toBeDisabled();
  await page.getByRole('spinbutton', { name: '이동할 위치' }).fill('100');
  await action('이동').click();
  const original100 = work().getByRole('img', {
    name: '등록한 PDF의 100페이지 원본',
  });
  await expect(original100).toBeVisible();
  assert.notEqual(await original100.getAttribute('src'), firstSource);
  await expect(wholeEditor).toHaveValue(
    '원본 여러 페이지를 대조하며 작성하는 전체 문서 초안',
  );
  await action('다음 확인 페이지').click();
  await expect(
    work().getByRole('img', { name: '등록한 PDF의 101페이지 원본' }),
  ).toBeVisible();
  await action('이전 확인 페이지').click();
  await expect(original100).toBeVisible();
  await expect(wholeEditor).toHaveValue(
    '원본 여러 페이지를 대조하며 작성하는 전체 문서 초안',
  );
  await expect(
    work().getByText('이 기기에 초안 저장됨', { exact: true }),
  ).toBeVisible();
  state = await snapshot();
  assert.equal(state.calls.correct ?? 0, 0);
  assert.equal(state.calls.decide ?? 0, 0);
  assert.equal(
    Object.values(state.drafts)[0].data.draft.contents.whole_document,
    '원본 여러 페이지를 대조하며 작성하는 전체 문서 초안',
  );
  await action('이 내용으로 등록 계속').click();
  await continued();
  assert.equal((await snapshot()).detail.corrections[0].whole_document, true);
  pass('문서 전체 입력에서 PDF 1→100→101→100페이지 원본 대조 / 전체 초안 유지');

  await reset(detail, () => control('requiredInput'));
  await available();
  const retainedText = await editor().inputValue();
  assert.ok(retainedText.trim());
  assert.equal(
    (await snapshot()).detail.workflow.pages[0].input_required,
    true,
  );
  await action('이 내용으로 등록 계속').click();
  await expect(
    work().getByText(/2페이지의 내용을 입력하거나 실제로 빈 페이지인지 확인/),
  ).toBeVisible();
  state = await snapshot();
  assert.equal(state.calls.correct ?? 0, 0);
  assert.equal(state.calls.decide ?? 0, 0);
  await editor().fill(retainedText);
  await action('이 내용으로 등록 계속').click();
  await continued();
  state = await snapshot();
  assert.equal(state.calls.correct, 1);
  assert.equal(state.detail.corrections[0].method, 'manual');
  assert.equal(state.detail.corrections[0].content, retainedText);
  pass(
    '입력필수 부분은 기존 문자만으로 통과 차단 / 같은 문자 명시입력도 manual 보정',
  );

  await reset();
  await available();
  await editor().fill('앱을 다시 열어 복원할 편집');
  await expect(
    work().getByText('이 기기에 초안 저장됨', { exact: true }),
  ).toBeVisible();
  await page.reload();
  await available();
  await expect(editor()).toHaveValue('앱을 다시 열어 복원할 편집');
  await editor().fill('저장 직전 마지막 편집');
  const protectsPendingInput = await page.evaluate(() => {
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  });
  assert.equal(protectsPendingInput, true);
  await expect(
    work().getByText('이 기기에 초안 저장됨', { exact: true }),
  ).toBeVisible();
  await page.reload();
  await available();
  await expect(editor()).toHaveValue('저장 직전 마지막 편집');
  pass('재시작 초안 복원 / 두 번째 편집 직후 종료 가드');

  await control('draftReadFailure', true);
  await page.reload();
  await expect(work().getByText(/초안을 복원하지 못했습니다/)).toBeVisible();
  await expect(action('이 내용으로 등록 계속')).toBeDisabled();
  await control('draftReadFailure', false);
  await action('상태 다시 확인').click();
  await available();
  await expect(editor()).toHaveValue('저장 직전 마지막 편집');
  pass('보호 초안 읽기 실패 후 같은 화면의 상태 확인으로 재조회·복원');

  await reset();
  await available();
  const original = await editor().inputValue();
  const discard = action('수정 취소');
  await editor().fill('취소할 초안');
  await expect(work().getByText('이 기기에 초안 저장됨')).toBeVisible();
  await page.evaluate(() => {
    const bridge = window.wiki.registrationDrafts;
    const clear = bridge.clear;
    bridge.clear = async (request) => {
      const success = await new Promise((resolve) => {
        window.finishDiscard = resolve;
      });
      if (!success) throw new Error('초안 취소 실패');
      return clear(request);
    };
  });
  // 자동 저장 타이머가 실행되기 전에 마지막 입력과 취소를 연달아 보냅니다.
  await discard.evaluate((button) => {
    const input = document.querySelector('#registration-content');
    input.value = '취소 실패 시 남길 입력';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    button.click();
  });
  await page.waitForFunction(() => !!window.finishDiscard);
  await expect(editor()).not.toBeEditable();
  await expect(discard).toBeDisabled();
  await expect(action('이 내용으로 등록 계속')).toBeDisabled();
  // 자동 저장 주기(250ms)를 넘겨도 취소 뒤에 이전 입력을 다시 저장하지 않아야 합니다.
  await page.waitForTimeout(350);
  await page.evaluate(() => {
    window.finishDiscard(false);
    delete window.finishDiscard;
  });
  await expect(work().getByText('초안 취소 실패')).toBeVisible();
  await expect(editor()).toBeEditable();
  await expect(editor()).toHaveValue('취소 실패 시 남길 입력');
  assert.equal(
    await page.evaluate(() => {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    }),
    true,
  );
  await discard.click();
  await page.waitForFunction(() => !!window.finishDiscard);
  await expect(editor()).not.toBeEditable();
  await page.evaluate(() => window.finishDiscard(true));
  await expect(editor()).toHaveValue(original);
  await editor().fill('취소 후 새로 입력한 내용');
  await expect(work().getByText('이 기기에 초안 저장됨')).toBeVisible();
  await page.reload();
  await available();
  await expect(editor()).toHaveValue('취소 후 새로 입력한 내용');
  pass(
    '수정 취소 중 편집·중복 취소·등록 차단 / 실패 시 입력 보호 / 성공 후 새 초안 저장',
  );

  await reset();
  await available();
  await control('draftFailure', true);
  await editor().fill('디스크 저장 실패시 화면에 유지할 입력');
  await expect(work().getByText(/초안을 저장하지 못했습니다/)).toBeVisible();
  await action('이 내용으로 등록 계속').click();
  await expect(editor()).toBeEditable();
  await expect(action('상태 다시 확인')).toBeVisible();
  assert.equal((await snapshot()).calls.correct ?? 0, 0);
  await expect(editor()).toHaveValue('디스크 저장 실패시 화면에 유지할 입력');
  await editor().fill('서버 전송 전에 수정한 새 내용');
  await control('draftFailure', false);
  await action('이 내용으로 등록 계속').click();
  await continued();
  assert.equal(
    (await snapshot()).detail.corrections[0].content,
    '서버 전송 전에 수정한 새 내용',
  );
  pass(
    '보호 저장 실패는 서버 변경 차단 / 미전송 입력 편집 재개 후 새 내용 등록',
  );

  await reset();
  await available();
  await editor().fill('보정 응답 유실 후 앱 재시작');
  await control('lose', 'correct');
  await action('이 내용으로 등록 계속').click();
  await expect(action('저장 결과 확인')).toBeVisible();
  await page.reload();
  await available();
  await action('이 내용으로 등록 계속').click();
  await continued();
  assert.equal(new Set((await snapshot()).requests.correct).size, 1);
  pass('서버 보정 성공·응답 유실 뒤 재시작시 최초 요청 복원');

  await reset(detail, () => control('ready', false));
  await expect(action('이 내용으로 등록 계속')).toBeDisabled();
  await expect(
    work().getByRole('link', { name: 'AI 연결 설정' }),
  ).toBeVisible();
  await control('ready', true);
  await refreshed();
  await available();
  pass('환경 미준비는 기존 설정으로 안내 / 상태 확인으로 복귀');

  const slideEditor = () =>
    work().getByRole('textbox', { name: '3슬라이드 등록할 내용', exact: true });
  const imageRecovery = () => action('그림 글자 AI로 읽기');
  await reset(detail, () => control('pptxLowConfidence'));
  await expect(imageRecovery()).toBeEnabled();
  const beforeRecovery = await snapshot();
  assert.equal(beforeRecovery.calls.recoverImages ?? 0, 0);
  await captureReview('CR-01');
  await layout('image-recovery-before');
  await imageRecovery().click();
  await expect(slideEditor()).toHaveValue(
    '3슬라이드에 보관한 본문\n복구한 그림 문자입니다.',
  );
  await expect(imageRecovery()).toBeDisabled();
  await expect
    .poll(async () =>
      Object.values((await snapshot()).drafts).some(
        (entry) =>
          entry.data.draft?.contentOrigins?.['unit:slide-8']?.method === 'ocr',
      ),
    )
    .toBe(true);
  let recovered = await snapshot();
  assert.deepEqual(
    recovered.detail.conversion,
    beforeRecovery.detail.conversion,
  );
  for (const action of ['correct', 'decide', 'approve', 'continue'])
    assert.equal(recovered.calls[action] ?? 0, 0);
  await layout('image-recovery-draft');
  await audit('image-recovery-draft');
  await page.reload();
  await expect(slideEditor()).toHaveValue(
    '3슬라이드에 보관한 본문\n복구한 그림 문자입니다.',
  );
  await slideEditor().fill('AI 후보를 확인한 사용자의 수정');
  await available();
  await action('이 내용으로 등록 계속').click();
  await continued();
  recovered = await snapshot();
  assert.equal(
    recovered.detail.corrections.find((unit) => unit.unit_id === 'slide-3')
      ?.method,
    'manual',
  );
  assert.equal(
    recovered.detail.corrections.find((unit) => unit.unit_id === 'slide-8')
      ?.method,
    'ocr',
  );
  for (const unit of recovered.detail.corrections) {
    assert.ok(unit.warnings.includes('ai_image_recovery_requires_review'));
    assert.ok(
      unit.warnings.includes(
        'ai_image_recovery_provider=claude;model=fixture-model',
      ),
    );
  }
  assert.deepEqual(
    recovered.detail.conversion,
    beforeRecovery.detail.conversion,
  );
  pass(
    'AI 그림 복구: 명시 1회로 여러 슬라이드 초안·출처 보존 / 재시작·수동 수정 후 명시 등록 / 원보고 불변',
  );

  await reset(detail, () => control('pptxLowConfidence'));
  await expect(imageRecovery()).toBeEnabled();
  await slideEditor().fill('사용자가 먼저 수정한 내용');
  await expect(imageRecovery()).toBeDisabled();
  assert.equal((await snapshot()).calls.recoverImages ?? 0, 0);
  await reset(detail, () => control('pptxLowConfidence'));
  await work().getByRole('switch', { name: '내용이 없는 구간입니다' }).click();
  await expect(imageRecovery()).toBeDisabled();
  assert.equal((await snapshot()).calls.recoverImages ?? 0, 0);
  pass(
    'AI 그림 복구: 사용자 입력·빈 구간 선택이 있으면 덮어쓰지 않고 실행 차단',
  );

  await reset(detail, () => control('pptxLowConfidence'));
  await expect(imageRecovery()).toBeEnabled();
  await imageRecovery().click();
  await expect(slideEditor()).toHaveValue(
    '3슬라이드에 보관한 본문\n복구한 그림 문자입니다.',
  );
  await control('otherEdit');
  await refreshed();
  await expect(work()).toContainText('편집 중 다른 변경이 저장되었습니다.');
  await expect(action('이 내용으로 등록 계속')).toBeDisabled();
  await expect(slideEditor()).toHaveValue(
    '3슬라이드에 보관한 본문\n복구한 그림 문자입니다.',
  );
  pass(
    'AI 복구 후 서버 판본 변경은 후보를 보존하고 충돌 안내·등록 차단을 우선',
  );

  for (const outcome of [
    'cancel',
    'changed',
    'empty',
    'failed',
    'leave',
    'denied',
  ]) {
    await reset(detail, async () => {
      await control('pptxLowConfidence');
      if (outcome === 'empty') await control('ocrMode', 'empty');
      else if (outcome === 'failed') await control('fail', 'recoverImages');
      else await control('ocrMode', 'delayed');
    });
    await expect(imageRecovery()).toBeEnabled();
    await imageRecovery().click();
    if (['cancel', 'changed', 'leave', 'denied'].includes(outcome)) {
      await expect(action('그림 문자 복구 취소')).toBeVisible();
      await expect(slideEditor()).toHaveAttribute('readonly', '');
      if (outcome === 'cancel') {
        await captureReview('CR-04');
        await action('그림 문자 복구 취소').click();
      }
      if (outcome === 'changed') await control('otherEdit');
      if (outcome === 'denied') await control('deny');
      if (outcome === 'leave') {
        await page.evaluate(() => {
          location.hash = '#/library';
        });
        await expect
          .poll(async () => (await snapshot()).calls.cancelRetry ?? 0)
          .toBe(1);
      }
      await control('finishRetry');
      if (outcome === 'leave')
        await page.evaluate((path) => {
          location.hash = '#' + path;
        }, detail);
    }
    await expect(action('그림 문자 복구 취소')).toHaveCount(0);
    if (outcome === 'denied')
      await expect(work().getByRole('textbox')).toHaveCount(0);
    else await expect(slideEditor()).toHaveValue('3슬라이드에 보관한 본문');
    const unchanged = await snapshot();
    for (const action of ['correct', 'decide', 'approve', 'continue'])
      assert.equal(unchanged.calls[action] ?? 0, 0);
    assert.equal(
      Object.values(unchanged.drafts).filter((entry) => !!entry.data.draft)
        .length,
      0,
    );
    pass(
      `AI 그림 복구 ${outcome}: 늦은 응답·실패가 기존 문자나 초안을 덮지 않음`,
    );
  }

  await page.evaluate(() =>
    window.__documentTaskChecks.scenario('text-review-read-only'),
  );
  await reset(detail, () => control('pptxLowConfidence'));
  await expect(
    work().getByText('등록할 내용 수정 권한이 없습니다'),
  ).toBeVisible();
  await expect(slideEditor()).toHaveAttribute('readonly', '');
  await captureReview('CR-08');
  assert.equal((await snapshot()).calls.correct ?? 0, 0);
  await page.evaluate(() => window.__documentTaskChecks.scenario('empty'));
  await reset(detail, () => control('fail', 'read'));
  await expect(
    work().getByText('내용 확인 정보를 불러오지 못했습니다'),
  ).toBeVisible();
  await captureReview('CR-09');
  await work()
    .getByRole('button', { name: /다시/ })
    .first()
    .click();
  await available();
  pass('쓰기 권한 없음은 원문 읽기만 허용 / 최초 조회 실패 후 재조회');

  await reset(detail, () => control('otherPc'));
  await expect(
    work().getByText(/다른 PC에서 등록을 실행 중이라/),
  ).toBeVisible();
  await captureReview('CR-05');
  await expect(action('이 내용으로 등록 계속')).toBeDisabled();
  assert.equal((await snapshot()).calls.continue ?? 0, 0);
  pass('진행 중 문서 열람은 새 실행을 만들지 않음');

  await reset();
  await available();
  await editor().fill('접근 회수 전 초안');
  await control('deny');
  await action('상태 다시 확인').click();
  await expect(work().getByRole('textbox')).toHaveCount(0);
  pass('접근 거부 시 원문·초안 표시 제거');
  assert.deepEqual(errors, []);
  await writeFile(
    resolve(destination, 'result.json'),
    JSON.stringify({ checks, errors, screenshots }, null, 2),
  );
  console.log(`PASS ${checks.length} checks; ${destination}`);
} finally {
  await browser.close();
  await rm(temporary, { recursive: true, force: true });
}
