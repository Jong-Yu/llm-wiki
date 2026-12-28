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
  await checkQueueDrafts();
  await checkMapRefresh();
  await checkCleanupUndo();
  await checkCompletion();
  await checkOverview();
  await checkPolicyUndo();
  await checkExploration();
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
      if (document==='candidate.md' || document==='quoted.md') {
        claim.collection='relation_candidates';
        if (document==='candidate.md' || state.removeQuote) value.evidence=null;
        graph.relations=[];
        graph.relation_candidates=[value];
      }
      if (document==='empty.md') {
        graph.entities=[];
        graph.relations=[];
      }
      if (claimId) state.focused = claimId;
      const history = document === 'accepted.md' ? [{
        id:'7'.repeat(32),claim_id:'c'.repeat(64),action:'accept',
        target:{claim:{...value,object:'c'}}
      }] : [];
      return {ok:true,data:{document,access,status:'ready',sourceRevision:'1'.repeat(64),
        stateRevision:'2'.repeat(64),claims:document==='empty.md'?[]:[claim],history,pendingHistory:history,policies:[],
        machineGraph:graph,effectiveGraph:{...graph,relations:graph.relations.length?[reviewed_value]:[]}}};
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
  // 선을 연 뒤 새로 읽은 후보에서 인용이 빠졌다면 승인 요청을 보내지 않습니다.
  await openEdge('quoted.md');
  await js('mapChecks.removeQuote=true');
  await js(approve + '.click()');
  await until(
    "document.body.innerText.includes('원문 인용이 없어 승인할 수 없습니다')",
  );
  assert.equal(await js('mapChecks.writes.length'), 5);
  await js(
    "mapChecks.removeQuote=false; location.hash='#/ontology?path=candidate.md'",
  );
  await until(`${pill} && document.body.innerText.includes('candidate.md')`);
  await js(`${pill}.click()`);
  await until("!!document.querySelector('[data-slot=edge-quote]')");
  assert.equal(await js(approve + '.disabled'), true);
  assert.equal(
    await js(
      '!!document.querySelector(\'button[aria-label="원문 근거 정정"]\')',
    ),
    false,
  );
  await click('정정 후 수용');
  const editor =
    "document.querySelector('[data-workspace-page]:not([hidden]) [data-ontology-editor]')";
  const quote = `[...${editor}.querySelectorAll('label')].find(l=>l.textContent.trim()==='원문 인용')`;
  await until(`${editor} && !!${quote}`);
  assert.equal(
    await js(`${editor}.querySelector('[data-action=accept]').disabled`),
    true,
  );
  await js(
    `${quote}.parentElement.querySelector('input[type=checkbox]').click()`,
  );
  await until(`!${quote}.querySelector('textarea').disabled`);
  await js(`(() => {
    const set=Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set;
    for (const [field,text] of [[${quote}.querySelector('textarea'),'새 근거'],[${editor}.querySelector('textarea[name=reason]'),'인용 확인']]) {
      set.call(field,text);
      field.dispatchEvent(new Event('input',{bubbles:true}));
    }
  })()`);
  await click('근거 확인 후 후보 수용 기록');
  await until('mapChecks.writes.length===6');
  assert.equal(await js('mapChecks.writes.at(-1).action'), 'edit');
  assert.equal(
    await js('mapChecks.writes.at(-1).replacement.evidence'),
    '새 근거',
  );
  await click('검토 초안 버리기');

  // 전송 후 다른 선을 고르거나 상세를 열어도 원래 문서를 갱신합니다.
  await js(`(() => {
    const execute = wiki.workspace.execute;
    const read = wiki.knowledge.read;
    mapChecks.restoreApproval = () => { wiki.workspace.execute = execute; wiki.knowledge.read = read; };
    wiki.knowledge.read = async request => {
      const result = await read(request);
      if (request.document === 'approved.md') {
        const {relations} = result.data.effectiveGraph;
        relations.push({...relations[0],object:'c',evidence:{quote:'다른 관계'}});
      }
      return result;
    };
    wiki.workspace.execute = async request => {
      if (request.operation !== 'review') return execute(request);
      const {document} = request.input;
      const {access} = (await wiki.knowledge.read({document})).data;
      await new Promise(resolve => mapChecks.finishApproval = resolve);
      if (document === 'unknown.md')
        return {ok:false,error:{code:'outcome_unknown',message:'응답 유실'}};
      return {ok:true,data:{operation:'review',access,data:{
        document,changed:true,event_id:'8'.repeat(32),
        state_revision:'4'.repeat(64),cleanup_failures:[]
      }}};
    };
  })()`);
  for (const [path, message] of [
    ['approved.md', '판단을 저장했습니다'],
    ['unknown.md', '승인 저장 여부를 확인하지 못했습니다'],
  ]) {
    await openEdge(path);
    await js(approve + '.click()');
    await until('!!mapChecks.finishApproval');
    const details = path === 'unknown.md';
    const selection = details
      ? "location.hash.includes('view=detail')"
      : "document.querySelector('[data-slot=edge-quote]')?.textContent.includes('다른 관계')";
    await js(
      details
        ? "document.querySelector('[data-slot=edge-quote]').click()"
        : "document.querySelectorAll('[data-slot=edge-pill]')[1].click()",
    );
    await until(selection);
    await js(
      'mapChecks.before=mapChecks.reads; mapChecks.finishApproval(); mapChecks.finishApproval=null',
    );
    await until(
      `mapChecks.reads > mapChecks.before && document.body.innerText.includes('${message}')`,
    );
    assert.equal(await js(selection), true);
  }
  await js('mapChecks.restoreApproval()');
}

