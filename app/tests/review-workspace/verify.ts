import assert from 'node:assert/strict';
import { auditAccessibility } from '../accessibility/audit';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { app, BrowserWindow, session } from 'electron';
import type { Event, WebContentsConsoleMessageEventParams } from 'electron';
import {
  buildOntologyLayout,
  buildOverviewLayout,
} from '@renderer/features/explore-ontology-map/model/buildOntologyLayout';
import type {
  LayoutEdge,
  MapRectangle,
} from '@renderer/features/explore-ontology-map/model/buildOntologyLayout';
import type {
  MapConcept,
  MapEdge,
} from '@renderer/features/explore-ontology-map/model/ontologyMap.types';

/** 문서 전체와 중심 보기에서 같은 열·역방향·자기 연결과 병렬 판단 단추를 검사합니다. */
function checkDocumentEdges(): void {
  const concepts = ['a', 'b', 'c', 'd'].map((key: string): MapConcept => ({
    key,
    document: '지도.md',
    entity: { id: key, label: key, type: 'component' },
  }));
  const edge = (key: string, subject: string, object: string): MapEdge => ({
    key,
    subject,
    object,
    document: '지도.md',
    collection: 'relations',
    origin: 'machine',
    label: '사용',
  });
  const assertions = [
    edge('ab', 'a', 'b'),
    edge('ac', 'a', 'c'),
    edge('bc', 'b', 'c'),
    edge('ba', 'b', 'a'),
    edge('aa', 'a', 'a'),
    edge('cd', 'c', 'd'),
  ];
  const graph = { concepts, assertions };
  const focused = buildOntologyLayout(graph, concepts[0], 1, new Set());
  assert.deepEqual(
    focused.edges.map((edge: LayoutEdge): string => edge.key),
    ['ab', 'ac', 'bc', 'ba', 'aa'],
  );
  assert.equal(focused.relationCounts[0].count, 5);
  assert.equal(buildOverviewLayout(graph, new Set()).edges.length, 6);
  assert.equal(
    buildOntologyLayout(graph, concepts[0], 2, new Set()).edges.length,
    6,
  );
  assert.equal(
    buildOntologyLayout(graph, concepts[0], 1, new Set(['다른 관계'])).edges
      .length,
    0,
  );

  for (const target of ['b', 'a']) {
    const parallel = {
      concepts,
      assertions: Array.from({ length: 10 }, (_: unknown, i: number): MapEdge =>
        edge(String(i), 'a', target),
      ),
    };
    for (const layout of [
      buildOverviewLayout(parallel, new Set()),
      buildOntologyLayout(parallel, concepts[0], 1, new Set()),
    ]) {
      assert.equal(
        new Set(layout.edges.map((edge: LayoutEdge): string => edge.path)).size,
        10,
      );
      const pills = layout.edges.map(
        (edge: LayoutEdge): MapRectangle => edge.pill,
      );
      for (const [index, pill] of pills.entries()) {
        assert(pill.x >= 0 && pill.x + pill.width <= layout.width);
        assert(pill.y >= 0 && pill.y + pill.height <= layout.height);
        for (const other of pills.slice(0, index))
          assert(
            Math.abs(pill.y - other.y) >= pill.height ||
              Math.abs(pill.x - other.x) >= pill.width,
          );
      }
    }
  }
}

const root = process.env.WIKI_REVIEW_ROOT;
if (!root?.startsWith('/private/tmp/wiki-review-workspace-'))
  throw new Error('Isolated fixture required');
app.setPath('userData', join(root, 'user'));
let window: BrowserWindow | null = null;

/** 렌더러의 실제 DOM과 격리 응답 제어 상태만 읽습니다. */
async function js(source: string): Promise<unknown> {
  if (!window) throw new Error('Window missing');
  try {
    return await window.webContents.executeJavaScript(source);
  } catch (error: unknown) {
    throw new Error(`Renderer operation failed: ${source}`, { cause: error });
  }
}

/** React의 실제 렌더 완료를 한정된 시간 안에서 기다립니다. */
async function until(source: string): Promise<void> {
  for (let i = 0; i < 160; i += 1) {
    if (await js(source)) return;
    await new Promise<void>((done: () => void): void => {
      setTimeout(done, 25);
    });
  }
  throw new Error(
    `Timed out: ${source}\n${String(await js('document.body.innerText'))}`,
  );
}

/** 모의 자료임이 드러나는 실제 컴포넌트 화면을 전후 비교용으로 남깁니다. */
async function capture(name: string): Promise<void> {
  const directory = process.env.WIKI_REVIEW_CAPTURE_DIR;
  if (!directory || !window) throw new Error('Capture directory missing');
  window.webContents.invalidate();
  await js(
    'new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))',
  );
  await new Promise<void>((done: () => void): void => {
    setTimeout(done, 200);
  });
  await mkdir(directory, { recursive: true });
  await writeFile(
    join(directory, `${name}.png`),
    (await window.webContents.capturePage()).toPNG(),
  );
}

