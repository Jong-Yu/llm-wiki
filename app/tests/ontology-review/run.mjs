import assert from 'node:assert/strict';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runOntologyCheck } from '../testRuntime.mjs';

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
if (process.argv.includes('--offline')) await checkMapRequests();
else
  await runOntologyCheck({
    appRoot,
    kind: 'review',
    failureMessage: 'Relation review checks failed',
  });

// 실제 지도와 정정 화면을 메모리에서 열고, bridge 응답 순서만 직접 제어합니다.
async function checkMapRequests() {
  const { build } = await import('vite');
  const { chromium } = await import('@playwright/test');
  const { test } = await import('node:test');
  const entry = resolve(appRoot, 'tests/ontology-review/map-test.jsx');
  const bundle = await build({
    configFile: false,
    envFile: false,
    root: appRoot,
    logLevel: 'error',
    resolve: {
      alias: {
        '@renderer': resolve(appRoot, 'src/renderer'),
        '@contracts': resolve(appRoot, 'src/shared/contracts'),
      },
    },
    plugins: [
      {
        name: 'ontology-test',
        resolveId(id) {
          if (id === entry) return id;
        },
        load(id) {
          if (id === entry)
            return `
          import React from 'react';
          import { createRoot } from 'react-dom/client';
          import { createMemoryRouter, RouterProvider } from 'react-router';
          import { ReadQueriesProvider } from '@renderer/shared/lib/readQueries';
          import { OntologyMapWorkspace } from '@renderer/features/explore-ontology-map/ui/OntologyMapWorkspace';
          import { OntologyExplorer } from '@renderer/features/explore-ontology-map/ui/OntologyExplorer';
          window.router = createMemoryRouter([{
            path: '/ontology', element: window.explore ? <OntologyExplorer /> : <OntologyMapWorkspace useRelationTodo={() => null} />
          }], { initialEntries: [window.explore ? '/ontology?q=Alpha' : '/ontology?path=A.md&view=detail&claim=ab&mode=edit'] });
          createRoot(document.body).render(<ReadQueriesProvider identity="test"><RouterProvider router={window.router}/></ReadQueriesProvider>);
        `;
        },
      },
    ],
    build: {
      write: false,
      rolldownOptions: {
        input: entry,
        output: { format: 'iife', codeSplitting: false },
      },
    },
  });
  const script = bundle.output.find((item) => item.isEntry).code;
  const browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: ['--host-resolver-rules=MAP * ~NOTFOUND'],
  });
  async function open(t, explore = false) {
    const page = await browser.newPage({ offline: true });
    t.after(() => page.close());
    page.setDefaultTimeout(5000);
    page.on('pageerror', (error) => console.error(error));
    await page.evaluate(installBridge, explore);
    await page.addScriptTag({ content: script });
    return page;
  }
  async function submit(page) {
    await page.locator('input[name=condition]').fill('온라인');
    await page.getByRole('button', { name: '2행 둘째 줄' }).click();
    await page.getByRole('button', { name: '정정 저장' }).click();
    await page.waitForFunction(() => window.writes.length === 1);
  }
  try {
    await test('이전 정정 저장 응답이 다음 문서의 조회를 취소하지 않는다', async (t) => {
      const page = await open(t);
      await submit(page);
      await page.evaluate(() => window.router.navigate('/ontology?path=B.md'));
      await page.waitForFunction(() => window.reads.includes('B.md'));
      await page.evaluate(() => window.finishSave());
      await page
        .getByText('원문 근거 정정을 저장했습니다')
        .waitFor({ state: 'attached' });
      await page.evaluate(() => window.release());
      await page
        .locator('button[data-distance]')
        .filter({ hasText: '다음 문서' })
        .first()
        .waitFor();
      assert.deepEqual(
        await page.evaluate(() =>
          window.reads.filter((path) => path === 'A.md'),
        ),
        ['A.md', 'A.md'],
      );
    });
    await test('저장 중에는 입력과 근거만 잠그고 일시 오류 뒤 다시 편집한다', async (t) => {
      const page = await open(t);
      await submit(page);
      const controls = page.locator(
        '[data-ontology-editor] input, [data-ontology-editor] select, [data-slot=range-reset], [data-slot=evidence-line]',
      );
      assert(
        await controls.evaluateAll(
          (items) =>
            items.length > 0 &&
            items.every((item) => item.matches(':disabled')),
        ),
      );
      assert(
        await page
          .getByRole('button', { name: '초안 보관하고 닫기' })
          .isEnabled(),
      );
      await page.evaluate(() => window.finishSave('storage_busy'));
      await page.getByText('정정을 저장하지 못했습니다').waitFor();
      assert(
        await controls.evaluateAll((items) =>
          items.every((item) => item.matches(':enabled')),
        ),
      );
      assert.equal(
        await page.locator('input[name=condition]').inputValue(),
        '온라인',
      );
    });
    await test('충돌한 초안은 명시적으로 버린 뒤 새 그래프와 원문으로 다시 시작한다', async (t) => {
      const page = await open(t);
      await submit(page);
      await page.evaluate(() => window.finishSave('conflict'));
      const restart = page.getByRole('button', {
        name: '초안 버리고 다시 시작',
      });
      await restart.waitFor();
      await page.getByRole('button', { name: '초안 보관하고 닫기' }).click();
      await page.getByRole('button', { name: '원문 근거 정정' }).click();
      await restart.waitFor();
      assert.equal(
        await page.locator('input[name=condition]').inputValue(),
        '온라인',
      );
      await restart.click();
      await page.waitForFunction(
        () =>
          document.querySelector('input[name=condition]')?.value ===
          '최신 조건',
      );
      assert.equal(await page.evaluate(() => window.bodies), 2);
      assert.equal(
        await page
          .getByRole('button', { name: '2행 둘째 줄' })
          .getAttribute('aria-pressed'),
        'true',
      );
      await page.getByRole('button', { name: '정정 저장' }).click();
      await page.waitForFunction(() => window.writes.length === 2);
      assert.equal(
        await page.evaluate(() => window.writes[1].expected_state_revision),
        'b'.repeat(64),
      );
      await page.evaluate(() => window.finishSave('outcome_unknown'));
      await page.getByText('정정을 저장하지 못했습니다').waitFor();
      assert.equal(await restart.count(), 0);
      assert(
        await page
          .getByRole('button', { name: '같은 기준으로 다시 저장' })
          .isDisabled(),
      );
    });
    await test('같은 개념의 새 판본을 읽는 중에는 이전 상세와 근거를 숨긴다', async (t) => {
      const page = await open(t, true);
      await page.getByRole('button', { name: 'Alpha 지도에 추가' }).click();
      const concept = page.locator('button[data-topic]').first();
      await concept.press('Enter');
      const evidence = (letter) =>
        page
          .locator('a[href*="sourceRevision=' + letter.repeat(64) + '"]')
          .first();
      const sources = page.getByRole('tab', { name: '근거' });
      const relations = page.getByRole('tab', { name: '관계 1' });
      await sources.click();
      await evidence('a').waitFor({ state: 'attached' });
      await relations.click();
      await page.evaluate(() => {
        window.revision = 'b'.repeat(64);
        window.dispatchEvent(new Event('focus'));
      });
      await page
        .getByRole('button', { name: '이 개념의 연결 새로 불러오기' })
        .click();
      await page.waitForFunction(() => window.neighbors === 2);
      await concept.press('Enter');
      await page.waitForFunction(() => !!window.release);
      assert.equal(await relations.count(), 0);
      assert.equal(await evidence('a').count(), 0);
      assert(
        await page.getByLabel('선택한 항목의 상세 불러오는 중').isVisible(),
      );
      await page.evaluate(() => window.release());
      await page.getByRole('tab', { name: '관계 0' }).waitFor();
      await sources.click();
      await evidence('b').waitFor({ state: 'attached' });
    });
  } finally {
    await browser.close();
  }
}