/** 첫 쪽과 다음 쪽, 원문 복귀와 행 이동 중 저장 응답의 순서를 바꿔 봅니다. */
async function checkQueueDrafts(): Promise<void> {
  await js(`(() => {
    const execute = wiki.workspace.execute, read = wiki.knowledge.read;
    const state = window.queueRace = {saved:[], reads:0, revision:'2', outcome:'storage_busy'};
    state.restore = () => { wiki.workspace.execute=execute; wiki.knowledge.read=read; };
    wiki.knowledge.read = async request => {
      const result = await read(request);
      if (request.claimId) {
        const claim=result.data.claims[0];
        claim.needs_review=true;
        claim.decision='defer';
        result.data.stateRevision=state.revision.repeat(64);
      }
      return result;
    };
    wiki.workspace.execute = async request => {
      const {operation,input}=request;
      if (operation==='review') {
        if (state.hold) await new Promise(resolve=>state.release=resolve);
        if (state.outcome) return {ok:false,error:{code:state.outcome,message:state.outcome}};
        state.saved.push(input.claim_id);
        const {access}=(await read({document:input.document})).data;
        return {ok:true,data:{operation,access,data:{document:input.document,changed:true,
          event_id:'9'.repeat(32),state_revision:'3'.repeat(64),cleanup_failures:[]}}};
      }
      const result=await execute(request);
      if (operation!=='todo' || input.kind!=='all') return result;
      const data=result.data.data;
      if (!input.cursor) state.reads++;
      for (const row of data.items) if(row.claim) {
        row.document=row.ref.reference='조건 정의.md';
        if(state.third && row.key==='claim-one') row.claim.claim_id='c'.repeat(64);
      }
      data.items=data.items.filter(row=>!state.saved.includes(row.claim?.claim_id));
      data.total_items-=state.saved.length;
      data.kind_counts.all-=state.saved.length;
      data.kind_counts.relation-=state.saved.length;
      data.snapshot_revision=String(6+state.saved.length).repeat(64);
      if (input.cursor && state.holdPage) await new Promise(resolve=>state.releasePage=resolve);
      return result;
    };
    location.hash='#/review';
  })()`);
  const detail = "document.querySelector('[data-review-detail]')";
  const reason = `${detail}?.querySelector('textarea[name=reason]')`;
  const button = `${detail}?.querySelector('button[type=submit]')`;
  const selected =
    "document.querySelector('[data-review-select][aria-pressed=true]')";
  await until('queueRace.reads>0 && !!' + button);
  await selectReview('document_claim', 1);
  await until("mapChecks.focused==='b'.repeat(64) && !!" + button);
  await click('반려');
  await js(`(() => {
    const input=${reason};
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(input,'원문 대조 중');
    input.dispatchEvent(new Event('input',{bubbles:true}));
  })()`);
  // 원문에서 돌아오면 같은 판본에서 작성한 두 번째 행의 초안을 다시 엽니다.
  await js(`${detail}.querySelector('a').click()`);
  await until('location.hash.startsWith("#/document?")');
  await js('queueRace.before=queueRace.reads; history.back()');
  await until(`queueRace.reads>queueRace.before && !!${button}`);
  assert.equal(await js(`${reason}?.value`), '원문 대조 중');
  assert.equal(
    await js(`${detail}.querySelector('[data-action=reject]').dataset.state`),
    'on',
  );

  // 실패한 판단의 이유와 재시도 가능 여부는 응답 시점의 다른 행으로 옮겨가지 않습니다.
  for (const outcome of ['storage_busy', 'outcome_unknown']) {
    await js(
      `queueRace.hold=true; queueRace.release=null; queueRace.outcome='${outcome}'`,
    );
    await click('판단 저장 · 다음');
    await until('!!queueRace.release');
    await selectReview('document_claim');
    await until("mapChecks.focused==='a'.repeat(64) && !!" + button);
    await js('queueRace.release()');
    await until(
      "!document.querySelector('[data-review-page] [data-slot=save-unknown]')",
    );
    assert.equal(await js(`${reason}?.value`), undefined);
    await selectReview('document_claim', 1);
    await until(`${detail}?.innerText.includes('${outcome}')`);
    assert.equal(await js(`${reason}?.value`), '원문 대조 중');
    assert.equal(await js(`${button}.disabled`), outcome === 'outcome_unknown');
  }

  // 미확인 판단은 다른 판본에서 열어도 새 기준으로 전송할 수 없습니다.
  await js('queueRace.revision="3"');
  await selectReview('document_claim');
  await selectReview('document_claim', 1);
  await until(`${detail}?.innerText.includes('이전 판본')`);
  assert.equal(await js(`${reason}?.value`), '원문 대조 중');
  assert.equal(await js(`${button}.disabled`), true);

  // 더 불러오기 응답보다 먼저 저장을 마쳐도 첫 쪽을 다시 읽고 다음 주장을 엽니다.
  await selectReview('document_claim');
  await js(
    'queueRace.holdPage=true; queueRace.hold=false; queueRace.outcome=null',
  );
  await click('더 불러오기');
  await until('!!queueRace.releasePage');
  await js('queueRace.before=queueRace.reads');
  await click('승인');
  await click('판단 저장 · 다음');
  await until('queueRace.saved.length===1 && queueRace.reads>queueRace.before');
  await js('queueRace.releasePage()');
  await until("document.querySelectorAll('[data-review-select]').length===2");
  await until(
    `${selected}?.innerText.includes('보류') && ${reason}?.value==='원문 대조 중'`,
  );
  assert.equal(await js(`${button}.disabled`), true);

  // 늦은 성공은 현재 선택을 바꾸지 않고 저장한 항목만 목록에서 제거합니다.
  await js(
    'queueRace.third=true; queueRace.saved=[]; queueRace.hold=true; queueRace.release=null',
  );
  await reload('ok');
  await selectReview('document_claim');
  await until("mapChecks.focused==='c'.repeat(64) && !!" + button);
  await click('승인');
  await click('판단 저장 · 다음');
  await until('!!queueRace.release');
  await selectReview('pending_document_event');
  await js('queueRace.release()');
  await until("document.querySelectorAll('[data-review-select]').length===2");
  assert.equal(
    await js(`${selected}?.closest('li').dataset.reviewKind`),
    'pending_document_event',
  );
  await js('queueRace.restore()');
}