/** 보이는 현재 화면의 버튼만 눌러 보관 화면의 행동과 혼동하지 않습니다. */
async function click(label: string): Promise<void> {
  // 좁은 폭에서는 Header 버튼이 "화면 메뉴" 안에 접혀 있으므로 필요하면 먼저 엽니다.
  await js(
    `(() => { const t=document.querySelector('button[aria-label="화면 메뉴"]'); const found=[...document.querySelectorAll('button')].some(b=>(b.textContent.trim()||b.getAttribute('aria-label'))===${JSON.stringify(label)} && b.getBoundingClientRect().width>0); if(t && t.getBoundingClientRect().width>0 && t.getAttribute('aria-expanded')==='false' && !found) t.click(); })()`,
  );
  await until(
    `[...document.querySelectorAll('button')].some(b=>(b.textContent.trim()||b.getAttribute('aria-label'))===${JSON.stringify(label)} && b.getBoundingClientRect().width>0 && !b.disabled)`,
  );
  await js(
    `(() => { const b=[...document.querySelectorAll('button')].find(b=>(b.textContent.trim()||b.getAttribute('aria-label'))===${JSON.stringify(label)} && b.getBoundingClientRect().width>0); b.click(); })()`,
  );
}

/** 좁은 화면에서는 목록으로 복귀한 뒤 행을 선택하고 실제 상세 표시를 기다립니다. */
async function selectReview(kind: string, index: number = 0): Promise<void> {
  const active =
    "document.querySelector('[data-workspace-route][data-active=true]')";
  await js(
    `(() => { const back=[...${active}.querySelectorAll('button')].find(b=>b.textContent.trim()==='목록으로' && b.getBoundingClientRect().width>0); back?.click(); })()`,
  );
  const row = `${active}.querySelectorAll('[data-review-kind=${JSON.stringify(kind)}] [data-review-select]')[${index}]`;
  await until(`${row}?.getBoundingClientRect().width>0`);
  await js(`(() => { const row=${row}; row.focus(); row.click(); })()`);
  await until(
    `${row}?.getAttribute('aria-pressed')==='true' && !!${active}.querySelector('[data-review-detail]')`,
  );
}

/** 종류 거르기는 시안의 ToggleGroup이므로 해당 종류의 항목을 누릅니다. */
async function chooseKind(kind: string): Promise<void> {
  await js(
    `document.querySelector('[data-workspace-route][data-active=true] [aria-label="종류로 거르기"] [data-todo-kind=${JSON.stringify(kind)}]').click()`,
  );
}

/** 각 응답 상태는 기존 조회 버튼을 통해 요청하며 원래 응답을 임의 덮어쓰지 않습니다. */
async function reload(mode: string): Promise<void> {
  await js(`window.__reviewChecks.mode=${JSON.stringify(mode)}`);
  // 목록을 아직 읽지 못한 오류 화면에서는 오류 카드의 "다시 불러오기"가 조회 버튼입니다.
  const retry = await js(
    `[...document.querySelectorAll('button')].some(b=>b.textContent.trim()==='다시 불러오기' && b.getBoundingClientRect().width>0)`,
  );
  await click(retry ? '다시 불러오기' : '새로고침');
  await until(
    '![...document.querySelectorAll(\'[data-workspace-route][data-active=true] button[aria-label="새로고침"]\')].some(b=>b.disabled)',
  );
}

