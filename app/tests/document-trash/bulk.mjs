import assert from 'node:assert/strict';
import { expect } from '@playwright/test';

/** 같은 격리 서버에서 시험 선택 항목을 준비하고 실제 UI→IPC 검증→REST 복원까지 확인합니다. */
export async function verifyBulkRestore(browser, url, fixture) {
  const { connectionId, domain, viewpoint, ...expectedScope } = fixture.scope;
  const base = { connectionId, expectedScope };
  const execute = async (operation, input) => {
    const result = await fixture.execute({ ...base, operation, input });
    assert(result.ok, result.ok ? '' : result.error.message);
    return result.data.data;
  };
  const trash = async (item) => {
    const { kind, ...input } = item;
    await execute(kind === 'wiki' ? 'trashDocument' : 'trashSource', input);
  };
  for (let i = 0; i < 49; i++) {
    const document = `bulk-${i}.md`;
    const saved = await execute('saveDocument', {
      document,
      content: `# 묶음 문서 ${i}\n`,
      expected_revision: null,
    });
    await trash({ kind: 'wiki', document, expected_revision: saved.revision });
  }
  const source = fixture.items.find((item) => item.kind === 'source');
  await trash({
    kind: 'source',
    source_id: source.sourceId,
    expected_registration_revision: source.registrationRevision,
  });

  /** 각 페이지는 독립 선택 상태를 쓰며 생성 fixture 이외의 계정에는 연결되지 않습니다. */
  async function open(executeRequest) {
    const page = await browser.newPage();
    await page.exposeFunction('executeFixture', executeRequest);
    await page.addInitScript(
      (value) => {
        window.fixture = value;
      },
      {
        scope: fixture.scope,
        alternateScope: fixture.alternateScope,
        items: fixture.items,
      },
    );
    await page.goto(url);
    await page.getByRole('button', { name: '휴지통 열기' }).click();
    return page;
  }

  // 읽지 못한 항목만 남은 경우 새로고침으로 전체 조회를 확인한 뒤에만 빈 상태를 보입니다.
  let skipped = true;
  const incomplete = await open(async ({ operation }) => ({
    ok: true,
    data: {
      connectionId,
      operation,
      access: expectedScope,
      data: {
        items: [],
        complete: !skipped,
        truncated: false,
        skipped: skipped ? [{ code: 'read_failed' }] : [],
      },
    },
  }));
  await expect(incomplete.getByRole('alert')).toContainText('모두 확인하지 못했습니다');
  await expect(incomplete.getByText('휴지통이 비어 있습니다')).toHaveCount(0);
  skipped = false;
  await incomplete.getByRole('alert').getByRole('button', { name: '새로고침' }).click();
  await expect(incomplete.getByText('휴지통이 비어 있습니다')).toBeVisible();
  await incomplete.close();

  async function selectAndRestore(page, total, skip = 0) {
    const boxes = page.getByRole('checkbox');
    await expect(boxes).toHaveCount(total);
    await boxes.evaluateAll((nodes, offset) => {
      for (const node of nodes.slice(offset)) node.click();
    }, skip);
    await expect(
      page.getByText(`${total - skip}개 고름`, { exact: true }),
    ).toBeVisible();
    await page.getByRole('button', { name: '고른 항목 복원' }).click();
  }

  let passes = [];
  let conflict = false;
  const page = await open((request) => {
    if (request.operation === 'restoreTrashMany') {
      passes.push(request.input.items);
      if (conflict && passes.length === 1) {
        const items = request.input.items.map((item, index) =>
          index === 0 ? { ...item, expected_revision: '0'.repeat(64) } : item,
        );
        return fixture.execute({ ...request, input: { items } });
      }
    }
    return fixture.execute(request);
  });
  for (const count of [50, 51, 51]) {
    await selectAndRestore(page, 51, 51 - count);
    const restored = conflict ? 50 : count;
    const title = conflict
      ? '복원 50개 · 실패 1개'
      : `${count}개를 복원했습니다`;
    await expect(page.getByText(title, { exact: true })).toBeVisible();
    await expect(page.getByRole('checkbox')).toHaveCount(51 - restored);
    assert.deepEqual(
      passes.map((items) => items.length),
      count === 50 ? [50] : [50, 1],
    );
    assert.deepEqual(
      new Set(passes.flat().map((item) => item.kind)),
      new Set(['wiki', 'source']),
    );
    console.log(
      `PASS real mixed trash selection ${count}: HTTP batches ${passes.map((v) => v.length)}, restored ${restored}, conflicts ${count - restored}`,
    );
    if (conflict) break;
    if (count === 51) {
      await assert.rejects(
        fixture.execute({
          ...base,
          operation: 'restoreTrashMany',
          input: { items: passes.flat() },
        }),
        (error) =>
          error.issues?.some(
            (issue) => issue.code === 'too_big' && issue.maximum === 50,
          ),
      );
    }
    for (const item of passes.flat()) await trash(item);
    await page.getByRole('button', { name: '새로 고침' }).click();
    conflict = count === 51;
    passes = [];
  }
  await page.close();

  // 응답 유실 및 요청 중 권한 철회가 발생하는 시점을 IPC 경계에서 고정합니다.
  const summaries = {
    complete: '101개를 복원했습니다',
    unknown: '복원 50개 · 결과 미확인 50개 · 미시도 1개',
    mismatch: '복원 50개 · 결과 미확인 50개 · 미시도 1개',
    forbidden: '복원 50개 · 실패 1개 · 미시도 50개',
    access_unavailable: '복원 99개 · 실패 1개 · 미시도 1개',
  };
  for (const mode of [...Object.keys(summaries), 'scope']) {
    const rows = Array.from({ length: 101 }, (_, index) => ({
      kind: 'wiki',
      title: `중단 검증 ${index}`,
      document: `interrupt-${index}.md`,
      revision: '1'.repeat(64),
      deleted_at: new Date().toISOString(),
      purge_at: new Date(Date.now() + 30 * 86_400_000).toISOString(),
    }));
    const sizes = [];
    let release;
    let received;
    const pending = new Promise((resolve) => {
      received = resolve;
    });
    const testPage = await open(async (request) => {
      const success = (data) => ({
        ok: true,
        data: {
          data,
          connectionId: request.connectionId,
          operation: request.operation,
          access: { ...expectedScope, domain, viewpoint },
          traceId: 'bulk-restore-test',
        },
      });
      if (request.operation !== 'restoreTrashMany')
        return success({
          items: request.operation === 'documentTrash' ? rows : [],
          complete: true,
          truncated: false,
          skipped: [],
        });
      const { items } = request.input;
      sizes.push(items.length);
      if (sizes.length === 1 && mode === 'scope') {
        received();
        await new Promise((resolve) => {
          release = resolve;
        });
      }
      if (sizes.length === 2 && mode === 'unknown')
        return {
          ok: false,
          error: { code: 'outcome_unknown', message: '응답 유실' },
        };
      const denied = sizes.length === 2 && mode === 'forbidden';
      const unavailable = sizes.length === 2 && mode === 'access_unavailable';
      const values = items.map(({ kind, document }, index) =>
        denied || (unavailable && index === items.length - 1)
          ? {
              kind,
              document,
              ok: false,
              code: unavailable || index === 0 ? mode : 'not_attempted',
            }
          : {
              kind,
              document,
              ok: true,
              cleanup_failures: index === 0 ? ['fixture'] : [],
            },
      );
      return success({
        items:
          mode === 'mismatch' && sizes.length === 2
            ? values.toReversed()
            : values,
        restored: denied ? 0 : items.length - Number(unavailable),
        failed: denied ? items.length : Number(unavailable),
      });
    });
    await selectAndRestore(testPage, 101);
    if (mode === 'scope') {
      await pending;
      const changeScope = testPage.getByRole('button', { name: '범위 변경' });
      await changeScope.click();
      await expect(testPage.getByRole('main')).toHaveAttribute(
        'data-connection',
        fixture.alternateScope.connectionId,
      );
      await changeScope.click();
      await expect(testPage.getByRole('main')).toHaveAttribute(
        'data-connection',
        fixture.scope.connectionId,
      );
      release();
      await testPage.evaluate(
        () =>
          new Promise((done) =>
            requestAnimationFrame(() => requestAnimationFrame(done)),
          ),
      );
      assert.deepEqual(sizes, [50]);
      await expect(testPage.locator('[data-sonner-toast]')).toHaveCount(0);
    } else {
      const toast = testPage.locator('[data-sonner-toast]');
      await expect(toast).toContainText(summaries[mode]);
      if (mode === 'access_unavailable')
        await expect(toast).toContainText('권한 설정을 확인할 수 없어');
      await expect(toast).toContainText('임시 파일 정리 문제가 있었습니다.');
      assert.deepEqual(sizes, mode === 'complete' ? [50, 50, 1] : [50, 50]);
    }
    console.log(
      `PASS 101-item restore (${mode}), request sizes ${sizes.join(',')}`,
    );
    await testPage.close();
  }
}