/** 보관된 문서 지도에서 복귀·자료 변경·창 포커스마다 새 유효 관계를 읽습니다. */
async function checkMapRefresh(): Promise<void> {
  await js(`(() => {
    const read=wiki.knowledge.read;
    const state=window.mapRefresh={visible:false};
    state.restore=()=>{wiki.knowledge.read=read};
    wiki.knowledge.read=async request=>{
      const result=await read(request);
      if(request.document==='refresh.md') result.data.stateRevision=(state.visible?'4':'2').repeat(64);
      if(request.document==='refresh.md' && !state.visible) {
        result.data.claims[0].decision='defer';
        result.data.effectiveGraph.relations=[];
      }
      if(request.document==='refresh.md' && state.hold) {
        state.hold=false;
        await new Promise(resolve=>state.release=resolve);
      }
      return result;
    };
    location.hash='#/ontology?path=refresh.md';
  })()`);
  const edge = "document.querySelector('[data-slot=edge-pill]')";
  await until(`document.body.innerText.includes('refresh.md') && !${edge}`);
  await js('location.hash="#/review"');
  await until("document.querySelector('[data-review-page]').checkVisibility()");
  await js('mapRefresh.visible=true; history.back()');
  await until(`${edge}?.checkVisibility()`);
  await js(
    "mapRefresh.visible=false; window.dispatchEvent(new Event('wiki-data-changed'))",
  );
  await until('!' + edge);
  await js("mapRefresh.visible=true; window.dispatchEvent(new Event('focus'))");
  await until(`${edge}?.checkVisibility()`);
  // 이전 포커스 조회가 늦게 끝나도 그 사이 확인된 변경을 놓치지 않습니다.
  await js("mapRefresh.hold=true; window.dispatchEvent(new Event('focus'))");
  await until('!!mapRefresh.release');
  await js(
    "mapRefresh.visible=false; window.dispatchEvent(new Event('wiki-data-changed')); mapRefresh.release()",
  );
  await until('!' + edge);
  await js('mapRefresh.restore()');
}