/** 신규 화면의 네 종류·범위·페이지·권한·수명을 실제 공개 UI로 검증합니다. */
async function review(): Promise<void> {
  if (!window) throw new Error('Window missing');
  const active =
    "document.querySelector('[data-workspace-route][data-active=true]')";
  const count = `${active}?.querySelectorAll('[data-review-kind]').length`;
  const body = `${active}?.innerText`;
  const workspace = `${active}.querySelector('[data-layout][data-detail-open]')`;
  // 새로 읽은 목록은 넓은 화면이면 첫 관계 판단(없으면 첫 항목)을 골라 두고(시안 TD-01), 좁은 화면이면 상세를 닫아 둡니다.
  const freshSelection = `(() => { const area=${active}; const detail=!!area.querySelector('[data-review-detail]'); const layout=area.querySelector('[data-layout]')?.dataset.layout; if (layout!=='wide') return !detail; const rows=[...area.querySelectorAll('[data-review-kind]')]; const first=rows.find(row=>!['document_graph','content_check'].includes(row.getAttribute('data-review-kind'))) ?? rows[0]; return detail && first?.querySelector('[data-review-select]')?.getAttribute('aria-pressed')==='true'; })()`;
  await until(
    `${count}===3 && !${body}.includes('검토 항목을 불러오고 있습니다')`,
  );
  assert.equal(
    await js(
      'document.querySelector(\'nav[aria-label="기본 메뉴"] a[href="#/review"]\')?.getAttribute(\'aria-current\')',
    ),
    'page',
  );
  assert.equal(
    await js(
      '!!document.querySelector(\'nav[aria-label="기본 메뉴"] a[href*="connections"]\')',
    ),
    false,
  );
  assert.equal(
    await js(`${body}.includes('일부 자료를 확인하지 못했습니다')`),
    false,
  );
  // 다음 페이지가 있는 정상 목록은 경고 없이 "더 불러오기"만 둡니다(시안 TD-01).
  assert.equal(
    await js(`!!document.querySelector('[data-review-coverage]')`),
    false,
  );
  assert.equal(await js(`${body}.includes('제어기 → 사용 → 센서')`), true);
  assert.equal(await js(`${body}.includes('${'a'.repeat(64)}')`), false);
  assert.equal(await js(`${body}.includes('${'c'.repeat(32)}')`), false);
  assert.equal(
    await js(
      `${active}.querySelector('[data-review-kind="document_claim"] [data-review-select]')?.textContent.includes('조건 정의')`,
    ),
    true,
  );
  assert.equal(
    await js(
      `${active}.querySelectorAll('[data-review-kind] a, [data-review-kind] details').length`,
    ),
    0,
  );
  // 넓은 화면은 처음 열 때 첫 관계 판단을 골라 오른쪽 칸을 채웁니다(시안 TD-01). 좁은 화면은 목록만 보입니다.
  const wideAtStart = (await js(`${workspace}?.dataset.layout`)) === 'wide';
  assert.equal(
    await js(`${workspace}?.dataset.detailOpen`),
    wideAtStart ? 'true' : 'false',
  );
  if (wideAtStart)
    assert.equal(
      await js(
        `${active}.querySelector('[data-review-kind="document_claim"] [data-review-select]')?.getAttribute('aria-pressed')`,
      ),
      'true',
    );
  assert.equal(
    await js(`${active}.querySelectorAll('[data-review-select]').length`),
    3,
  );
  await auditAccessibility(window, 'flow-review-list-light', {
    textSpacing: true,
    zoom: true,
  });
  // 원문 주장은 온톨로지의 원문·판단 화면이 상세를 대신하므로 연결 여부만 확인합니다.
  await selectReview('document_claim');
  assert.equal(await js(`${workspace}?.dataset.detailOpen`), 'true');
  assert.equal(
    await js(`${active}.querySelectorAll('[data-review-detail] pre').length`),
    0,
  );
  assert.equal(
    await js(
      `${active}.querySelector('[aria-label="선택한 검토 항목"]')?.hidden`,
    ),
    false,
  );
  if ((await js(`${workspace}?.dataset.layout`)) === 'wide')
    assert.equal(await js(`getComputedStyle(${workspace}).display`), 'grid');
  await auditAccessibility(window, 'flow-review-detail-light', {
    textSpacing: true,
    zoom: true,
  });
  await capture('review-wide-first-page');
  await click('더 불러오기');
  await until(`${count}===5`);
  await selectReview('pending_document_event');
  assert.equal(
    await js(`${active}.querySelector('[data-review-detail] h2')?.textContent`),
    '이전 기준의 검토 기록',
  );
  assert.equal(
    await js(
      `${active}.querySelector('[data-review-detail] a[href^="#/document?"]')?.textContent.trim()`,
    ),
    '과거 판단',
  );
  assert.equal(await js(`${body}.includes('${'c'.repeat(32)}')`), false);
  assert.equal(
    await js(
      `${active}.querySelector('[data-review-detail]').textContent.includes('${'c'.repeat(32)}')`,
    ),
    false,
  );
  assert.equal(
    await js(
      `${active}.querySelectorAll('[data-review-detail] pre, [data-review-detail] details').length`,
    ),
    0,
  );
  assert.equal(
    await js(
      `${active}.querySelector('[data-review-action]')?.getAttribute('href')`,
    ),
    `#/ontology?path=${encodeURIComponent('과거 판단.md')}&view=reviews`,
  );
  if ((await js(`${workspace}?.dataset.layout`)) === 'wide') {
    await js(`${active}.querySelector('[data-review-detail] button').focus()`);
    await js(
      `${active}.querySelector('button[aria-label="상세 닫기"]').click()`,
    );
    await until(
      `${workspace}?.dataset.detailOpen==='false' && document.activeElement===${active}.querySelector('[data-review-kind="pending_document_event"] [data-review-select]')`,
    );
    assert.equal(
      await js(
        `${active}.querySelector('[aria-label="선택한 검토 항목"]')?.hidden`,
      ),
      false,
    );
  }
  await selectReview('document_graph');
  assert.equal(
    await js(
      `${active}.querySelector('[data-review-action]')?.getAttribute('href')`,
    ),
    `#/document?path=${encodeURIComponent('변경 문서.md')}&extract=1`,
  );
  await selectReview('correspondence_judgment');
  assert.equal(
    await js(
      `${active}.querySelector('[data-review-detail]')?.querySelectorAll('a').length`,
    ),
    0,
  );
  assert.equal(
    await js(`${body}.includes('이 항목은 검토 대상 건수에 포함됩니다')`),
    true,
  );
  console.log(
    'PASS actual route/menu and non-claim kinds keep exact targets; hidden correspondences retain counts without navigation',
  );
  await reload('opaque_ids');
  assert.equal(
    await js(
      `${active}.querySelector('[data-review-kind="document_claim"] [data-review-title]')?.textContent`,
    ),
    '원문 주장 · 사용',
  );
  assert.equal(
    await js(
      `${body}.includes('entity_1') || ${body}.includes('${'f'.repeat(32)}')`,
    ),
    false,
  );
  assert.equal(
    await js(
      `getComputedStyle(${active}.querySelector('[data-review-kind="document_claim"] [data-review-title]')).textOverflow`,
    ),
    'ellipsis',
  );
  await reload('ok');
  assert.equal(await js(freshSelection), true);
  await selectReview('document_claim');
  await chooseKind('extract');
  await until(
    `${count}===1 && ${active}.querySelector('[data-review-kind]')?.getAttribute('data-review-kind')==='document_graph'`,
  );
  assert.equal(await js(freshSelection), true);
  assert.equal(
    await js('window.__reviewChecks.queueCalls.at(-1).kind'),
    'extract',
  );
  assert.equal(
    await js('window.__reviewChecks.queueCalls.at(-1).cursor'),
    null,
  );
  await chooseKind('all');
  await until(`${count}===3`);
  await js('window.__reviewChecks.holdNext=true');
  await click('더 불러오기');
  await until('window.__reviewChecks.waiting');
  await chooseKind('extract');
  await until(`${count}===1`);
  await js('window.__reviewChecks.release()');
  await until('!window.__reviewChecks.waiting');
  assert.equal(await js(count), 1);
  assert.equal(
    await js(
      `${active}.querySelector('[data-review-kind]')?.getAttribute('data-review-kind')`,
    ),
    'document_graph',
  );
  console.log(
    'PASS kind filter resets cursor and old next-page response cannot contaminate a new filter',
  );

  await chooseKind('all');

  await until(`${count}===3`);
  await js("window.__reviewChecks.mode='network'");
  await click('더 불러오기');
  await until(`${body}.includes('network 모의 응답')`);
  assert.equal(await js(count), 3);
  await reload('ok');
  await selectReview('document_claim');
  await js("window.__reviewChecks.mode='catalog_changed'");
  await click('더 불러오기');
  await until(`${body}.includes('목록을 새로 확인해 주세요')`);
  assert.equal(
    await js(`${active}.querySelectorAll('[data-review-kind]').length`),
    3,
  );
  assert.equal(
    await js(`!!${active}.querySelector('[data-review-detail]')`),
    false,
  );
  await until(
    `document.activeElement===${active}.querySelector('section[aria-label="검토 목록"]')`,
  );
  assert.equal(
    await js(
      "[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='더 불러오기' && b.getBoundingClientRect().width>0)?.disabled",
    ),
    true,
  );
  await reload('ok');
  assert.equal(
    await js('window.__reviewChecks.queueCalls.at(-1).cursor'),
    null,
  );
  console.log(
    'PASS ordinary page failure preserves rows; changed catalog blocks pagination and explicit refresh starts over',
  );

  await reload('partial');
  await until(
    `${count}===5 && ${body}.includes('일부 자료를 확인하지 못했습니다')`,
  );
  assert.equal(
    await js(`${body}.includes('더 불러올 페이지는 없습니다')`),
    true,
  );
  await js(`${active}.querySelector('[data-review-skipped] summary').click()`);
  assert.equal(await js(`${body}.includes('누락 문서')`), true);
  assert.equal(await js(`${body}.includes('누락 문서.md')`), false);
  assert.equal(
    await js(
      `${active}.querySelectorAll('[data-review-skipped] details, [data-review-skipped] code').length`,
    ),
    0,
  );
  await capture('review-partial-wide');
  if (!window) throw new Error('Window missing');
  window.setContentSize(480, 900);
  await js(
    'new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))',
  );
  assert.equal(
    await js('document.documentElement.scrollWidth <= window.innerWidth'),
    true,
  );
  assert.equal(
    await js(`${active}.scrollWidth <= ${active}.clientWidth + 1`),
    true,
  );
  await capture('review-partial-narrow');
  await js(
    "(() => { localStorage.setItem('llm-wiki.theme-preference','dark'); window.dispatchEvent(new StorageEvent('storage',{key:'llm-wiki.theme-preference'})); })()",
  );
  await until(
    "document.querySelector('[data-wiki-theme]')?.dataset.wikiTheme==='dark'",
  );
  await capture('review-partial-narrow-dark');
  await js(
    `${active}.querySelector('[data-review-kind]')?.scrollIntoView({block:'start'})`,
  );
  await capture('review-items-narrow-dark');
  assert.equal(
    await js(
      `[...${active}.querySelectorAll('[data-review-select]')].every(row=>{const height=row.getBoundingClientRect().height;return height>=44&&height<=96;})`,
    ),
    true,
  );
  await selectReview('pending_document_event');
  await until(
    `document.activeElement===${active}.querySelector('[data-review-detail] h2')`,
  );
  assert.equal(
    await js(
      `${active}.querySelector('[data-review-select]')?.getBoundingClientRect().width`,
    ),
    0,
  );
  assert.equal(await js(count), 5);
  assert.equal(
    await js('document.documentElement.scrollWidth <= window.innerWidth'),
    true,
  );
  await auditAccessibility(window, 'flow-review-detail-narrow-dark', {
    textSpacing: true,
  });
  await capture('review-detail-narrow-dark');
  if (process.env.WIKI_A11Y === '1') {
    window.setContentSize(320, 900);
    await auditAccessibility(window, 'flow-review-detail-320-dark', {
      textSpacing: true,
    });
    window.setContentSize(1280, 720);
    await auditAccessibility(window, 'flow-review-partial-zoom-dark', {
      zoom: true,
    });
    const reviewAction = `${active}.querySelector('[data-review-action]')`;
    await until(`${workspace}.dataset.layout==='wide'`);
    window.webContents.focus();
    // 상세의 문서 링크가 있는 항목은 그 다음, 미리보기만 있는 항목은 제목 다음이 검토 행동입니다.
    await js(
      `(${active}.querySelector('[data-review-detail] a[href]:not([data-review-action])') ?? ${active}.querySelector('[data-review-detail] h2')).focus()`,
    );
    window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Tab' });
    window.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Tab' });
    await until(`document.activeElement===${reviewAction}`);
    window.webContents.setZoomFactor(2);
    await until(`innerWidth===640 && ${workspace}.dataset.layout==='narrow'`);
    assert.equal(
      await js(
        `(() => { const area=${active}.getBoundingClientRect(); const link=${reviewAction}; const action=link.getBoundingClientRect(); return document.activeElement===link && action.height>0 && action.top>=area.top+2 && action.bottom<=area.bottom-2 && action.left>=area.left+2 && action.right<=area.right-2; })()`,
      ),
      true,
      '확대 후에도 Tab으로 선택한 검토 행동이 같은 초점으로 작업 영역 안에 보여야 함',
    );
    await capture('review-partial-zoom-action-focused');
    window.webContents.setZoomFactor(1);
    window.setContentSize(480, 900);
    await js(
      'new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))',
    );
  }
  await click('목록으로');
  await until(
    `document.activeElement===${active}.querySelector('[data-review-kind="pending_document_event"] [data-review-select]')`,
  );
  assert.equal(
    await js(`!!${active}.querySelector('[data-review-detail]')`),
    false,
  );
  assert.equal(await js(count), 5);
  await reload('partial_empty');
  assert.equal(await js(count), 0);
  assert.equal(
    await js(`${body}.includes('일부 자료는 확인하지 못했습니다')`),
    true,
  );
  await reload('empty');
  assert.equal(
    await js(`${body}.includes('일부 자료를 확인하지 못했습니다')`),
    false,
  );
  assert.equal(await js(`${body}.includes('처리할 일이 없습니다')`), true);
  console.log(
    'PASS incomplete/limited/no-next-page and empty states remain distinct; 480 width and dark have no overflow',
  );

  await reload('ok');
  await selectReview('document_claim');
  await js('window.__reviewChecks.holdNext=true');
  await click('새로고침');
  await until('window.__reviewChecks.waiting');
  await js(
    "window.__reviewChecks.scope='second'; window.dispatchEvent(new Event('wiki-connection-changed'))",
  );
  await until(`${body}.includes('새 범위 제어기')`);
  await js('window.__reviewChecks.release()');
  await until('!window.__reviewChecks.waiting');
  assert.equal(
    await js(
      `${active}.querySelector('[data-review-kind="document_claim"] [data-review-title]')?.textContent.startsWith('새 범위 제어기')`,
    ),
    true,
  );
  assert.equal(await js(freshSelection), true);
  await reload('forbidden');
  assert.equal(await js(count), 0);
  await reload('ok');
  await reload('wrong_scope');
  assert.equal(await js(count), 0);
  await auditAccessibility(window, 'flow-review-permission-dark');
  await reload('invalid');
  assert.equal(await js(count), 0);
  assert.equal(
    await js(`${body}.includes('응답의 항목과 버전을 확인할 수 없습니다')`),
    true,
  );
  console.log(
    'PASS connection change ignores late prior response; access denial and server scope mismatch clear rows; malformed response is visible',
  );

  await reload('ok');
  // AI 세션은 기본 메뉴에서 빠졌으므로(0-1 앱 틀) 주소로 옮겨 갑니다.
  await js("location.hash = '#/sessions'");
  await until(`document.querySelector('header h1')?.textContent==='AI 세션'`);
  await js(
    'document.querySelector(\'nav[aria-label="기본 메뉴"] a[href="#/review"]\').click()',
  );
  await until(`${count}===3`);
  assert.equal(
    await js(
      "document.querySelectorAll('[data-workspace-route][data-active=true]').length",
    ),
    1,
  );
  const calls = await js('window.__reviewChecks.calls');
  assert(Array.isArray(calls));
  assert(
    calls.every(
      (call: unknown): boolean =>
        typeof call === 'string' &&
        [
          'workspace.reviewQueue',
          'analysis.list',
          'questionRuns.list',
          'aiSessions.read',
          'knowledgeComparisons.list',
        ].includes(call),
    ),
  );
  console.log(
    'PASS read-only workspace lists and sessions navigation perform no approve/write/AI calls',
  );
  window.setContentSize(1440, 960);
  await until(`innerWidth===1440 && ${workspace}?.dataset.layout==='wide'`);
  // 보관된 화면에서 문서 주소를 붙였다가 풀어도 실제 조회 범위가 따라갑니다.
  await js(
    "location.hash='#/review?document='+encodeURIComponent('보류 자료.md')",
  );
  await until(`${count}===1 && ${body}.includes('보류 자료')`);
  await js("location.hash='#/review'");
  await until(
    `${count}===3 && !${active}.querySelector('[aria-label="문서 거르기 풀기"]')`,
  );

  // 200자까지 전송하고, 실패하거나 한도를 넘어도 검색을 직접 고칠 수 있어야 합니다.
  const search = `document.querySelector('input[aria-label="할 일 찾기"]')`;
  await js(`(() => {
    window.__reviewChecks.mode='network'; window.__reviewChecks.holdNext=true;
    window.searchLengths=[];
    const executeTodo=wiki.workspace.execute;
    wiki.workspace.execute=request=>{
      if(request.operation==='todo') searchLengths.push(request.input.text.length);
      return executeTodo(request);
    };
  })()`);
  await searchTodo('가'.repeat(200));
  await until('window.__reviewChecks.waiting');
  assert.equal(await js(`${search}?.value.length`), 200);
  await js('window.__reviewChecks.release()');
  await until(`${body}.includes('할 일을 불러오지 못했습니다')`);
  await searchTodo('가'.repeat(201));
  await until(`${search}?.getAttribute('aria-invalid')==='true'`);
  await js('new Promise(resolve=>setTimeout(resolve,400))');
  assert.deepEqual(await js('searchLengths'), [200]);
  await js("window.__reviewChecks.mode='ok'");
  await click('검색어 지우기');
  await until(`${count}===3 && ${search}?.value===''`);
  await checkReviewTargets();
  await checkCompletion();
}

