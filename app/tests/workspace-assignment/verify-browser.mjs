import assert from 'node:assert/strict';
import { chromium, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
const out = new URL(
  '../../test-results/workspace-assignment/',
  import.meta.url,
);
await mkdir(out, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
const errors = [],
  requests = [],
  checks = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('request', (r) => {
  if (/^https?:/.test(r.url())) requests.push(r.url());
});
const refresh = () =>
  page.getByRole('button', {
    name: '지금 확인',
    exact: true,
  });
const waiting = () =>
  page.getByRole('heading', {
    name: '작업 공간 배정을 기다리고 있습니다',
    exact: true,
  });
const shot = async (name) =>
  page.screenshot({
    path: fileURLToPath(new URL(`${name}.png`, out)),
    fullPage: true,
  });
const temporary = await mkdtemp(join(tmpdir(), 'wiki-assignment-'));
try {
  // 실행마다 현재 렌더러를 새로 빌드해 다른 실행의 화면을 읽지 않습니다.
  const html = join(temporary, 'index.html');
  execFileSync(process.execPath, [
    fileURLToPath(new URL('./build.mjs', import.meta.url)),
    html,
  ]);
  const fixture = pathToFileURL(html).href;
  await page.goto(fixture);
  await expect(
    page.getByRole('textbox', { name: '계정 이름', exact: true }),
  ).toBeVisible();
  await page.evaluate(() => window.assignmentTest.waiting());
  await expect(waiting()).toBeVisible();
  assert.equal(
    (await page.evaluate(() => window.assignmentTest.counts())).mounts,
    0,
  );
  await shot('waiting-1280');
  await refresh().focus();
  await page.keyboard.press('Enter');
  await expect(refresh()).toBeEnabled();
  assert.equal(
    (await page.evaluate(() => window.assignmentTest.counts())).refreshes,
    1,
  );
  await expect(
    page.getByRole('button', { name: '로그아웃', exact: true }),
  ).toBeVisible();
  await expect(page.getByText('1분마다 자동으로 확인 중')).toBeVisible();
  await page.setViewportSize({ width: 320, height: 736 });
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth > innerWidth,
    ),
    false,
  );
  await shot('waiting-320');
  await page.getByRole('link', { name: '사용자 가이드' }).click();
  await expect(
    page.getByText('공개 사용자 가이드', { exact: true }),
  ).toBeVisible();
  assert.equal(
    (await page.evaluate(() => window.assignmentTest.counts())).mounts,
    0,
  );
  checks.push(
    '배정 대기 안내·320px·지금 확인 Enter, 대기와 공개 가이드에서 업무 child 0회 mount',
  );

  await page.goto(fixture);
  await page.evaluate(() => window.assignmentTest.waiting(true));
  await page.getByRole('link', { name: '관리자 영역 열기' }).click();
  await page.getByRole('button', { name: '새로고침' }).focus();
  await expect(page.getByRole('tooltip')).toHaveText('새로고침');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '새 공간', exact: true }).click();
  await expect(page.getByRole('dialog', { name: '새 공간' })).toBeVisible();
  await page.getByRole('button', { name: '취소', exact: true }).click();
  await page.getByRole('link', { name: '배정 대기 화면으로' }).click();
  await expect(waiting()).toBeVisible();
  assert.equal(
    (await page.evaluate(() => window.assignmentTest.counts())).mounts,
    0,
  );
  checks.push('미배정 관리자 새로고침 도움말·새 공간 열기·배정 대기 복귀');

  // 다른 관리자가 위키 편집을 회수했을 때 충돌 전 초안만으로 권한을 되살리지 않습니다.
  await page.evaluate(() => {
    window.changes = [];
    window.wiki.admin.call = async ({ operation, input }) => {
      if (operation === 'setMembership') {
        window.changes.push(input);
        return window.changes.length === 1
          ? {
              ok: false,
              error: { code: 'conflict', status: 409, message: '권한 변경' },
            }
          : {
              ok: true,
              data: { revision: 'c'.repeat(64), history_recorded: true },
            };
      }
      if (operation === 'history') return { ok: true, data: { events: [] } };
      const changed = window.changes.length > 0;
      return {
        ok: true,
        data: {
          revision: (changed ? 'b' : 'a').repeat(64),
          tenants: [
            {
              id: 'team',
              display_name: '연구팀',
              profiles: ['default'],
              member_count: 1,
            },
          ],
          users: [
            {
              id: 'writer',
              display_name: '작성자',
              admin: false,
              request: null,
              memberships: {
                team: {
                  profiles: ['default'],
                  default_profile: 'default',
                  permissions: changed ? ['read'] : ['read', 'write'],
                },
              },
            },
          ],
          permissions: ['read', 'write', 'source_write'],
          default_permissions: ['read'],
        },
      };
    };
  });
  await page.getByRole('link', { name: '관리자 영역 열기' }).click();
  await page.getByRole('button', { name: '연구팀 열기' }).click();
  await page.getByRole('button', { name: '작성자 권한 바꾸기' }).click();
  const dialog = page.getByRole('dialog');
  const save = dialog.getByRole('button', { name: '권한 저장' });
  const source = dialog.getByRole('checkbox', { name: '원본 등록' });
  await source.click();
  await save.click();
  await dialog.getByRole('button', { name: '새로 불러오기' }).click();
  await expect(save).toBeDisabled();
  await expect(source).toBeChecked();
  await expect(dialog.getByText('최신 권한은 자료 읽기입니다.')).toBeVisible();
  await dialog.getByRole('button', { name: '최신 권한에서 다시 선택' }).click();
  await expect(
    dialog.getByRole('checkbox', { name: '위키 편집' }),
  ).not.toBeChecked();
  await source.click();
  await save.click();
  await expect(dialog).toHaveCount(0);
  assert.deepEqual(
    await page.evaluate(() =>
      window.changes.map(({ expectedRevision, permissions }) => [
        expectedRevision,
        permissions,
      ]),
    ),
    [
      ['a'.repeat(64), ['read', 'source_write', 'write']],
      ['b'.repeat(64), ['read', 'source_write']],
    ],
  );
  checks.push('권한 충돌 후 초안 보존과 최신 권한에서 다시 선택');

  // 정책 변경은 성공했지만 감사 기록이 누락된 경우에도 창을 닫고 경고를 유지합니다.
  await page.evaluate(() => {
    const call = window.wiki.admin.call;
    window.wiki.admin.call = async (request) => {
      const result = await call(request);
      if (request.operation === 'setMembership')
        result.data.history_recorded = false;
      return result;
    };
  });
  const warning = page.getByText('저장했지만 변경 기록은 남기지 못했습니다');
  await expect(warning).toHaveCount(0);
  await page.getByRole('button', { name: '작성자 권한 바꾸기' }).click();
  await source.click();
  await save.click();
  await expect(dialog).toHaveCount(0);
  await expect(warning).toBeVisible();
  await page.getByRole('button', { name: '새로고침', exact: true }).click();
  await expect(warning).toBeVisible();
  assert.equal(await page.evaluate(() => window.changes.length), 3);
  checks.push('권한 적용 뒤 기록 누락 경고 유지와 중복 저장 방지');

  // 이름 충돌 뒤 다시 읽어도 내 입력은 최신 이름과 별도로 보존합니다.
  await page.evaluate(() => {
    const call = window.wiki.admin.call;
    window.renames = [];
    window.wiki.admin.call = async (request) => {
      if (request.operation === 'renameWorkspace') {
        window.renames.push(request.input);
        return window.renames.length === 1
          ? {
              ok: false,
              error: { code: 'conflict', status: 409, message: '이름 변경' },
            }
          : {
              ok: true,
              data: { revision: 'd'.repeat(64), history_recorded: true },
            };
      }
      const result = await call(request);
      if (request.operation === 'overview' && window.renames.length) {
        result.data.revision = 'c'.repeat(64);
        result.data.tenants[0].display_name = '동료가 정한 이름';
      }
      return result;
    };
  });
  await page.getByRole('button', { name: '이름 바꾸기' }).click();
  const rename = dialog.getByRole('textbox', { name: '새 이름' });
  const renameSave = dialog.getByRole('button', { name: '저장', exact: true });
  await rename.fill('내가 제안한 이름');
  await renameSave.click();
  await dialog.getByRole('button', { name: '새로 불러오기' }).click();
  await expect(dialog).toContainText('동료가 정한 이름');
  await expect(rename).toHaveValue('내가 제안한 이름');
  await expect(renameSave).toBeDisabled();
  await rename.press('Enter');
  await dialog
    .getByRole('button', { name: '최신 이름을 확인했습니다' })
    .click();
  assert.equal(await page.evaluate(() => window.renames.length), 1);
  await renameSave.click();
  await expect(dialog).toHaveCount(0);
  assert.deepEqual(await page.evaluate(() => window.renames), [
    {
      expectedRevision: 'b'.repeat(64),
      workspaceId: 'team',
      displayName: '내가 제안한 이름',
    },
    {
      expectedRevision: 'c'.repeat(64),
      workspaceId: 'team',
      displayName: '내가 제안한 이름',
    },
  ]);
  checks.push('이름 충돌 뒤 초안 보존과 최신 이름 확인 후 저장');

  // 다음 변경의 기록이 남아도 이전 누락 경고는 직접 확인해야 사라집니다.
  await expect(warning).toBeVisible();
  await page.getByRole('button', { name: '기록 누락 확인' }).click();
  await expect(warning).toHaveCount(0);
  assert.equal(await page.evaluate(() => window.changes.length), 3);
  assert.equal(await page.evaluate(() => window.renames.length), 2);
  checks.push('이후 저장과 무관하게 기록 누락 경고 유지·확인');

  // 먼저 연 창의 완료가 새 창을 닫거나 입력 중인 값을 바꾸지 않습니다.
  await page.getByRole('button', { name: '관리자 목록' }).click();
  await page.evaluate(() => {
    const call = window.wiki.admin.call;
    window.creations = [];
    window.wiki.admin.call = async (request) => {
      if (request.operation !== 'createWorkspace') return call(request);
      window.creations.push(request.input);
      await new Promise((resolve) => {
        window.finishCreation = resolve;
      });
      return {
        ok: true,
        data: { revision: 'e'.repeat(64), history_recorded: true },
      };
    };
  });
  const create = page.getByRole('button', { name: '새 공간', exact: true });
  const name = dialog.locator('#admin-workspace-name');
  const id = dialog.locator('#admin-workspace-id');
  await create.click();
  await name.fill('첫 공간');
  await id.fill('alpha');
  await dialog.getByRole('button', { name: '공간 만들기' }).click();
  await expect(name).toBeDisabled();
  await expect(id).toBeDisabled();
  await dialog.getByRole('button', { name: '취소' }).click();
  await create.click();
  await name.fill('다음 공간');
  await id.fill('beta');
  await page.evaluate(() => window.finishCreation());
  await expect(page.locator('[data-admin-area]')).toContainText(
    '새 공간을 만들었습니다. 첫 공간(alpha)',
  );
  await expect(name).toHaveValue('다음 공간');
  await expect(id).toHaveValue('beta');
  await dialog.getByRole('button', { name: '취소' }).click();
  await expect(
    page.getByText('새 공간을 만들었습니다. 첫 공간(alpha)'),
  ).toBeVisible();
  assert.equal(await page.evaluate(() => window.creations.length), 1);
  checks.push('생성 중 입력 잠금과 취소 후 새 창 보존·완료 안내');

  // 1분마다 스스로 다시 확인합니다(시간을 앞당겨 확인).
  await page.clock.install();
  await page.goto(fixture);
  await page.evaluate(() => window.assignmentTest.waiting());
  await expect(waiting()).toBeVisible();
  const before = (await page.evaluate(() => window.assignmentTest.counts()))
    .refreshes;
  await page.clock.runFor(61_000);
  await expect
    .poll(
      async () =>
        (await page.evaluate(() => window.assignmentTest.counts())).refreshes,
    )
    .toBe(before + 1);
  checks.push('배정 대기 중 1분마다 자동 재확인');

  await page.goto(fixture);
  await page.evaluate(() => window.assignmentTest.waiting());
  await expect(waiting()).toBeVisible();
  await page.evaluate(() => window.assignmentTest.mode('error'));
  await refresh().click();
  await expect(
    page.getByText('서버에 연결하지 못했습니다', { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText('배정 여부를 확인하지 못했습니다', { exact: true }),
  ).toBeVisible();
  await expect(waiting()).toBeVisible();
  assert.equal(
    (await page.evaluate(() => window.assignmentTest.counts())).mounts,
    0,
  );
  await shot('waiting-error-320');
  await page.evaluate(() => window.assignmentTest.mode('assigned'));
  await refresh().click();
  await expect(page.getByText('업무 화면', { exact: true })).toBeVisible();
  assert.equal(
    (await page.evaluate(() => window.assignmentTest.counts())).mounts,
    1,
  );
  checks.push(
    '재확인 네트워크 오류 시 대기 유지·업무 0회, 정상 배정 응답 후에만 업무 mount',
  );

  await page.goto(fixture);
  await page.evaluate(() => window.assignmentTest.waiting());
  await expect(waiting()).toBeVisible();
  await page.evaluate(() => window.assignmentTest.mode('delayed'));
  await refresh().click();
  await expect(page.getByText('배정 확인 중…', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '로그아웃', exact: true }).click();
  await expect(
    page.getByRole('textbox', { name: '계정 이름', exact: true }),
  ).toBeVisible();
  await page.evaluate(() => window.assignmentTest.release());
  await page.waitForTimeout(50);
  await expect(waiting()).toHaveCount(0);
  assert.equal(
    (await page.evaluate(() => window.assignmentTest.counts())).mounts,
    0,
  );
  await page.goto(`${fixture}?initial-race`);
  assert.equal(new URL(page.url()).search, '?initial-race');
  await page.evaluate(() => window.assignmentTest.waiting());
  await expect(waiting()).toBeVisible();
  await page.getByRole('button', { name: '로그아웃', exact: true }).click();
  await expect(
    page.getByRole('textbox', { name: '계정 이름', exact: true }),
  ).toBeVisible();
  await page.evaluate(() => window.assignmentTest.releaseInitial());
  await page.waitForTimeout(50);
  await expect(waiting()).toHaveCount(0);
  checks.push(
    '재확인 중 즉시 로그아웃, 늦은 refresh/getState 성공 응답의 연결 부활 방지',
  );
  assert.deepEqual(errors, []);
  assert.deepEqual(requests, []);
  await writeFile(
    new URL('browser.json', out),
    JSON.stringify({ passed: true, checks, errors, requests }, null, 2) + '\n',
  );
  console.log(JSON.stringify({ passed: true, checks }, null, 2));
} finally {
  await Promise.all([
    browser.close(),
    rm(temporary, { recursive: true, force: true }),
  ]);
}