/** 실제 알림에서 누른 되돌리기를 느린 미리보기와 다음 반영의 응답 유실에 각각 겹칩니다. */
async function checkCleanupUndo(): Promise<void> {
  await js(`(async () => {
    const execute=wiki.workspace.execute;
    const {access}=(await wiki.knowledge.read({document:'cleanup.md'})).data;
    const state=window.cleanupRace={writes:[],revision:1,holdPreview:true};
    state.restore=()=>{wiki.workspace.execute=execute};
    const scope={domain:null,viewpoint:null};
    const hash=n=>String(n).repeat(64);
    const item={item_id:hash(2),kind:'archive_rejected',available:true,reason:'반려',
      claim_id:hash(1),event_id:'1'.repeat(32),collection:'relations',decision:'reject',target:{}};
    wiki.workspace.execute=async request=>{
      const {operation,connectionId,input}=request;
      if(!operation.startsWith('cleanup')) return execute(request);
      const document=input.document;
      const reply=data=>({ok:true,data:{operation,access,connectionId,data}});
      if(operation==='cleanupPreview') {
        if(state.revision===2 && state.holdPreview)
          await new Promise(resolve=>state.releasePreview=resolve);
        return reply({document,scope,state_revision:hash(state.revision),preview_revision:hash(5),
          total_items:1,complete:true,truncated:false,next_cursor:null,skipped:[],
          requires_refresh:false,capabilities:[],status:'ready',items:[item]});
      }
      if(operation==='cleanupRequest') {
        state.checked=input.request_id;
        return reply(state.last);
      }
      state.writes.push(request);
      const id=String(++state.revision).repeat(32);
      const event={id,action:operation==='cleanupApply'?'cleanup_apply':'cleanup_undo',
        request_id:input.request_id,request_hash:hash(3),actor:{},scope,timestamp:'',reason:input.reason,
        base_state_revision:hash(1),source_revision:hash(2),graph_revision:null,history_revision:hash(3),
        items:[item],undo_of:input.event_id??null,previous_hash:null,hash:hash(4)};
      state.last={document,request_id:input.request_id,event_id:id,event,saved:true,changed:true,
        replayed:false,state_revision:hash(state.revision),cleanup_failures:[],retry_policy:'read_receipt'};
      if(state.lose && operation==='cleanupApply'){
        await new Promise(resolve=>state.releaseSave=resolve);
        throw new Error('합성 응답 유실');
      }
      return reply(state.last);
    };
    location.hash='#/ontology?path=cleanup.md&view=cleanup';
  })()`);
  await click('반영');
  await until('!!cleanupRace.releasePreview');
  await click('되돌리기');
  // 기존 5초 대기 한도를 넘긴 뒤에도 클릭한 영수증으로 한 번만 요청합니다.
  await js('new Promise(resolve=>setTimeout(resolve,5500))');
  assert.equal(await js('cleanupRace.writes.length'), 1);
  await js('cleanupRace.releasePreview()');
  await until('cleanupRace.writes.length===2');
  assert.deepEqual(
    await js(
      'cleanupRace.writes.slice(1).map(r=>[r.operation,r.input.event_id,r.input.expected_state_revision])',
    ),
    [['cleanupUndo', '2'.repeat(32), '2'.repeat(64)]],
  );
  await until("document.body.innerText.includes('정리를 되돌렸습니다')");
  await click('반영');
  await until('cleanupRace.writes.length===3');
  await js('cleanupRace.lose=true');
  await click('반영');
  await until('!!cleanupRace.releaseSave');
  await click('되돌리기');
  await js('cleanupRace.releaseSave()');
  await until("document.body.innerText.includes('저장 결과 확인 필요')");
  await js('new Promise(resolve=>setTimeout(resolve,250))');
  await click('저장 결과 확인');
  await until('!!cleanupRace.checked');
  assert.equal(
    await js('cleanupRace.checked===cleanupRace.writes[3].input.request_id'),
    true,
  );
  assert.equal(await js('cleanupRace.writes.length'), 4);
  await js('cleanupRace.restore()');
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
  // 현재 주장 판단이 끝나도 다시 볼 과거 판단은 열 수 있어야 합니다.
  const history =
    "[...document.querySelectorAll('summary')].find(s=>s.textContent.includes('과거·정리된 관계 기록'))";
  assert.equal(await js(`${history}?.checkVisibility()`), true);
  await js(`${history}.click()`);
  await until("document.body.innerText.includes('기록 조회')");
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

/** 연결이 없는 개념을 한 번 누르면 문서 전체를 유지하고 명시적으로 이동할 때만 중심을 정합니다. */
async function checkOverview(): Promise<void> {
  await js("location.hash='#/ontology?path=overview.md'");
  const card =
    'document.querySelector(\'button[data-distance][title="c · overview.md"]\')';
  await until(`${card}?.checkVisibility()`);
  await js(`${card}.click()`);
  await until("location.hash.includes('concept=c')");
  assert.equal(await js("location.hash.includes('focus=')"), false);
  assert.equal(await js(`${card}?.checkVisibility()`), true);
  await js(
    `[...document.querySelectorAll('[role=tab]')].find(t=>t.innerText==='개요' && t.checkVisibility()).dispatchEvent(new MouseEvent('mousedown',{bubbles:true}))`,
  );
  await click('이 개념 중심으로 보기');
  await until(
    "location.hash.includes('focus=') && !location.hash.includes('concept=')",
  );
  assert.equal(await js(`${card}?.dataset.topic`), 'true');
}

/** 다른 문서 지도를 거쳐 보관 목록에서 같은 새 관계 초안을 엽니다. */
async function reopenRelation(): Promise<void> {
  await js("location.hash='#/ontology?path=other.md'");
  await until(
    "document.body.innerText.includes('other.md') && !!document.querySelector('[data-slot=edge-pill]')",
  );
  await js(`(() => {
    const draft=[...document.querySelectorAll('details button')].find(b=>b.textContent.includes('draft.md · 새 관계'));
    draft.closest('details').open=true;
    draft.click();
  })()`);
  await until(
    "document.querySelector('select[name=predicate]')?.checkVisibility()",
  );
}

/** 직접 쓴 이유가 있어도 대상을 바꾼 뒤에는 새 문장을 골라야 합니다. */
async function checkRelationReason(): Promise<void> {
  await js("location.hash='#/ontology?path=draft.md&view=relation-new'");
  const select = "document.querySelector('select[name=predicate]')";
  const input =
    "document.querySelector('[data-pane=details] input[role=combobox]')";
  const save = `${select}.form.querySelector('button[type=submit]')`;
  const sentence = "document.querySelector('[data-slot=relation-sentence]')";
  await until(`${select}?.checkVisibility()`);
  await js(
    `${select}.value='depends_on'; ${select}.dispatchEvent(new Event('change',{bubbles:true}))`,
  );
  for (const id of ['a', 'b', 'c']) {
    await js(
      `${input}.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true}))`,
    );
    const option = `document.querySelector('[role=option][id$="-opt-${id}"]')`;
    await until(`!!${option}`);
    await js(
      `${option}.dispatchEvent(new MouseEvent('mousedown',{bubbles:true}))`,
    );
    if (id === 'b') {
      await js(`${sentence}.click()`);
      await until(`!${save}.disabled`);
      await click('직접 쓰기');
      assert.equal(
        await js(`${select}.form.querySelector('textarea').value`),
        '',
      );
      await js(`(() => {
        const field=${select}.form.querySelector('textarea[name=reason]');
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(field,'직접 쓴 판단');
        field.dispatchEvent(new Event('input',{bubbles:true}));
      })()`);
    }
  }
  await click('원문 문장에서 고르기');
  await until(`!!${sentence}`);
  assert.equal(await js(`${sentence}.getAttribute('aria-checked')`), 'false');
  assert.equal(await js(`${save}.disabled`), true);
  await js(
    `${select}.form.requestSubmit(); new Promise(resolve=>setTimeout(resolve,30))`,
  );
  assert.equal(await js('!!mapChecks.lost'), false);
  await click('직접 쓰기');
}

/** 다른 지도에서 돌아와도 작성 기준과 미확인 저장의 요청 번호를 유지합니다. */
async function checkRelationDraft(): Promise<void> {
  const select = "document.querySelector('select[name=predicate]')";
  const input =
    "document.querySelector('[data-pane=details] input[role=combobox]')";
  const save = `${select}.form.querySelector('button[type=submit]')`;
  await js("mapChecks.draftRevision='3'.repeat(64)");
  await reopenRelation();
  assert.equal(await js(`${select}.value`), 'depends_on');
  assert.equal(await js(`${input}.value`), 'c');
  assert.equal(
    await js(`${select}.form.querySelector('textarea').value`),
    '직접 쓴 판단',
  );
  assert.equal(await js(`${save}.disabled`), false);
  await click('관계 저장');
  await until("document.body.innerText.includes('추가 요청 저장 여부 확인')");
  await reopenRelation();
  await click('추가 요청 저장 여부 확인');
  await until('!!mapChecks.lookup');
  assert.equal(
    await js('mapChecks.lookup'),
    await js('mapChecks.lost.request_id'),
  );
  assert.equal(await js('mapChecks.lost.replacement.subject'), 'a');
  assert.equal(
    await js('mapChecks.lost.expected_state_revision'),
    '2'.repeat(64),
  );
  assert.equal(await js('mapChecks.lost.reason'), '직접 쓴 판단');
  await click('새 관계 닫기');
  await until(`!${select}`);
}

/** 전문가 판단 두 종류 모두 저장 알림에서 같은 종류와 영수증으로 되돌립니다. */
async function checkPolicyUndo(): Promise<void> {
  await js(`(async () => {
    const connection = await wiki.connection.getState();
    connection.data.workspaces[0].permissions.push('ontology_policy');
    const read = wiki.knowledge.read;
    wiki.knowledge.read = async request => {
      const result = await read(request);
      if (request.document === 'draft.md' && mapChecks.draftRevision)
        result.data.stateRevision=mapChecks.draftRevision;
      if (request.document === 'new.md' && mapChecks.created)
        result.data.claims.push({...result.data.claims[0],claim_id:'d'.repeat(64),
          authored_event_id:'8'.repeat(32),authored_kind:'policy',decision:'policy',
          reviewed_value:mapChecks.created});
      return result;
    };
    const execute = wiki.workspace.execute;
    mapChecks.decisions = [];
    wiki.workspace.execute = async request => {
      const {operation,input} = request;
      if (input.document==='draft.md' && ['relationCreate','relationRequest'].includes(operation)) {
        if (operation==='relationCreate') mapChecks.lost=input;
        else mapChecks.lookup=input.request_id;
        return {ok:false,error:{code:'outcome_unknown',message:'응답 유실'}};
      }
      if (!['policy','relationCreate','policyUndo','reviewUndo','relationUndo'].includes(operation))
        return execute(request);
      mapChecks.decisions.push([operation,input.kind ?? null,input.event_id,input.expected_state_revision]);
      if (operation==='relationCreate') mapChecks.created=input.replacement;
      const {access} = (await read(input)).data;
      return {ok:true,data:{operation,access,data:{
        document:input.document,changed:true,event_id:'8'.repeat(32),
        state_revision:'4'.repeat(64),cleanup_failures:[],
        ...(input.request_id ? {request_id:input.request_id,saved:true,replayed:false} : {})
      }}};
    };
  })()`);
  await checkRelationReason();
  await checkRelationDraft();
  for (const create of [true, false]) {
    if (create) {
      await js("location.hash='#/ontology?path=new.md&view=relation-new'");
      await until(
        "document.querySelector('select[name=predicate]')?.checkVisibility()",
      );
      await js(`(() => {
        const select=document.querySelector('select[name=predicate]');
        select.value='depends_on';
        select.dispatchEvent(new Event('change',{bubbles:true}));
      })()`);
      for (const id of ['a', 'b']) {
        await js(
          "document.querySelector('[data-pane=details] input[role=combobox]').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true}))",
        );
        const option = `document.querySelector('[role=option][id$="-opt-${id}"]')`;
        await until(`!!${option}`);
        await js(
          `${option}.dispatchEvent(new MouseEvent('mousedown',{bubbles:true}))`,
        );
      }
      await click('직접 쓰기');
    } else {
      // 원문 검토 권한이 없어도 자신의 업무 판단을 되돌릴 수 있습니다.
      await js(
        "(async()=>{(await wiki.connection.getState()).data.workspaces[0].permissions=['read','ontology_policy']})()",
      );
      await js(
        "location.hash='#/ontology?path=existing.md&view=detail&mode=review&claim='+'a'.repeat(64)",
      );
      await click('전문가 업무 판단');
    }
    const reason =
      "[...document.querySelectorAll('textarea[name=reason]')].find(t=>t.checkVisibility())";
    await until(`!!${reason}`);
    await js(`(() => {
      const field=${reason};
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(field,'격리 업무 판단');
      field.dispatchEvent(new Event('input',{bubbles:true}));
    })()`);
    await click(create ? '관계 저장' : '업무 판단 기록');
    await until("location.hash.includes('saved=')");
    await click('되돌리기');
    await until(`mapChecks.decisions.length===${create ? 2 : 4}`);
    await until("document.body.innerText.includes('되돌렸습니다')");
  }
  assert.deepEqual(await js('mapChecks.decisions.filter((_,i)=>i%2===1)'), [
    ['relationUndo', 'policy', '8'.repeat(32), '4'.repeat(64)],
    ['policyUndo', null, '8'.repeat(32), '4'.repeat(64)],
  ]);
}

/** 문서 필터와 지도를 보관한 채 검색하고, 지연 응답과 두 단계 확장을 실제 지도에서 확인합니다. */
async function checkExploration(): Promise<void> {
  await js(`(async () => {
    const {access} = (await wiki.knowledge.read({document:'Old.md'})).data;
    const ref = document => ({document,reference:document,kind:'document',status:'ready',
      state_revision:'2'.repeat(64),source_revision:'1'.repeat(64),graph_revision:null,
      history_revision:null,review_revision:null});
    const concept = (name,document='Old.md') => ({name,entity_id:name,document,
      ref:ref(document),type:'concept',attribute_count:0});
    const page = {index_revision:'3'.repeat(64),next_cursor:null,
      coverage:{complete:true,truncated:false,skipped:[]},
      access:{user_id:access.userId,tenant:access.tenant,profile_id:access.profileId,
        policy_revision:access.policyRevision,access_revision:access.accessRevision,domain:null,viewpoint:null}};
    const execute = wiki.workspace.execute;
    mapChecks.neighbors = [];
    wiki.workspace.execute = async request => {
      const {operation,input} = request;
      const reply = data => ({ok:true,data:{operation,access,data:{...page,...data}}});
      if (operation==='ontologySearch') {
        mapChecks.search = input;
        const concepts = input.document || input.text==='ABC' ? ['A','B','C'].map(id=>concept(id))
          : input.text==='Orchid' ? [concept('Orchid','New.md')] : [];
        const counts = {concept_count:1,relation_count:1,previews:[]};
        const items = input.text==='Old' ? [{...counts,kind:'document',title:'Old',ref:ref('Old.md'),concepts:[]}]
          : concepts.map(concept=>({...counts,kind:'concept',pending_count:0,concept}));
        return reply({items,total:items.length});
      }
      if (operation!=='ontologyNeighbors') return execute(request);
      const {document,entity_id,depth=1} = input;
      mapChecks.neighbors.push([entity_id,depth]);
      if (mapChecks.holdNeighbor===entity_id)
        await new Promise(resolve=>mapChecks.releaseNeighbor=resolve);
      const names = ['A','B','C','D'].filter((id,i)=>Math.abs(i-'ABCD'.indexOf(entity_id))<=depth);
      const edges = names.slice(1).map((id,i)=>({document,key:names[i]+id,
        subject:{document,entity_id:names[i]},object:{document,entity_id:id},
        label:'uses',origin:'machine',collection:'relations',original_collection:'relations',
        claim_id:null,collection_index:i,polarity:null,modality:null,conditional:false,ref:ref(document)}));
      return reply({document:ref(document),entity_id,depth,concepts:names.map(id=>concept(id)),edges,total:edges.length});
    };
    location.hash='#/ontology?q=Old';
  })()`);
  const panel =
    'document.querySelector(\'[aria-label="전체 문서에서 개념 찾기"]\')';
  const canvas = "document.querySelector('[data-search-open]')";
  const orchid = `${panel}?.querySelector('[aria-label="Orchid 지도에 추가"]')?.checkVisibility()`;
  /** 빈 문서 지도의 검색 양식에서 전체 검색 주소로 이동합니다. */
  async function searchFromDocument(text: string): Promise<void> {
    await js("location.hash='#/ontology?path=empty.md'");
    const input =
      'document.querySelector(\'input[aria-label="개념이나 문서 찾기"]\')';
    await until(`${input}?.checkVisibility()`);
    await js(`(() => {
      const field=${input};
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,${JSON.stringify(text)});
      field.dispatchEvent(new Event('input',{bubbles:true}));
    })()`);
    await js(`${input}.form.requestSubmit()`);
    await until(`location.hash==='#/ontology?q=${text}'`);
  }
  await until(`!!${panel}?.querySelector('button[title=Old]')`);
  await js(`${panel}.querySelector('button[title=Old]').click()`);
  await until("mapChecks.search.document==='Old.md'");
  await searchFromDocument('Orchid');
  await until(orchid);
  assert.equal(
    await js(
      "mapChecks.search.text==='Orchid' && mapChecks.search.kind==='all' && !mapChecks.search.document",
    ),
    true,
  );

  // 두 번째 응답을 기다리는 사이 중심을 풀면 두 번째와 세 번째 모두 추가되지 않습니다.
  await js("mapChecks.holdNeighbor='B'");
  await searchFromDocument('ABC');
  for (const name of ['A', 'B', 'C']) {
    const pick = `${panel}.querySelector('[aria-label="${name} 함께 보기로 고르기"]')`;
    await until(`!!${pick}`);
    await js(`${pick}.click()`);
  }
  await click('함께 지도로 보기');
  await until('!!mapChecks.releaseNeighbor');
  await click('중심 풀기');
  await until(`!${canvas}`);
  await js(
    'mapChecks.holdNeighbor=null; mapChecks.releaseNeighbor(); new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))',
  );
  assert.deepEqual(await js('mapChecks.neighbors'), [
    ['A', 1],
    ['B', 1],
  ]);
  assert.equal(await js(`!!${canvas}`), false);

  // 새 중심은 직접 이웃부터 다시 넓힐 수 있어야 합니다.
  await js(`${panel}.querySelector('[aria-label="A 지도에 추가"]').click()`);
  await click('한 단계 넓히기');
  await until(`!!${canvas}?.querySelector('button[title^="C ·"]')`);
  await js(
    `${canvas}.querySelector('button[title^="B ·"]').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))`,
  );
  await until(`!!${canvas}.querySelector('button[data-topic][title^="B ·"]')`);
  assert.equal(
    await js(`${canvas}.querySelector('[aria-label="보이는 범위"]').innerText`),
    '1단계',
  );
  await click('한 단계 넓히기');
  await until(`!!${canvas}.querySelector('button[title^="D ·"]')`);
  // 검색어 없이 돌아오거나 이미 넓힌 주제에 다시 초점을 맞춰도 단계는 그대로입니다.
  await js("location.hash='#/ontology'");
  await js(
    `${canvas}.querySelector('button[data-topic]').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))`,
  );
  assert.equal(
    await js(`${canvas}.querySelector('[aria-label="보이는 범위"]').innerText`),
    '2단계',
  );
  await searchFromDocument('Orchid');
  await until(`${canvas}?.dataset.searchOpen==='true' && ${orchid}`);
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