/** 실제 검색 입력 이벤트로 디바운스와 실패 후 수정을 검사합니다. */
async function searchTodo(value: string): Promise<void> {
  await js(`(() => {
    const input=document.querySelector('input[aria-label="할 일 찾기"]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,${JSON.stringify(value)});
    input.dispatchEvent(new Event('input',{bubbles:true}));
  })()`);
}

/** 같은 창에서 할 일과 문서 지도를 오가며 화면의 관계와 실제 저장 대상을 대조합니다. */
async function checkReviewTargets(): Promise<void> {
  await until(
    "innerWidth===1440 && !!document.querySelector('[data-layout=wide]')",
  );
  await selectReview('pending_document_event');
  await js(`(async () => {
    const wiki = window.wiki;
    const connection = await wiki.connection.getState();
    connection.data.workspaces[0].permissions.push('ontology_review');
    wiki.connection.getState = async () => connection;
    const {userId, policyRevision, accessRevision} = connection.data;
    const access = {userId, policyRevision, accessRevision, tenant:'fixture', profileId:'default'};
    const state = window.mapChecks = {writes:[], error:'storage_busy', reads:0};
    const queue = wiki.workspace.execute;
    wiki.workspace.execute = async request => {
      if (request.operation === 'todo') return queue(request);
      state.writes.push(request.input);
      if (state.hold) await new Promise(resolve => state.release = resolve);
      return {ok:false, error:{code:state.error, message:'합성 저장 오류'}};
    };
    wiki.documents = {content:async ({document}) => ({ok:true, data:{
      document, access, revision:'1'.repeat(64), content:'# 제목\\n'+document+'\\n새 근거'
    }})};
    wiki.knowledge = {read:async ({document, claimId}) => {
      state.reads++;
      const policy = document === 'policy.md' || state.policy;
      const accepted = claimId === 'b'.repeat(64) || document === 'accepted.md';
      const value = {subject:'a', predicate:'uses', object:'b', evidence:{quote:document,start_line:2,end_line:2}};
      const reviewed_value = policy ? {...value, object:'c', provenance:{kind:'expert_policy'}} : value;
      const claim = {
        claim_id:claimId || (document==='B.md'?'b':'a').repeat(64),
        value, reviewed_value, collection:'relations', ambiguous:false, needs_review:!!claimId && !accepted,
        decision:policy?'policy':accepted?'accept':claimId?'defer':'unreviewed',
        review_event_id:accepted?'9'.repeat(32):null,
        ...(document==='authored.md'?{authored_event_id:'8'.repeat(32),decision:'accept'}:{})
      };
      const graph = {schema_version:6,status:'ready',entities:['a','b','c'].map(id=>({id,label:id==='a'?document:id,type:'component'})),
        relations:[value],attributes:[],relation_candidates:[]};
      if (claimId) state.focused = claimId;
      return {ok:true,data:{document,access,status:'ready',sourceRevision:'1'.repeat(64),
        stateRevision:'2'.repeat(64),claims:[claim],history:[],pendingHistory:[],policies:[],
        machineGraph:graph,effectiveGraph:{...graph,relations:[reviewed_value]}}};
    }};
  })()`);
  // 목록에 남은 두 번째 항목은 다른 사람이 이미 승인했습니다.
  await js('window.__reviewChecks.holdNext=true');
  await js(
    `document.querySelectorAll('[data-review-kind="document_claim"] [data-review-select]')[1].click()`,
  );
  await until(
    "window.__reviewChecks.waiting || !!document.querySelector('[aria-label=판단]')",
  );
  assert.equal(
    await js("!!document.querySelector('[aria-label=판단]')"),
    false,
  );
  assert.equal(await js('mapChecks.focused'), 'b'.repeat(64));
  await js('window.__reviewChecks.release()');
  await until("!!document.querySelector('[aria-label=판단]')");
  assert.equal(await js('mapChecks.focused'), 'a'.repeat(64));
  // 첫 쪽은 세 줄이지만 뒤쪽의 관계 판단도 남은 수에 들어갑니다.
  await until("document.body.innerText.includes('남은 판단 4')");

  const pill = "document.querySelector('[data-slot=edge-pill]')";
  const approve =
    "[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='승인' && b.getBoundingClientRect().width)";
  /** 이전 문서가 사라지고 새 문서의 근거가 보일 때까지 기다립니다. */
  async function openEdge(document: string): Promise<void> {
    await js(`location.hash='#/ontology?path=${document}'`);
    await until(`${pill} && document.body.innerText.includes('${document}')`);
    await js(`${pill}.click()`);
    await until(
      `document.querySelector('[data-slot=edge-quote]')?.textContent.includes('${document}')`,
    );
  }
  for (const path of ['policy.md', 'authored.md']) {
    await openEdge(path);
    assert.equal(await js(`!!${approve} && !${approve}.disabled`), false);
    assert.equal(
      await js("document.body.innerText.includes('검토 기록')"),
      true,
    );
  }
  // 선을 연 뒤 다시 읽은 대상이 정책으로 바뀌어도 원문은 승인하지 않습니다.
  await openEdge('changed.md');
  await js('mapChecks.policy=true');
  await js(approve + '.click()');
  await until("document.body.innerText.includes('승인하지 못했습니다')");
  assert.equal(await js('mapChecks.writes.length'), 0);
  await js('mapChecks.policy=false');
  await openEdge('accepted.md');
  await js(
    "mapChecks.error='outcome_unknown'; mapChecks.before=mapChecks.reads",
  );
  await js(approve + '.click()');
  await until(
    "mapChecks.reads >= mapChecks.before+2 && document.body.innerText.includes('승인 저장 여부를 확인하지 못했습니다')",
  );
  assert.equal(
    await js(
      "document.body.innerText.includes('판단을 저장했습니다') || document.body.innerText.includes('되돌리기')",
    ),
    false,
  );

  await openEdge('A.md');
  await js("mapChecks.error='storage_busy'");
  await js(approve + '.click()');
  await until("document.body.innerText.includes('다시 저장')");
  await click('다시 저장');
  await until(
    "mapChecks.writes.length===3 && document.body.innerText.includes('다시 저장')",
  );
  assert.equal(
    await js('mapChecks.writes[2].expected_state_revision'),
    '2'.repeat(64),
  );
  await openEdge('B.md');
  assert.equal(
    await js("document.body.innerText.includes('다시 저장')"),
    false,
  );
  await js('mapChecks.hold=true');
  await js(approve + '.click()');
  await until('!!mapChecks.release');
  await openEdge('C.md');
  await js(
    'mapChecks.hold=false; mapChecks.release(); new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))',
  );
  await until('!' + approve + '.disabled');
  assert.equal(
    await js("document.body.innerText.includes('다시 저장')"),
    false,
  );
  assert.deepEqual(await js('mapChecks.writes.map(item=>item.document)'), [
    'accepted.md',
    'A.md',
    'A.md',
    'B.md',
  ]);

  await js(
    'document.querySelector(\'button[aria-label="원문 근거 정정"]\').click()',
  );
  await until("!!document.querySelector('[data-slot=evidence-line]')");
  await js("document.querySelectorAll('[data-slot=evidence-line]')[2].click()");
  await click('정정 저장');
  await until('mapChecks.writes.length===5');
  assert.equal(
    await js('mapChecks.writes.at(-1).replacement.evidence'),
    '새 근거',
  );
  assert.equal(
    await js('mapChecks.writes.at(-1).replacement.predicate'),
    'uses',
  );
}