// 두 문서의 개체 ID는 같고, 두 번째 판본에서는 같은 주장의 조건과 원문 근거가 바뀝니다.
function installBridge(explore) {
  window.explore = explore;
  window.revision = 'a'.repeat(64);
  window.reads = [];
  window.writes = [];
  window.bodies = window.neighbors = 0;
  const access = {
    userId: 'reader',
    tenant: 'test',
    profileId: 'default',
    policyRevision: window.revision,
  };
  const ok = (data) => ({ ok: true, data });
  window.wiki = {
    connection: {
      getState: async () =>
        ok({
          ...access,
          status: 'connected',
          connectionId: 'test',
          selection: { tenant: 'test', profile: 'default' },
          workspaces: [
            {
              id: 'test',
              permissions: ['read', 'ontology_review'],
              profiles: [{ id: 'default' }],
            },
          ],
        }),
    },
    documents: {
      content: async ({ document }) => {
        window.bodies++;
        return ok({
          document,
          access,
          revision: window.revision,
          content: '첫째 줄\n둘째 줄',
        });
      },
    },
    knowledge: {
      read: async ({ document }) => {
        window.reads.push(document);
        const revision = window.revision;
        if (
          !window.release &&
          (document === 'B.md' || (explore && revision.startsWith('b')))
        )
          await new Promise((done) => {
            window.release = done;
          });
        const evidence = revision.startsWith('b')
          ? { start_line: 2, end_line: 2, quote: '둘째 줄' }
          : { start_line: 1, end_line: 1, quote: '첫째 줄' };
        const value = {
          subject: 'a',
          object: 'b',
          predicate: 'uses',
          evidence,
          qualifiers: {
            condition: revision.startsWith('b') ? '최신 조건' : '처음 조건',
          },
        };
        const graph = {
          schema_version: 6,
          entities: [
            {
              id: 'a',
              label: document === 'B.md' ? '다음 문서' : 'Alpha',
              type: 'service',
              evidence,
            },
            { id: 'b', label: 'Beta', type: 'service' },
          ],
          relations: explore && revision.startsWith('b') ? [] : [value],
          attributes: [],
          relation_candidates: [],
        };
        return ok({
          document,
          access,
          status: 'ready',
          stateRevision: revision,
          sourceRevision: revision,
          machineGraph: graph,
          effectiveGraph: graph,
          history: [],
          policies: [],
          pendingHistory: [],
          claims: [
            {
              claim_id: 'ab',
              collection: 'relations',
              decision: 'accept',
              reviewed_value: value,
              machine_value: value,
            },
          ],
        });
      },
    },
    workspace: {
      execute: async ({ operation, input }) => {
        const reply = (data) => ok({ operation, access, data });
        if (operation === 'review') {
          window.writes.push(input);
          const code = await new Promise((done) => {
            window.finishSave = done;
          });
          window.revision = 'b'.repeat(64);
          return code
            ? {
                ok: false,
                error: {
                  code,
                  message: code,
                  retry: code === 'storage_busy' ? 'same_basis' : 'reconcile',
                  status: code === 'conflict' ? 409 : undefined,
                },
              }
            : reply({
                document: 'A.md',
                event_id: 'e'.repeat(32),
                state_revision: window.revision,
                changed: true,
                cleanup_failures: [],
              });
        }
        const revision = window.revision;
        const ref = {
          document: 'A.md',
          kind: 'document',
          reference: 'A.md',
          source_revision: revision,
          state_revision: revision,
          graph_revision: revision,
          history_revision: revision,
          review_revision: null,
          status: 'ready',
        };
        const concept = {
          document: 'A.md',
          entity_id: 'a',
          name: 'Alpha',
          type: 'service',
          attribute_count: 0,
          ref,
        };
        const page = {
          index_revision: revision,
          next_cursor: null,
          total: 1,
          coverage: { complete: true, skipped: [], truncated: false },
          access: {
            user_id: 'reader',
            tenant: 'test',
            profile_id: 'default',
            domain: null,
            viewpoint: null,
            policy_revision: access.policyRevision,
          },
        };
        if (operation === 'ontologySearch')
          return reply({
            ...page,
            items: [
              {
                concept_count: 1,
                relation_count: 0,
                previews: [],
                ...(input.kind === 'document'
                  ? { kind: 'document', ref, title: 'A', concepts: [concept] }
                  : { kind: 'concept', concept }),
              },
            ],
          });
        if (operation === 'ontologyNeighbors') {
          window.neighbors++;
          return reply({
            ...page,
            total: 0,
            document: ref,
            entity_id: 'a',
            concepts: [concept],
            edges: [],
          });
        }
        return {
          ok: false,
          error: { code: 'unavailable', message: '조회할 수 없습니다.' },
        };
      },
    },
  };
}