/** 추출 작업만 남은 문서와 검색에서 빠진 판단을 완료 안내에 섞지 않습니다. */
async function checkCompletion(): Promise<void> {
  await js(`(() => {
    const execute = wiki.workspace.execute;
    mapChecks.queries = [];
    mapChecks.extractOnly = true;
    wiki.workspace.execute = async request => {
      const {input,operation} = request;
      if (operation === 'review') {
        mapChecks.saved = true; mapChecks.queries = [];
        const {access} = (await wiki.knowledge.read({document:input.document})).data;
        return {ok:true,data:{operation,access,data:{
          document:input.document,changed:true,event_id:'9'.repeat(32),
          state_revision:'3'.repeat(64),cleanup_failures:[]
        }}};
      }
      if (operation !== 'todo') return execute(request);
      mapChecks.queries.push(input);
      // 저장 후 검색 결과에서만 사라지고 같은 문서에 다른 판단이 남은 상황입니다.
      const text = mapChecks.extractOnly ? '변경 문서' :
        mapChecks.saved && input.text ? '없는 문서' :
        mapChecks.completed ? '보류 자료' : input.text;
      const result = await execute({...request, input:{...input,text}});
      if (mapChecks.saved) result.data.data.snapshot_revision = "b".repeat(64);
      return result;
    };
    location.hash='#/ontology?path=accepted.md&document=accepted.md&view=reviews';
  })()`);
  await until(
    "document.body.innerText.includes('이 문서의 관계를 모두 판단했습니다') && mapChecks.queries.length>0",
  );
  await js(
    'new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))',
  );
  assert.equal(
    await js("!!document.querySelector('[data-slot=review-next]')"),
    false,
  );
  await js(
    "mapChecks.extractOnly=false; window.dispatchEvent(new Event('wiki-data-changed'))",
  );
  await until(
    "document.querySelector('[data-slot=review-next]')?.textContent.includes('조건 정의')",
  );
  assert.equal(
    await js(
      "mapChecks.queries.some(q=>q.document==='조건 정의.md' && q.kind==='relation')",
    ),
    true,
  );

  await js("location.hash='#/review'");
  await until(`!!document.querySelector('input[aria-label="할 일 찾기"]')`);
  await searchTodo('조건 정의');
  await until("document.body.innerText.includes('남은 판단 1')");
  await js(
    "document.querySelector('[data-review-detail] [data-action=accept]').click()",
  );
  await click('판단 저장 · 다음');
  await until(
    "mapChecks.saved && document.body.innerText.includes('고른 조건에 맞는 항목이 없습니다')",
  );
  await until(
    "mapChecks.queries.some(q=>q.kind==='relation' && q.document==='조건 정의.md' && q.text==='')",
  );
  assert.equal(
    await js("!!document.querySelector('[data-review-done]')"),
    false,
  );
  // 남은 판단까지 처리하면 검색 밖의 다음 문서를 확인하고 그 문서에서 이어 갑니다.
  await js(
    "mapChecks.completed=true; window.dispatchEvent(new Event('wiki-data-changed'))",
  );
  const next =
    "document.querySelector('[data-review-done] [data-slot=list-row]')";
  await until(
    `${next}?.textContent.includes('보류 자료') && ${next}.textContent.includes('판단 대기 1')`,
  );
  await js(`${next}.click()`);
  await until(
    "new URLSearchParams(location.hash.split('?')[1]).get('document')==='보류 자료.md' && document.querySelector('[data-review-kind=document_claim]')?.innerText.includes('보류 자료')",
  );
  assert.equal(
    await js("!!document.querySelector('[data-review-done]')"),
    false,
  );
}

/** 고립된 Electron 창에서 운영 연결 없이 기준 화면과 읽기 호출을 검증합니다. */
async function run(directory: string): Promise<void> {
  checkDocumentEdges();
  await app.whenReady();
  const requests: string[] = [];
  session.defaultSession.webRequest.onBeforeRequest(
    { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
    (details, callback): void => {
      requests.push(details.url);
      callback({ cancel: true });
    },
  );
  window = new BrowserWindow({
    show: false,
    width: 1280,
    height: 900,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  const errors: string[] = [];
  window.webContents.on(
    'console-message',
    (event: Event<WebContentsConsoleMessageEventParams>): void => {
      if (event.level === 'error') errors.push(event.message);
    },
  );
  try {
    const baseline = process.env.WIKI_REVIEW_BASELINE === '1';
    await window.loadURL(
      pathToFileURL(join(directory, 'renderer/index.html')).href +
        (baseline ? '?baseline=1' : ''),
    );
    if (!baseline) {
      await review();
      assert.deepEqual(requests, []);
      assert.deepEqual(errors, []);
      return;
    }
    await until(
      "document.body.innerText.includes('조건 정의 자료 · 모의 분석') && !document.body.innerText.includes('세션을 불러오고 있습니다')",
    );
    assert.equal(
      await js('document.querySelectorAll(\'a[href*="/jobs"]\').length'),
      2,
    );
    await capture('baseline-sessions-wide');
    window.setContentSize(480, 900);
    await js(
      'new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))',
    );
    await capture('baseline-sessions-narrow');
    assert.equal(
      await js('document.documentElement.scrollWidth <= window.innerWidth'),
      true,
    );
    await js(
      "(() => { localStorage.setItem('llm-wiki.theme-preference','dark'); window.dispatchEvent(new StorageEvent('storage',{key:'llm-wiki.theme-preference'})); })()",
    );
    await until(
      "document.querySelector('[data-wiki-theme]')?.dataset.wikiTheme==='dark'",
    );
    await capture('baseline-sessions-narrow-dark');
    assert.deepEqual(requests, []);
    assert.deepEqual(errors, []);
    console.log(
      'PASS baseline actual AppShell/AiSessions, 1280/480 and dark, isolated read-only bridges without network',
    );
  } finally {
    window.destroy();
  }
}
void run(root)
  .then((): void => app.exit(0))
  .catch((error: unknown): void => {
    console.error(error);
    app.exit(1);
  });
