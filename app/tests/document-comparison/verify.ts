import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { on } from 'node:events';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { app, BrowserWindow } from 'electron';
import { registerRuntimeHandlers } from '@main/ipc/registerRuntimeHandlers';
import { z } from 'zod';
import { assignTestWorkspace } from '../poc-ui/assignment';
import { auditAccessibility } from '../accessibility/audit';
import { parseWorkspaceResult } from '@contracts/workspace.contract';
import { parseDocumentContentResult } from '@contracts/documents.contract';
import type { DocumentContent } from '@contracts/documents.contract';
import { changedValues } from '@renderer/features/create-document-artifact/model/useEvidenceChanges';
import { documentMetadataPreview } from '@renderer/features/manage-document-content/model/documentMetadata';
import { registerConnectionHandlers } from '@main/ipc/registerConnectionHandlers';
const root = process.env.WIKI_UI_TEST_ROOT!;
const appRoot = process.env.WIKI_UI_APP_ROOT!;
const url = process.env.WIKI_UI_TEST_URL!;
// 서버가 허용한 flow/들여쓰기/여러 줄 YAML도 같은 업무 정보로 읽고 내부 참조는 제외합니다.
assert.deepEqual(changedValues('냉각수 110℃','냉각수 105℃','경고 110℃가 기준'),[{before:'110℃',after:'105℃'}]);
assert.deepEqual(changedValues('주기 100 ms','주기 1100 ms','100 ms'),[{before:'100 ms',after:'1100 ms'}]);
for(const [before,after,answer] of [
  ['주기 100 ms','주기 90 ms','1100 ms'],
  ['주기 100 ms','주기 90 ms','100 ms, 100 ms'],
  ['주기 100 ms','주기 90초','100 ms'],
  ['주기 100 ms','지연 90 ms','100 ms'],
  ['주기 100 ms','주기 90 ms\n평균 100 ms','100 ms'],
  ['A 100 ms, B 300 ms','A 90 ms, B 400 ms','100 ms'],
  ['---\ntitle: 110℃\n---\n','---\ntitle: 95℃\n---\n','110℃'],
  ['문서 10','문서 12','10'],
])assert.deepEqual(changedValues(before,after,answer),[]);
const metadataId = '0123456789abcdef0123456789abcdef';
const metadataExamples = [
  `---\n{schema_version: 1, document_id: "${metadataId}", title: "업무 제목", tags: ["한글", "검증"], description: "여러 줄\\n설명"}\n---\n`,
  `---\r\n  schema_version: 1\r\n  document_id: ${metadataId}\r\n  title: 업무 제목\r\n  tags:\r\n    - 한글\r\n    - 검증\r\n  description: |-\r\n    여러 줄\r\n    설명\r\n---\r\n`,
];
for (const header of metadataExamples) {
  assert.equal(
    documentMetadataPreview(header),
    '제목:\n  업무 제목\n태그:\n  • 한글\n  • 검증\n설명:\n  여러 줄\n  설명',
  );
  assert.equal(documentMetadataPreview(header).includes(metadataId), false);
}
assert.notEqual(
  documentMetadataPreview('---\ntitle: 제목\ntags: ["한글, 검증"]\n---\n'),
  documentMetadataPreview('---\ntitle: 제목\ntags: ["한글", "검증"]\n---\n'),
);
assert.ok(
  root.startsWith('/private/tmp/wiki-ui-poc-comparison-') &&
    url.startsWith('http://127.0.0.1:'),
);
app.setPath('userData', join(root, 'electron-user'));
let window: BrowserWindow;
let stop: (() => Promise<void>) | undefined;
const actualFetch = globalThis.fetch;
let restorationRequests = 0;
let beforeHistoryRead: ((document: string) => Promise<void>) | undefined;
/** 격리 서버의 실제 복원 요청 수만 세어 읽기와 명시 재시도를 구분합니다. */
globalThis.fetch = async (
  input: Parameters<typeof fetch>[0],
  init?: Parameters<typeof fetch>[1],
): Promise<Response> => {
  const address = new URL(
    typeof input === 'string' || input instanceof URL ? input : input.url,
  );
  if (
    address.origin === url &&
    address.pathname.endsWith('/documents/versions')
  )
    await beforeHistoryRead?.(address.searchParams.get('document') ?? '');
  if (
    address.origin === url &&
    address.pathname.endsWith('/documents/restorations') &&
    init?.method === 'POST'
  )
    restorationRequests++;
  return actualFetch(input, init);
};
/** 실제 렌더러 DOM 또는 공개 bridge 호출만 실행합니다. */
async function js(code: string): Promise<unknown> {
  try {
    // 보관된 비활성 화면의 중복 입력·결과를 현재 화면으로 오인하지 않습니다.
    const scoped = code
      .replaceAll('document.querySelectorAll(', 'visibleAll(')
      .replaceAll('document.querySelector(', 'visibleOne(');
    return await window.webContents.executeJavaScript(`(() => {
      const visibleAll = selector => [...document.querySelectorAll(selector)].filter(e => e.getClientRects().length > 0);
      const visibleOne = selector => {
        const active = document.querySelector('[data-workspace-route][data-active="true"]');
        return [...(active ?? document).querySelectorAll(selector)].find(e => e.getClientRects().length > 0) ?? visibleAll(selector)[0] ?? null;
      };
      return (${scoped});
    })()`);
  } catch (error) {
    throw new Error('DOM operation failed: ' + code, { cause: error });
  }
}
/** 화면이 기대 상태에 도착할 때까지 제한 시간 안에 기다립니다. */
async function until(code: string): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if (await js(code)) return;
    await new Promise<void>((done: () => void): void => {
      setTimeout(done, 50);
    });
  }
  const body = await js('document.body.innerText');
  throw new Error(
    `Timeout ${code}\n${typeof body === 'string' ? body : 'DOM unavailable'}`,
  );
}
/** 표시되고 활성인 실제 행동만 클릭합니다. */
async function click(label: string): Promise<void> {
  // 좁은 폭에서는 Header 버튼이 "화면 메뉴" 안에 접혀 있으므로 대상이 안 보이면 메뉴를 엽니다.
  await js(`(() => {
    const found = [...document.querySelectorAll('button,a')].some(b => (b.textContent.trim() || b.getAttribute('aria-label')) === ${JSON.stringify(label)});
    const toggle = document.querySelector('button[aria-label="화면 메뉴"]');
    if (!found && toggle && toggle.getAttribute('aria-expanded') === 'false') toggle.click();
    // 버전 보기의 비교 대상·돌아가기는 ‘자세히’ 안에 접혀 있으므로 대상이 든 접힘을 엽니다(D-186).
    for (const b of document.querySelectorAll('details:not([open]) button')) if ((b.textContent.trim() || b.getAttribute('aria-label')) === ${JSON.stringify(label)}) b.closest('details').open = true;
  })()`);
  await until(
    `(() => { const b = [...document.querySelectorAll('button,a')].find(b => (b.textContent.trim() || b.getAttribute('aria-label')) === ${JSON.stringify(label)} && b.getBoundingClientRect().width && !b.disabled); if(!b) return false; b.click(); return true; })()`,
  );
  await js(
    'new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))',
  );
}
/** 버전 보기의 되돌리기(‘버전 N로 되돌리기’)를 누릅니다. */
async function clickRestore(): Promise<void> {
  await until(
    `(() => { const b = document.querySelector('button[data-version-restore]'); if (!b || b.disabled || !b.getBoundingClientRect().width) return false; b.click(); return true; })()`,
  );
}
/** 신규 가입의 배정 대기를 확인하고 이번 실행의 서버 계정만 작업 공간에 배정합니다. */
async function assignNewAccount(): Promise<void> {
  await until("document.body.innerText.includes('지금 확인')");
  const userId = z
    .string()
    .min(1)
    .parse(
      await js(
        'window.wiki.connection.getState().then(result=>result.data.userId)',
      ),
    );
  await assignTestWorkspace(
    process.env.WIKI_CLIENT_ROOT!,
    join(root, 'server'),
    userId,
  );
  await click('지금 확인');
  await until(`!!document.querySelector('a[href="#/documents"]')`);
}

/** 실제 키보드로 상태 필터를 열고 항목을 선택한 뒤 선택값을 확인합니다. */
async function selectDocumentState(label: string): Promise<void> {
  await js(
    `document.querySelector('[role=combobox][aria-label="문서 상태 필터"]').focus()`,
  );
  window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Space' });
  window.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Space' });
  await until(
    `Array.from(document.querySelectorAll('[role=option]')).some(o=>o.textContent.trim()===${JSON.stringify(label)})`,
  );
  await js(
    `Array.from(document.querySelectorAll('[role=option]')).find(o=>o.textContent.trim()===${JSON.stringify(label)}).focus()`,
  );
  window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' });
  window.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' });
  await until(
    `document.querySelector('[aria-label="문서 상태 필터"]').textContent.trim()===${JSON.stringify(label)} && !document.querySelector('[role=listbox]')`,
  );
}

/** 헤더의 '← 문서' 단추(또는 위치 경로의 '문서' 링크)로 문서 목록에 돌아갑니다(편집 이력 항목을 거치지 않음). */
async function goToList(): Promise<void> {
  await until(
    `(() => { const a = document.querySelector('nav[aria-label="현재 위치"] a') ?? Array.from(document.querySelectorAll('header button')).find((b) => b.textContent.trim() === '문서'); if(!a || !a.getBoundingClientRect().width) return false; a.click(); return true; })()`,
  );
  await js(
    'new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))',
  );
}
/** React 입력의 네이티브 이벤트로 실제 초안을 갱신합니다. */
async function input(selector: string, value: string): Promise<void> {
  // 본문을 다시 읽는 동안에는 입력란이 잠기므로 활성화된 뒤에 입력합니다.
  await until(
    `(() => { const e = document.querySelector(${JSON.stringify(selector)}); return !!e && !e.disabled; })()`,
  );
  await js(
    `(() => { const e = document.querySelector(${JSON.stringify(selector)}); const p = e.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(p, 'value').set.call(e, ${JSON.stringify(value)}); e.dispatchEvent(new Event('input', {bubbles:true})); })()`,
  );
}
/** 두 프레임 뒤 실제 제품 픽셀을 선택적으로 보관합니다. */
async function capture(name: string): Promise<void> {
  await js(
    'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))',
  );
  await new Promise<void>((done: () => void): void => {
    setTimeout(done, 100);
  });
  const resizeChecks = [
    'document-reading-rich',
    'document-library-rich',
    'document-reading-wide',
    'comparison-wide',
    'register-wide',
    'settings-wide',
    'settings-ai',
    'artifact-content-wide',
  ].includes(name);
  await auditAccessibility(window, `doc-${name}`, {
    textSpacing: resizeChecks,
    zoom: resizeChecks,
  });
  if (process.env.WIKI_UI_TEST_CAPTURE_DIR)
    await writeFile(
      join(process.env.WIKI_UI_TEST_CAPTURE_DIR, name + '.png'),
      (await window.webContents.capturePage()).toPNG(),
    );
}
// Use only the shipped IPC bridge and actual isolated HTTP backend for document/history operations.
const request = `(async (operation, input) => { const {data:c} = await window.wiki.connection.getState(); return window.wiki.workspace.execute({operation, input, connectionId:c.connectionId, expectedScope:{userId:c.userId, tenant:c.selection.tenant, profileId:c.selection.profile, policyRevision:c.policyRevision, accessRevision:c.accessRevision}}); })`;
const personal = z.object({
  revision: z.string(),
  record: z.object({ id: z.string() }),
});
const versions = z.object({
  items: z.array(z.object({ revision: z.string(), history_id: z.string() })),
});
function operation(
  name: 'createConversation' | 'appendTurn' | 'createSavedResult',
  data: unknown,
): Promise<z.infer<typeof personal>>;
function operation(
  name: 'documentVersions',
  data: unknown,
): Promise<z.infer<typeof versions>>;
function operation(
  name: 'saveDocument' | 'documentVersion',
  data: unknown,
): Promise<unknown>;
/** 제품 응답 파서를 거쳐 검증에 필요한 필드만 읽습니다. */
async function operation(name: string, data: unknown): Promise<unknown> {
  const result = parseWorkspaceResult(
    await js(`${request}(${JSON.stringify(name)}, ${JSON.stringify(data)})`),
  );
  if (!result.ok) throw Error(JSON.stringify(result.error));
  return name === 'documentVersions'
    ? versions.parse(result.data.data)
    : name === 'saveDocument' || name === 'documentVersion'
      ? result.data.data
      : personal.parse(result.data.data);
}
/** 현재 전체 파일과 서버 판본을 실제 bridge로 읽습니다. */
async function read(document = 'comparison.md'): Promise<DocumentContent> {
  const result = parseDocumentContentResult(
    await js(
      `(async()=>{const {data:c}=await window.wiki.connection.getState();return window.wiki.documents.content({connectionId:c.connectionId,document:${JSON.stringify(document)}});})()`,
    ),
  );
  if (!result.ok) throw Error(result.error.message);
  return result.data;
}

/** 긴 실제 Markdown을 격리 저장해 목록 밀도와 본문 중심 배치를 함께 검증합니다. */
async function verifyRichReading(): Promise<void> {
  await js("location.hash='#/register'");
  const document = '문서-변경과-검토-안내.md';
  const content =
    [
      '## 문서를 함께 관리하는 방법',
      '',
      '문서를 읽는 사람은 현재 내용과 변경 이유를 함께 이해할 수 있어야 합니다. 이 안내는 원본 등록부터 본문 편집, 검토와 이력 확인까지 이어지는 작업을 설명합니다.',
      '',
      '원본과 위키 본문은 서로 다른 역할을 갖습니다. 원본은 전달받은 자료를 보관하고, 위키는 사람이 내용을 읽고 수정하는 문서입니다. 관계 추출 결과는 본문과 연결해 확인하되 검토 전 결과임을 구분합니다.',
      '',
      '## 변경 전 확인할 사항',
      '',
      '- 문서 제목과 설명이 현재 범위를 정확히 나타내는지 확인합니다.',
      '- 원본의 판본과 문서가 연결되어 있는지 확인합니다.',
      '- 저장 전 변경 내용을 비교하고 누락된 문단이 없는지 확인합니다.',
      '',
      '| 작업 | 확인할 내용 | 다음 행동 |',
      '| --- | --- | --- |',
      '| 본문 편집 | 문장과 문서 정보의 변경 | 변경 내용 확인 |',
      '| 관계 검토 | 근거 문장과 연결 대상 | 관계 화면 열기 |',
      '| 이전 내용 확인 | 선택한 판본과 현재 본문 | 이력 비교 |',
      '',
      '## 저장과 이력',
      '',
      '저장하면 수정 전 전체 파일이 이력으로 남습니다. 다른 사람이 먼저 문서를 변경한 경우에는 최신 내용을 확인하고 자신의 수정 사항을 다시 반영합니다. 이전 판본으로 복원하는 작업도 새로운 저장이며 기존 이력을 삭제하지 않습니다.',
      '',
      '> 문서의 내용과 검토 상태는 서로 구분해 확인합니다. 본문을 저장했다고 관계 검토까지 완료되는 것은 아닙니다.',
      '',
      '## 공유 전 읽어 보기',
      '',
      '긴 제목, 여러 문단, 목록과 표를 포함한 내용을 읽어 보며 정보의 흐름을 확인합니다. 화면이 좁아져도 본문을 먼저 읽을 수 있고 문서 정보는 필요할 때 열 수 있어야 합니다.',
    ].join('\n') + '\n';
  for (const [path, body] of [
    [document, content],
    ['회의-기록.md', '다음 회의에서 문서 검토 결과를 확인합니다.\n'],
    ['등록-원본-안내.md', '원본은 전달받은 자료 그대로 보관합니다.\n'],
  ])
    await operation('saveDocument', {
      document: path,
      content: body,
      expected_revision: null,
    });
  await js("location.hash='#/documents'");
  await until(
    "document.querySelector('table')?.innerText.includes('문서-변경과-검토-안내')",
  );
  await capture('document-library-rich');
  assert.equal(await js("document.querySelectorAll('tbody tr').length"), 3);
  assert.ok(
    await js(
      "[...document.querySelectorAll('tbody tr')].every(row => row.getBoundingClientRect().height >= 64)",
    ),
  );
  await selectDocumentState('등록 완료');
  await until(
    "document.body.innerText.includes('조건에 맞는 항목이 없습니다')",
  );
  assert.equal(await js("document.querySelectorAll('tbody tr').length"), 0);
  await selectDocumentState('관계 추출 필요');
  await until("document.querySelectorAll('tbody tr').length===3");
  for (const width of [1440, 480, 320]) {
    window.setContentSize(width, width === 1440 ? 960 : 820);
    if (width < 1440) await capture('document-library-rich-' + width);
    const rows = z
      .array(
        z.object({
          title: z.string().min(1),
          titleWidth: z.number(),
          controlsVisible: z.boolean(),
        }),
      )
      .parse(
        await js(`Array.from(document.querySelectorAll('table[aria-label="문서 목록"] tbody tr'), row => {
        const title = row.querySelector('[data-slot="row-title"]');
        const controls = [title, row.cells[1].querySelector('a'), row.cells[2].querySelector('button, a')];
        return {title:title.textContent, titleWidth:title.getBoundingClientRect().width, controlsVisible:controls.every(control=>{
          const rect=control.getBoundingClientRect(); return rect.width>0 && rect.height>0 && rect.left>=0 && rect.right<=innerWidth+1;
        })};
      })`),
      );
    assert.equal(rows.length, 3);
    for (const row of rows)
      assert.ok(
        row.titleWidth > 0 && row.controlsVisible,
        `${width}px 문서 행: ${JSON.stringify(row)}`,
      );
    assert.ok(
      await js(
        `(() => {const page=document.querySelector('[data-workspace-route][data-active=true]'); return page.scrollWidth<=page.clientWidth+1 && document.documentElement.scrollWidth<=innerWidth+1;})()`,
      ),
    );
    console.log(
      `PASS ${width}px 문서 보관함 제목·상태·열기 표시, 제목 너비 ${rows.map((row): number => Math.round(row.titleWidth)).join('/')}px`,
    );
  }
  window.setContentSize(1440, 960);
  await click('문서-변경과-검토-안내');
  await until(
    "document.querySelector('[aria-label=\"문서 본문\"]')?.innerText.includes('공유 전 읽어 보기')",
  );
  await capture('document-reading-rich');
  await click('본문 편집');
  await capture('document-editing-rich');
  // 시안 DH-06(D-186): 본문 편집에는 문서 정보 입력란이 없습니다.
  assert.equal(
    await js("!!document.querySelector('fieldset input[name=title]')"),
    false,
  );
  for (const width of [480, 320]) {
    window.setContentSize(width, 820);
    await capture('document-editing-rich-' + width);
    assert.ok(await js('document.documentElement.scrollWidth <= innerWidth'));
  }
  window.setContentSize(1440, 960);
  await click('취소');
  for (const width of [480, 320]) {
    window.setContentSize(width, 820);
    await capture('document-reading-rich-' + width);
    assert.ok(await js('document.documentElement.scrollWidth <= innerWidth'));
  }
  window.setContentSize(1440, 960);
  await goToList();
  await until("!!document.querySelector('tr[data-state=selected]')");
  assert.equal(
    await js(
      'document.querySelector(\'[aria-label="문서 상태 필터"]\').textContent.trim()',
    ),
    '관계 추출 필요',
  );
  await selectDocumentState('전체 상태');
  assert.equal((await read(document)).body, content);
  console.log(
    'PASS real rich Markdown reading/editing, compact library filters, empty filtered result, 480/320px reflow and filter return context',
  );
}
type RestoreFixture = {
  document: string;
  original: DocumentContent;
  current: DocumentContent;
  historyId: string;
};
/** 클릭으로 경고가 지워지기 전에 실제 renderer 조회가 구판의 불일치를 처리할 때까지 기다립니다. */
async function awaitObsoleteHistory(release: () => void): Promise<void> {
  const probe = window.webContents.debugger;
  probe.attach();
  try {
    await probe.sendCommand('Debugger.enable');
    const events = on(probe, 'message', { signal: AbortSignal.timeout(5000) });
    await probe.sendCommand('Debugger.setPauseOnExceptions', { state: 'all' });
    release();
    for await (const [, method, parameters] of events) {
      if (method !== 'Debugger.paused') continue;
      const paused = z
        .object({ data: z.object({ description: z.string() }) })
        .safeParse(parameters);
      await probe.sendCommand('Debugger.resume');
      if (
        paused.success &&
        paused.data.data.description.includes(
          '현재 본문이 변경되었습니다. 본문을 다시 확인한 뒤 이력을 읽어 주세요.',
        )
      )
        break;
    }
  } finally {
    probe.detach();
  }
  await js(
    'new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))',
  );
}
/** 이전 이력이 늦어져도 새로 저장한 판본의 이력을 즉시 읽고 늦은 경고를 폐기합니다. */
async function verifyOverlappingHistoryReads(): Promise<void> {
  const document = '판본-전환-검증.md';
  await operation('saveDocument', {
    document,
    content: '저장 전 본문\n',
    expected_revision: null,
  });
  let resume: (() => void) | undefined;
  let requests = 0;
  beforeHistoryRead = async (path: string): Promise<void> => {
    if (path !== document) return;
    requests++;
    if (requests === 1)
      await new Promise<void>((done: () => void): void => {
        resume = done;
      });
  };
  try {
    await js(
      `location.hash=${JSON.stringify('#/document?panel=info&path=' + encodeURIComponent(document))}`,
    );
    await until(
      "document.querySelector('[aria-label=\"문서 본문\"]')?.innerText.includes('저장 전 본문')",
    );
    await click('본문 편집');
    await input('textarea[name=document-markdown]', '새로 저장한 본문\n');
    await click('변경 확인');
    assert.equal(requests, 1);
    await click('저장');
    await until("document.body.innerText.includes('본문 저장 완료')");
    if (
      !(await js('!!document.querySelector(\'aside[aria-label="문서 정보"]\')'))
    )
      await click('문서 정보');
    await until(
      "[...document.querySelectorAll('aside h3')].some(h=>h.textContent.trim()==='버전 2')",
    );
    assert.ok(requests >= 2);
    assert.ok(resume);
    await awaitObsoleteHistory(resume);
    assert.equal(
      await js(
        "document.body.innerText.includes('버전 목록을 불러오지 못했습니다')",
      ),
      false,
    );
    assert.ok(
      await js(
        "[...document.querySelectorAll('aside h3')].some(h=>h.textContent.trim()==='버전 2')",
      ),
    );
  } finally {
    beforeHistoryRead = undefined;
    resume?.();
  }
  await until(
    '!!document.querySelector(\'aside ul[aria-label="버전"] li:nth-child(2) button\')',
  );
  await js(
    'document.querySelector(\'aside ul[aria-label="버전"] li:nth-child(2) button\').click()',
  );
  await until(
    "document.querySelector('[aria-label=\"버전 변경 보기\"]')?.innerText.includes('저장 전 본문')",
  );
  assert.equal(
    await js(
      "document.body.innerText.includes('버전 목록을 불러오지 못했습니다')",
    ),
    false,
  );
  assert.equal((await read(document)).body, '새로 저장한 본문\n');
  await goToList();
  console.log(
    'PASS latest history while the previous revision request is pending, including late response and historical selection',
  );
}
/** 다른 창의 저장 뒤 이력을 다시 읽어도 편집하던 본문과 그 기준 판본이 보존됩니다. */
async function verifyHistoryRetry(): Promise<void> {
  const document = '이력-다시읽기.md';
  await operation('saveDocument', {
    document,
    content: '최초 내용',
    expected_revision: null,
  });
  const original = await read(document);
  let release = (): void => {};
  const wait = new Promise<void>((resolve: () => void): void => {
    release = resolve;
  });
  beforeHistoryRead = async (path: string): Promise<void> => {
    if (path === document) await wait;
  };
  try {
    await js(
      `location.hash=${JSON.stringify('#/document?panel=info&path=' + encodeURIComponent(document))}`,
    );
    await click('본문 편집');
    await input('textarea[name=document-markdown]', '저장하지 않은 내 초안');
    await click('취소');
    await operation('saveDocument', {
      document,
      content: original.content + '\n다른 창의 저장',
      expected_revision: original.revision,
    });
  } finally {
    beforeHistoryRead = undefined;
    release();
  }
  await until(
    "document.body.innerText.includes('버전 목록을 불러오지 못했습니다')",
  );
  await click('다시 불러오기');
  await until(
    "document.querySelector('[aria-label=\"문서 본문\"]')?.innerText.includes('다른 창의 저장') && !document.body.innerText.includes('버전 목록을 불러오지 못했습니다')",
  );
  await click('본문 편집');
  assert.equal(
    await js(
      "document.querySelector('textarea[name=document-markdown]').value",
    ),
    '저장하지 않은 내 초안',
  );
  await click('변경 확인');
  await click('저장');
  await until(
    "document.body.innerText.includes('다른 사람이 먼저 본문을 수정했습니다')",
  );
  assert.equal(
    (await read(document)).content,
    original.content + '\n다른 창의 저장',
  );
  const history = await operation('documentVersions', {
    document,
    limit: 20,
    cursor: null,
  });
  assert.deepEqual(
    history.items.map(
      (item: (typeof history.items)[number]): string => item.revision,
    ),
    [original.revision],
  );
  await goToList();
}

/** 공개 저장 경로로 두 전체 파일 판본을 만들어 실제 이력 ID를 구합니다. */
async function restoreFixture(document: string): Promise<RestoreFixture> {
  await operation('saveDocument', {
    document,
    content: '과거 버전의 합성 본문입니다.\n한글과 😀 공백  보존\n',
    expected_revision: null,
  });
  const original = await read(document);
  await operation('saveDocument', {
    document,
    content:
      original.content
        .replace(/^title:.*$/m, 'title: "복원 전 최신 제목"')
        .replace(/^tags:.*$/m, 'tags: ["현재 태그"]') + '복원 직전 전체 본문\n',
    expected_revision: original.revision,
  });
  const current = await read(document);
  const history = await operation('documentVersions', {
    document,
    cursor: null,
    limit: 50,
  });
  const version = history.items.find(
    (item: (typeof history.items)[number]): boolean =>
      item.revision === original.revision,
  );
  assert.ok(version);
  return { document, original, current, historyId: version.history_id };
}
/** 실제 200% 확대에서 읽기·편집 행동과 미저장 초안을 확인하고 원래 배율을 복원합니다. */
async function verifyReadingZoom(draft: string): Promise<void> {
  const originalZoom = window.webContents.getZoomFactor();
  try {
    window.webContents.setZoomFactor(2);
    await until(
      'innerWidth <= 720 && !!document.querySelector(\'[aria-label="문서 본문"]\')',
    );
    assert.equal(window.webContents.getZoomFactor(), 2);
    // 확대해도 문서 요약이 본문 위에 남아 있는지 확인한 뒤 측정합니다.
    await until(
      `!!document.querySelector('[data-layout="reading"] header:has(h1[data-slot="title"])')`,
    );
    assert.ok(
      await js(`(() => {
      const page = document.querySelector('[data-workspace-route][data-active="true"]');
      const body = document.querySelector('[aria-label="문서 본문"]');
      return page.scrollWidth <= page.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth + 1 && body.getBoundingClientRect().width > 0 && body.innerText.includes('과거 버전의 합성 본문');
    })()`),
    );
    // 주 행동 버튼은 앱 Header에 놓이고 좁은 폭에서는 "화면 메뉴" 안에 접히므로 메뉴를 먼저 엽니다.
    await js(`(() => {
      const toggle = document.querySelector('button[aria-label="화면 메뉴"]');
      if (toggle && toggle.getAttribute('aria-expanded') === 'false') toggle.click();
    })()`);
    await until(
      `[...document.querySelectorAll('header button')].some(button => button.textContent.includes('본문 편집'))`,
    );
    await js(`(() => {
      const edit = [...document.querySelectorAll('button')].find(button => button.textContent.trim() === '본문 편집');
      edit.scrollIntoView({block:'center'});
      edit.focus();
    })()`);
    assert.ok(
      await js(`(() => {
      const edit = document.activeElement.getBoundingClientRect();
      const content = document.querySelector('#app-content').getBoundingClientRect();
      return document.activeElement.textContent.trim() === '본문 편집' && edit.left >= content.left && edit.right <= content.right + 1 && edit.top >= content.top && edit.bottom <= content.bottom + 1;
    })()`),
    );
    await capture('document-reading-200-percent');
    await click('본문 편집');
    assert.equal(
      await js(
        "document.querySelector('textarea[name=document-markdown]').value",
      ),
      draft,
    );
    assert.ok(
      await js(`(() => {
      const page = document.querySelector('[data-workspace-route][data-active="true"]');
      return page.scrollWidth <= page.clientWidth + 1;
    })()`),
    );
    await capture('document-editing-200-percent');
    await click('취소');
  } finally {
    window.webContents.setZoomFactor(originalZoom);
    await js(
      'new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))',
    );
  }
  assert.equal(window.webContents.getZoomFactor(), originalZoom);
  console.log(
    'PASS actual 200% page zoom keeps the document summary above the body, reading/edit action reachable, page width contained and unsaved draft intact; original zoom restored',
  );
}
/** 직접 주소로 선택한 실제 판본의 비교가 표시될 때까지 기다립니다. */
async function selectRestore(fixture: RestoreFixture): Promise<void> {
  const query = new URLSearchParams({
    path: fixture.document,
    version: fixture.historyId,
    against: 'current',
  });
  await js(`location.hash=${JSON.stringify('#/document?' + query)}`);
  // 바뀌지 않은 줄은 접혀 그려지지 않으므로(시안 DH-05) 고른 판본의 비교 머리와 되돌리기 단추로 확인합니다.
  await until(
    `(() => { const v = document.querySelector('[aria-label="버전 변경 보기"]'); return !!v && /→ 현재/.test(v.innerText) && !!v.querySelector('button[data-version-restore]'); })()`,
  );
}
/** 복원은 새 전체 파일 저장이며 현재 파일과 선택한 원본 이력을 보존합니다. */
async function assertRestored(fixture: RestoreFixture): Promise<void> {
  await until("document.body.innerText.includes('버전 복원 완료')");
  await until(
    "document.querySelector('[aria-label=\"문서 본문\"]')?.innerText.includes('과거 버전의 합성 본문')",
  );
  const restored = await read(fixture.document);
  assert.equal(restored.content, fixture.original.content);
  assert.equal(restored.documentId, fixture.current.documentId);
  assert.deepEqual(restored.metadata, fixture.original.metadata);
  const history = await operation('documentVersions', {
    document: fixture.document,
    cursor: null,
    limit: 50,
  });
  const previous = history.items.find(
    (item: (typeof history.items)[number]): boolean =>
      item.revision === fixture.current.revision,
  );
  assert.ok(previous);
  for (const [historyId, content] of [
    [previous.history_id, fixture.current.content],
    [fixture.historyId, fixture.original.content],
  ]) {
    const historical = z.object({ content: z.string() }).parse(
      await operation('documentVersion', {
        document: fixture.document,
        history_id: historyId,
      }),
    );
    assert.equal(historical.content, content);
  }
}
/** 정상·미저장·실제 경쟁 쓰기를 독립 합성 문서로 검증합니다. */
async function verifyRestoration(): Promise<RestoreFixture> {
  const success = await restoreFixture('restore-success.md');
  await selectRestore(success);
  await js(
    "document.querySelector('button[data-version-restore]').scrollIntoView({block:'end'})",
  );
  await capture('restore-comparison-wide');
  window.setContentSize(480, 820);
  await js(
    "document.querySelector('button[data-version-restore]').scrollIntoView({block:'end'})",
  );
  await capture('restore-comparison-narrow');
  assert.ok(
    await js(
      'document.querySelector(\'[aria-label="버전 변경 보기"]\').scrollWidth <= document.querySelector(\'[aria-label="버전 변경 보기"]\').clientWidth + 1',
    ),
  );
  window.setContentSize(1440, 960);
  let requests = restorationRequests;
  await clickRestore();
  await assertRestored(success);
  assert.equal(restorationRequests, requests + 1);
  await capture('restore-success');
  console.log(
    'PASS restore success, stable document ID, historical metadata and exact before/selected whole-file histories retained; wide/480px comparison',
  );

  const dirty = await restoreFixture('restore-dirty.md');
  await js(`location.hash='#/document?path=${dirty.document}'`);
  await until(
    `document.querySelector('header h1')?.textContent.includes(${JSON.stringify(dirty.current.metadata?.title)}) && !!document.querySelector('[aria-label="문서 본문"]') && !!document.querySelector('[data-layout="reading"] header:has(h1[data-slot="title"])')`,
  );
  // 문서 정보는 본문 옆 패널이 아니라 제목 아래 문서 요약에 두고, 본문은 콘텐츠 영역의 폭을 모두 씁니다.
  assert.ok(
    await js(`(() => {
    const body = document.querySelector('[aria-label="문서 본문"]').getBoundingClientRect();
    const summary = document.querySelector('[data-layout="reading"] header:has(h1[data-slot="title"])').getBoundingClientRect();
    const area = document.querySelector('[data-layout="reading"]').getBoundingClientRect();
    return Math.abs(body.width - area.width) <= 1 && summary.bottom <= body.top && !document.querySelector('[data-layout="reading"] aside');
  })()`),
  );
  await capture('document-reading-wide');
  for (const width of [480, 320]) {
    window.setContentSize(width, 820);
    await js(
      'new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))',
    );
    assert.ok(
      await js(`(() => {
      const body = document.querySelector('[aria-label="문서 본문"]').getBoundingClientRect();
      const summary = document.querySelector('[data-layout="reading"] header:has(h1[data-slot="title"])').getBoundingClientRect();
      return summary.bottom <= body.top && summary.right <= innerWidth && document.documentElement.scrollWidth <= innerWidth;
    })()`),
    );
    await capture('document-reading-' + width);
  }
  window.setContentSize(1440, 960);
  await until('!!document.querySelector(\'[aria-label="문서 본문"]\')');
  await click('본문 편집');
  const draft =
    (dirty.current.body ?? dirty.current.content) + '미저장 초안 보존\n';
  await input('textarea[name=document-markdown]', draft);
  await click('취소');
  await verifyReadingZoom(draft);
  await selectRestore(dirty);
  requests = restorationRequests;
  assert.ok(
    await js(
      "[...document.querySelectorAll('button[data-version-restore]')].some(b=>b.disabled)",
    ),
  );
  assert.equal((await read(dirty.document)).content, dirty.current.content);
  // 버전 변경 보기에서는 편집을 잠그므로 현재 본문으로 돌아온 뒤 보관된 초안을 확인합니다.
  await click('현재 본문으로 돌아가기');
  await click('본문 편집');
  assert.equal(
    await js(
      "document.querySelector('textarea[name=document-markdown]').value",
    ),
    draft,
  );
  assert.equal(restorationRequests, requests);
  console.log(
    'PASS unsaved draft blocks restoration without discarding draft or writing history',
  );

  const conflict = await restoreFixture('restore-conflict.md');
  await selectRestore(conflict);
  await operation('saveDocument', {
    document: conflict.document,
    content: conflict.current.content + '다른 클라이언트가 먼저 저장한 본문\n',
    expected_revision: conflict.current.revision,
  });
  const remote = await read(conflict.document);
  requests = restorationRequests;
  await clickRestore();
  await until(
    "document.body.innerText.includes('복원 전에 본문이 변경되었습니다')",
  );
  assert.equal((await read(conflict.document)).content, remote.content);
  assert.equal(restorationRequests, requests + 1);
  await click('현재 본문 다시 확인');
  await until(
    "!document.body.innerText.includes('복원 전에 본문이 변경되었습니다')",
  );
  await selectRestore(conflict);
  await until(
    "document.querySelector('[aria-label=\"버전 변경 보기\"]')?.innerText.includes('다른 클라이언트가 먼저 저장한 본문')",
  );
  assert.equal(restorationRequests, requests + 1);
  assert.equal((await read(conflict.document)).content, remote.content);
  await capture('restore-conflict-recompare');
  await clickRestore();
  await assertRestored({ ...conflict, current: remote });
  assert.equal(restorationRequests, requests + 2);
  console.log(
    'PASS actual CAS conflict, read-only refresh/recomparison, explicit restoration retry and concurrent whole-file history retained',
  );
  return success;
}
/** 격리 정책에서 시험 계정만 읽기 전용으로 바꾸고 재로그인한 실제 권한을 확인합니다. */
async function verifyReadOnlyRestore(fixture: RestoreFixture): Promise<void> {
  await js("location.hash='#/settings'");
  await click('로그아웃');
  await until("!!document.querySelector('#account-title')");
  const config = join(root, 'server/.local/tenancy/access.json');
  const policy = z
    .object({
      users: z.record(
        z.string(),
        z
          .object({
            display_name: z.string(),
            memberships: z.record(
              z.string(),
              z
                .object({
                  permissions: z.array(z.string()),
                })
                .loose(),
            ),
          })
          .loose(),
      ),
    })
    .loose()
    .parse(JSON.parse(await readFile(config, 'utf8')));
  const account = Object.values(policy.users).find(
    (user: (typeof policy.users)[string]): boolean =>
      user.display_name === '별도 탐색 사용자',
  );
  assert.ok(account);
  for (const membership of Object.values(account.memberships))
    membership.permissions = ['read'];
  await writeFile(config, JSON.stringify(policy) + '\n', { mode: 0o600 });
  // 로그아웃한 계정은 기억된 계정 카드로 남으므로 이름을 다시 입력하지 않고 로그인합니다.
  await until(
    `document.body.innerText.includes('별도 탐색 사용자') && !!document.querySelector('button[type=submit]:enabled')`,
  );
  await click('로그인');
  await until('!!document.querySelector(\'a[href="#/documents"]\')');
  const before = await read(fixture.document);
  const requests = restorationRequests;
  await selectRestore(fixture);
  // 비활성 단추 옆에는 문구를 두지 않으므로 이유는 단추의 title로 확인합니다.
  await until(
    "[...document.querySelectorAll('button[data-version-restore]')].some(b=>b.disabled && b.title==='읽기 전용 권한에서는 버전을 복원할 수 없습니다.')",
  );
  assert.ok(
    await js(
      "[...document.querySelectorAll('button[data-version-restore]')].some(b=>b.disabled)",
    ),
  );
  assert.equal((await read(fixture.document)).content, before.content);
  assert.equal(restorationRequests, requests);
  await capture('restore-readonly');
  console.log(
    'PASS actual read-only account blocks historical restoration with no write',
  );
}
/** 실제 등록 세션과 편집 화면을 메모리 응답으로 검증합니다. */
async function verifyDocumentDrafts(): Promise<void> {
  await js(`(() => {
    const f = window.__registrationFixture;
    const { connectionId, access, item } = f.registered;
    f.connectionGateway.getState = async () => ({ ok: true, data: {
      ...f.scope, status: 'connected', selection: {tenant: access.tenant, profile: access.profileId},
      workspaces: [{id: access.tenant, permissions: ['read','write','source_write','ontology_write'], profiles: [{id: access.profileId}]}],
    }});
    f.original = { connectionId, access, document: 'guide.md', revision: 'a'.repeat(64), content: '원문' };
    f.current = { ...f.original, revision: 'b'.repeat(64), documentId: '1'.repeat(32),
      metadata: {title:'안내', tags:['처음'], source:{id:item.sourceId}},
      content: '---\\ntitle: "안내"\\ntags: ["처음"]\\n---\\n첫 수정', body:'첫 수정' };
    f.missing = {ok:false, error:{code:'not_found'}};
    f.documentsGateway.content = async ({document}) => document === 'guide.md' ? {ok:true,data:f.current} : f.missing;
    f.sourcesGateway.versions = async () => ({ok:true,data:{
      ...f.registered, ...item, currentVersion:item.sourceVersion, versions:[{sourceVersion:item.sourceVersion}],
    }});
    f.uploads = [];
    f.sourcesGateway.register = async request => {
      f.uploads.push(request);
      return {ok:true, data:{...f.registered, requestId:request.requestId,
        item:{...item, sourceId:request.target?.sourceId ?? request.fileId, sourceVersion:request.fileId}}};
    };
    f.choose = async names => {
      f.sourcesGateway.chooseFile = async () => ({ok:true, files:names.map((filename,i) =>
        ({filename,fileId:String(i+1).repeat(32),sizeBytes:20,format:'md'}))});
      f.files = f.batch();
      await f.files.choose();
    };
    f.targets = () => f.files.getSnapshot().completed.map(row => row.draft.targetDocument);
    f.writes = [];
    f.workspaceGateway.execute = async ({input}) => {
      f.writes.push(input);
      if (f.conflict) return {ok:false,error:{code:'conflict',status:409}};
      return {ok:true,data:{data:{document:input.document, revision:'b'.repeat(64),
        changed:true, history_id:'old', cleanup_failures:[], retry_policy:'read_and_reconcile'}}};
    };
  })()`);

  // 새 판본도 빈 Wiki 경로를 쓰고 원본 교체 기준은 유지합니다.
  assert.deepEqual(
    await js(`(async f => {
    await f.choose(['guide.md']);
    await f.files.submitAll();
    return [f.targets(), f.uploads[0].target];
  })(window.__registrationFixture)`),
    [
      ['guide-2.md'],
      {
        sourceId: 'b'.repeat(32),
        expectedRegistrationRevision: 'e'.repeat(64),
      },
    ],
  );

  assert.deepEqual(
    await js(`(async f => {
    const read = f.documentsGateway.content;
    f.documentsGateway.content = async () => ({ok:true,data:f.current});
    await f.choose(['guide.md']);
    await f.files.submitAll();
    f.documentsGateway.content = read;
    return [f.files.ready(), f.uploads.length];
  })(window.__registrationFixture)`),
    [false, 1],
  );

  // 선택을 바꿔도 같은 묶음의 두 원본이 같은 Wiki를 예약할 수 없습니다.
  assert.deepEqual(
    await js(`(async f => {
    await f.choose(['guide.md','guide.txt']);
    f.files.setChoice('1'.repeat(32), 'rename');
    await f.files.submitAll();
    return f.targets();
  })(window.__registrationFixture)`),
    ['guide-2.md', 'guide-3.md'],
  );

  // 실패한 파일을 다시 올릴 때는 먼저 완료된 행의 번호가 계속 예약됩니다.
  assert.deepEqual(
    await js(`(async f => {
    const register = f.sourcesGateway.register;
    const second = '2'.repeat(32);
    f.sourcesGateway.register = async request => request.fileId === second
      ? {ok:false,error:{code:'unavailable',message:'등록 실패'}}
      : register(request);
    await f.choose(['guide.md','guide.txt']);
    await f.files.submitAll();
    f.sourcesGateway.register = register;
    const before = f.targets();
    await f.files.retry(second);
    return [before, f.targets()];
  })(window.__registrationFixture)`),
    [['guide-2.md'], ['guide-2.md', 'guide-3.md']],
  );

  // 기본 이름과 번호 경로를 각각 기다리는 동안에는 수정할 수 없습니다.
  await js(`(f => {
    f.read = f.documentsGateway.content;
    f.documentsGateway.content = ({document}) => new Promise(done => {
      f.lookup = document;
      f.release = () => done(f.read({document}));
    });
    f.paste();
  })(window.__registrationFixture)`);
  await input('#import-title', 'guide');
  await input('#import-content', '등록할 본문');
  await click('문서 등록');
  for (const name of ['guide.md', 'guide-2.md']) {
    await until(`window.__registrationFixture.lookup === '${name}'`);
    assert.equal(
      await js(
        "document.querySelectorAll('#import-title:disabled,#import-content:disabled').length",
      ),
      2,
    );
    await js('window.__registrationFixture.release()');
  }
  await until("document.body.innerText.includes('번호를 붙여 등록')");
  await js(
    '(f => { f.documentsGateway.content = f.read; })(window.__registrationFixture)',
  );

  // 헤더 없는 파일을 두 번 저장할 때 두 번째 요청은 서버가 만든 헤더와 판본을 함께 사용합니다.
  await js(
    'window.__registrationFixture.edit(window.__registrationFixture.original)',
  );
  for (const body of ['첫 수정', '두 번째 수정']) {
    await input('textarea[name=document-markdown]', body);
    await click('변경 확인');
    await click('저장');
    await until(
      "document.querySelector('output')?.textContent === 'b'.repeat(64)",
    );
  }
  assert.equal(
    await js('window.__registrationFixture.writes[1].expected_revision'),
    'b'.repeat(64),
  );
  assert.equal(
    await js('window.__registrationFixture.writes[1].content'),
    '---\ntitle: "안내"\ntags: ["처음"]\n---\n두 번째 수정',
  );

  // 저장 직후 조회 실패와 후속 변경 모두 영수증을 유지하며 재저장을 막습니다.
  for (const newer of [false, true]) {
    const path = newer ? 'newer.md' : 'retry.md';
    await js(`(f => {
      const document = '${path}';
      f.edit({...f.original, document});
      f.documentsGateway.content = async () => ${newer}
        ? {ok:true,data:{...f.current,document,revision:'c'.repeat(64)}}
        : {ok:false,error:{code:'read_failed',message:'조회 실패'}};
    })(window.__registrationFixture)`);
    await until(
      `document.querySelector('output')?.dataset.document === '${path}'`,
    );
    await input('textarea[name=document-markdown]', '첫 수정');
    await click('변경 확인');
    await click('저장');
    await until(
      "document.querySelector('output')?.textContent === 'b'.repeat(64)",
    );
    assert.equal(
      await js("!!document.querySelector('textarea[name=document-markdown]')"),
      false,
    );
    if (newer)
      await until(
        "!!document.querySelector('textarea[name=reconciled-document]')",
      );
    else {
      await js(
        `(f => { f.documentsGateway.content = async () => ({ok:true,data:{...f.current,document:'retry.md'}}); })(window.__registrationFixture)`,
      );
      await click('최신 내용과 비교');
      await until(
        "document.querySelector('textarea[name=document-markdown]')?.value === '첫 수정'",
      );
    }
  }

  // 충돌 전의 헤더 없는 초안을 최신 문서의 헤더로 해석하지 않습니다.
  await js(`(f => {
    f.conflict = true;
    f.edit({...f.original, document:'merge.md'});
    f.documentsGateway.content = async () => ({ok:true,data:{...f.current,document:'merge.md'}});
  })(window.__registrationFixture)`);
  await until(
    `document.querySelector('output')?.dataset.document === 'merge.md'`,
  );
  await input('textarea[name=document-markdown]', '보존할 초안');
  await click('변경 확인');
  await click('저장');
  await click('최신 내용과 비교');
  await click('검토한 본문으로 비교 계속');
  assert.equal(
    await js(
      "document.querySelector('details')?.textContent.includes('보존할 초안')",
    ),
    true,
  );

  // 포커스 갱신으로 같은 편집기에 새 props가 와도 원래 본문과 판본을 묶어 보냅니다.
  await js(
    `(f => {
      f.conflict = true;
      f.info({...f.current, metadata:{...f.current.metadata,tags:['서울, 부산']},
        content:f.current.content.replace('처음','서울, 부산')});
    })(window.__registrationFixture)`,
  );
  await input('input[name=title]', '내 제목');
  assert.equal(
    await js('!!document.querySelector("button[aria-label=\'태그 서울, 부산 삭제\']")'),
    true,
  );
  await js(`(f => f.info({...f.current,revision:'c'.repeat(64),
    content:f.current.content.replace('첫 수정','동료 수정'),metadata:{title:'안내',tags:['동료']}}))(window.__registrationFixture)`);
  await js(
    'new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))',
  );
  await click('저장');
  await until("document.body.innerText.includes('그사이 문서가 바뀌었습니다')");
  const sent = z
    .object({ expected_revision: z.string(), content: z.string() })
    .parse(await js('window.__registrationFixture.writes.at(-1)'));
  assert.equal(sent.expected_revision, 'b'.repeat(64));
  assert.ok(sent.content.includes('tags: ["서울, 부산"]'));
  assert.match(sent.content, /내 제목[\s\S]*첫 수정$/);
  assert.equal(
    await js("document.querySelector('input[name=title]').value"),
    '내 제목',
  );
}

/** 파일 등록에서 돌아와 고친 본문은 이전 이름 조회의 성공·충돌 응답과 무관합니다. */
async function verifyPasteReturn(): Promise<void> {
  await js(`(f => {
    f.uploads = [];
    f.sourcesGateway.register = async request => {
      f.uploads.push(request.content);
      return {ok:false,error:{code:'unavailable',message:'등록 실패'}};
    };
    f.registration();
  })(window.__registrationFixture)`);
  await click('글 붙여넣기');
  for (const numbered of [false, true]) {
    await js(`(f => {
      f.releaseName = null;
      f.documentsGateway.content = async ({document}) => {
        if (${numbered} && document === 'guide.md') return {ok:true,data:f.current};
        await new Promise(done => { f.releaseName = done; });
        return f.missing;
      };
    })(window.__registrationFixture)`);
    await input('#import-title', 'guide');
    await input('#import-content', '이전 초안');
    await click('문서 등록');
    await until('!!window.__registrationFixture.releaseName');
    await click('파일로 등록');
    await click('글 붙여넣기');
    await input('#import-content', '새 초안');
    await js('window.__registrationFixture.releaseName()');
    await click('파일로 등록');
    await click('글 붙여넣기');
    assert.equal(await js("document.querySelector('#import-content').value"), '새 초안');
    assert.deepEqual(await js('window.__registrationFixture.uploads'), []);
    assert.equal(await js("document.body.innerText.includes('번호를 붙여 등록')"), false);
  }
  await js('(f => { f.documentsGateway.content = async () => f.missing; })(window.__registrationFixture)');
  await click('문서 등록');
  assert.deepEqual(await js('window.__registrationFixture.uploads'), ['새 초안']);
  await click('파일로 등록');
}

/** 시작 전 중복 확인이 주기 조회보다 늦게 끝나도 한 번만 시작합니다. */
async function verifyAnalysisPolling(): Promise<void> {
  await js(`(f => {
    const interval = window.setInterval;
    window.setInterval = (callback, ms, ...args) => {
      if (ms !== 4000) return interval(callback, ms, ...args);
      f.poll = callback;
      window.setInterval = interval;
      return 0;
    };
    f.reads = f.starts = 0;
    f.documentTasksGateway.list = async () => ({ok:true,
      data:{items:[],scope:'this_device',cleanupWarningCount:0}});
    f.analysisGateway.list = async () => {
      if (++f.reads === 2) await new Promise(done => { f.releaseRead = done; });
      return {ok:true,data:{items:[],nextCursor:null,complete:true,truncated:false,
        skippedCount:0,requiresRefresh:false}};
    };
    f.analysis({inFlight:()=>false, start:async () => {
      f.starts++;
      return {ok:true,message:''};
    }});
  })(window.__registrationFixture)`);
  await click('분석 시작');
  await until('!!window.__registrationFixture.poll');
  await js('window.__registrationFixture.poll()');
  await until('window.__registrationFixture.reads === 3');
  await js('window.__registrationFixture.releaseRead()');
  await until("!!document.querySelector('button:enabled')");
  assert.equal(await js('window.__registrationFixture.starts'), 1);

  // 같은 대기 중이라도 연결 범위가 사라지면 시작하지 않습니다.
  await js('(f => { f.reads = 1; f.releaseRead = null; })(window.__registrationFixture)');
  await click('분석 시작');
  await until('!!window.__registrationFixture.releaseRead');
  await js("window.dispatchEvent(new Event('wiki-connection-changed'))");
  await js('window.__registrationFixture.releaseRead()');
  assert.equal(await js('window.__registrationFixture.starts'), 1);
}

/** 업로드 직후 연결 확인이 실패해도 원래 요청의 영수증만 다시 조회합니다. */
async function verifyBatchRecovery(): Promise<void> {
  await js(`(f => {
    const connected = f.connectionGateway.getState;
    f.uploads = [];
    f.receipts = [];
    f.documentsGateway.content = async () => f.missing;
    f.sourcesGateway.chooseFile = async () => ({ok:true,files:['가','나'].map((name,i) =>
      ({filename:name+'.md',fileId:String(i+3).repeat(32),sizeBytes:20,format:'md'}))});
    f.sourcesGateway.register = async request => {
      f.uploads.push(request.requestId);
      f.connectionGateway.getState = async () => {
        f.connectionGateway.getState = connected;
        return {ok:false,error:{message:'일시 오류'}};
      };
      return {ok:true,data:{...f.registered,requestId:request.requestId}};
    };
    f.sourcesGateway.receipt = async ({requestId}) => {
      f.receipts.push(requestId);
      return {ok:true,data:{...f.registered,requestId}};
    };
    f.registration();
  })(window.__registrationFixture)`);
  await until('!!document.querySelector("[data-slot=dropzone]")');
  await js('document.querySelector("[data-slot=dropzone]").click()');
  await click('2개 등록');
  await click('현재 연결 확인');
  await click('결과 확인');
  await until("document.body.innerText.includes('등록함')");
  const uploads = await js('window.__registrationFixture.uploads');
  assert.equal(await js('window.__registrationFixture.uploads.length'), 1);
  assert.deepEqual(await js('window.__registrationFixture.receipts'), uploads);
}

/** 앞 변환의 취소와 변환기 정리가 끝난 뒤 다음 파일만 시작합니다. */
async function verifyBatchConversion(): Promise<void> {
  await js(`(async f => {
    const api = f.importProcessingApi;
    f.originalApi = {...api};
    const template = (await api.createTask()).data;
    const tasks = new Map();
    api.createTask = async (_, {item}, targetDocument) => {
      const task = {...template, taskId:item.sourceId, item, source:item, targetDocument};
      tasks.set(task.taskId, task);
      return {ok:true,data:task};
    };
    f.uploads = [];
    f.starts = [];
    f.sourcesGateway.chooseFile = async () => ({ok:true,files:['가','나'].map((name,i) =>
      ({filename:name+'.pdf',fileId:String(i+7).repeat(32),sizeBytes:20,format:'pdf'}))});
    f.sourcesGateway.register = async ({fileId,requestId}) => {
      f.uploads.push(fileId);
      return {ok:true,data:{...f.registered,requestId,
        item:{...f.registered.item,format:'pdf',sourceId:fileId}}};
    };
    api.conversionRead = async () => ({ok:true,data:null});
    api.conversionStart = async (_,source) => {
      f.starts.push(source.sourceId);
      if (f.starts.length === 2)
        return {ok:false,error:{code:'conversion_busy',message:'변환기 정리 중'}};
      if (f.starts.length > 2)
        return {ok:false,error:{code:'outcome_unknown',message:'응답 유실'}};
      f.run = {source,requestId:'a'.repeat(32),state:'running',receiptState:'pending'};
      return {ok:true,data:f.run};
    };
    api.conversionCancel = async () => ({ok:true,data:{...f.run,state:'cancelling'}});
    api.readTask = async (_,taskId) => ({ok:true,data:{
      task:tasks.get(taskId),analysis:null,errors:[],
      conversion:{...f.run,state:'cancelled',receiptState:'not_submitted'},
    }});
    const batch = f.batch();
    await batch.choose();
    await batch.submitAll();
    f.sessions = batch.getSnapshot().completed.map(({completed,draft}) =>
      f.importProcessingSession(f.scope,completed,draft));
  })(window.__registrationFixture)`);
  try {
    await until('window.__registrationFixture.starts.length > 0');
    await js('window.__registrationFixture.sessions[0].stopConversion()');
    assert.equal(await js('window.__registrationFixture.starts.length'), 1);
    await js('window.__registrationFixture.sessions[0].refresh()');
    await until(
      "window.__registrationFixture.sessions[1].getSnapshot().phase === 'conversion_unconfirmed'",
    );
    const first = '7'.repeat(32);
    const second = '8'.repeat(32);
    assert.deepEqual(await js('window.__registrationFixture.uploads'), [first, second]);
    assert.deepEqual(await js('window.__registrationFixture.starts'), [
      first,
      second,
      second,
    ]);
  } finally {
    await js('(f => { Object.assign(f.importProcessingApi,f.originalApi); })(window.__registrationFixture)');
  }
}

/** 본문 재조회 성공·실패 모두 문서 정보 저장 영수증의 경고를 보존합니다. */
async function verifyInfoReceipt(): Promise<void> {
  for (const failed of [false, true]) {
    await js(`(f => {
      const document = 'info-${failed}.md';
      let current = {...f.current, document};
      f.writes = [];
      f.documentsGateway.content = async () => ${failed} && f.writes.length
        ? {ok:false,error:{code:'read_failed',message:'저장 뒤 조회 실패'}}
        : {ok:true,data:current};
      f.workspaceGateway.execute = async ({operation,input}) => {
        if (operation !== 'saveDocument') return f.missing;
        f.writes.push(input);
        current = {...current, content:input.content, revision:'c'.repeat(64),
          metadata:{...current.metadata,title:'새 제목'}};
        return {ok:true,data:{data:{document, revision:current.revision, changed:true,
          history_id:'old', cleanup_failures:[{}], audit_status:'pending_reconcile',
          retry_policy:'read_and_reconcile'}}};
      };
      f.manage(document);
    })(window.__registrationFixture)`);
    await click('제목·태그·설명 고치기');
    await input('input[name=title]', '새 제목');
    await click('저장');
    await until("!document.querySelector('input[name=title]')");
    await until(failed
      ? "document.body.innerText.includes('저장 뒤 조회 실패')"
      : "document.querySelector('h1')?.textContent === '새 제목'");
    assert.equal(await js('window.__registrationFixture.writes.length'), 1);
    assert.equal(await js("document.body.innerText.includes('임시 파일 정리 경고 1개')"), true);
    assert.equal(await js("document.body.innerText.includes('작성 기록은 확인 대기 중')"), true);
  }
}

/** 앞 페이지에서 빠진 이력이 있으면 마지막 페이지가 완전해도 선후 관계를 추정하지 않습니다. */
async function verifyPartialHistory(): Promise<void> {
  await js(`(f => {
    const document = 'history.md';
    const current = {...f.current,document};
    f.documentsGateway.content = async () => ({ok:true,data:current});
    f.versions = [];
    const item = history_id => ({history_id,revision:'d'.repeat(64),size_bytes:1,
      archived_at:'2026-11-01T00:00:00Z',author:null,reason:null});
    f.workspaceGateway.execute = async ({operation,input}) => {
      const ok = data => ({ok:true,data:{data}});
      if (operation === 'documentVersions') return ok({
        document,current,catalog_revision:'e'.repeat(64),truncated:false,requires_refresh:false,
        items:[item(input.cursor ? 'B' : 'D')],next_cursor:input.cursor ? null : 'next',
        complete:!!input.cursor,skipped:input.cursor ? [] : [{history_id:'C',code:'read_failed'}]});
      if (operation !== 'documentVersion') return f.missing;
      f.versions.push(input.history_id);
      return ok({...item(input.history_id),document,content:input.history_id});
    };
    f.manage(document);
  })(window.__registrationFixture)`);
  await click('이전 버전 더 보기');
  await until('document.querySelectorAll("aside ul[aria-label=버전] li").length === 3');
  assert.equal(await js('/버전 [0-9]|처음 등록/.test(document.body.innerText)'), false);
  await click('비교');
  await until("document.body.innerText.includes('바로 앞 버전을 확인하지 못해')");
  assert.deepEqual(await js('window.__registrationFixture.versions'), ['D']);
}

/** 같은 문서 판본에서 권한·검토 결과와 화면 활성 상태를 독립적으로 바꿉니다. */
async function openReader(
  path: string,
  search: string = '',
  options: { writable?: boolean; extract?: boolean; unavailable?: boolean; heading?: string } = {},
): Promise<void> {
  await js(`(f => {
    const {connectionId, access} = f.registered;
    const document = ${JSON.stringify(path)};
    const permissions = ${!!options.writable} ? ['read','write'] : ['read'];
    if (${!!options.extract}) permissions.push('ontology_write');
    f.connectionGateway.getState = async () => ({ok:true,data:{
      ...f.scope,status:'connected',selection:{tenant:access.tenant,profile:access.profileId},
      workspaces:[{id:access.tenant,permissions}],
    }});
    const body = '# ' + ${JSON.stringify(options.heading ?? '긴급 복구 절차')} + '\\n본문';
    const current = {connectionId,access,document,documentId:'1'.repeat(32),revision:'b'.repeat(64),
      metadata:{title:'운영 가이드',tags:['처음'],description:'기존 설명'},
      content:'---\\ntitle: "운영 가이드"\\ntags: ["처음"]\\ndescription: "기존 설명"\\n---\\n'+body,body};
    f.reader = current;
    f.documentsGateway.content = async () => ({ok:true,data:f.reader});
    f.writes = [];
    const item = {history_id:'A',revision:'a'.repeat(64),size_bytes:12,
      archived_at:'2026-12-10T06:00:00Z',author:null,reason:'첫 저장'};
    f.workspaceGateway.execute = async ({operation,input}) => {
      const ok = data => ({ok:true,data:{data}});
      if (operation === 'documentVersions') return ok({
        document,current:f.reader,catalog_revision:'e'.repeat(64),truncated:false,requires_refresh:false,
        items:[item],next_cursor:null,complete:true,skipped:[]});
      if (operation === 'documentVersion') return ok({...item,document,content:'과거 본문'});
      f.writes.push(input);
      return {ok:false,error:{code:'conflict',status:409}};
    };
    f.decision = 'unreviewed';
    const failures = ${!!options.unavailable} ? [
      {ok:false,error:{code:'read_failed'}},
      {ok:true,data:{sourceRevision:'a'.repeat(64)}},
    ] : [];
    f.knowledgeGateway.read = async () => failures.shift() ?? {ok:true,data:{
      sourceRevision:f.reader.revision,
      machineGraph:{status:'ready',entities:[{id:'a',label:'가'},{id:'b',label:'나'}]},
      claims:[{claim_id:'c',collection:'relation_candidates',decision:f.decision,
        reviewed_value:{subject:'a',object:'b',predicate:'연결'}}],
    }};
    f.showReader = active => f.manage(document, ${JSON.stringify(search)}, active);
    f.showReader(true);
  })(window.__registrationFixture)`);
  await until(
    "document.querySelector('header h1')?.textContent === '운영 가이드'",
  );
}

/** 같은 판본 재조회로 저장자와 수정 시각을 갱신하고 저장 경고를 보존합니다. */
async function verifyBodyAuthorship(): Promise<void> {
  await openReader('author.md', '?panel=info', { writable: true });
  await js(`(f => {
    const author = (display_name, recorded_at) => ({status:'recorded',created:null,
      updated:{actor:{display_name},recorded_at,origin:'human'}});
    f.reader = {...f.reader, revision:'c'.repeat(64),
      authorship:author('Alice','2026-01-02T10:10:00')};
    window.dispatchEvent(new Event('focus'));
    const execute = f.workspaceGateway.execute;
    f.workspaceGateway.execute = async request => {
      if (request.operation !== 'saveDocument') return execute(request);
      const {document,content} = request.input;
      f.reader = {...f.reader, content, body:'새 본문', revision:'d'.repeat(64),
        authorship:author('Bob','2026-03-04T11:20:00')};
      f.documentsGateway.content = async () => {
        await new Promise(done => { f.releaseBody = done; });
        return {ok:true,data:f.reader};
      };
      return {ok:true,data:{data:{document,revision:f.reader.revision,changed:true,
        history_id:'old',cleanup_failures:[{}],retry_policy:'read_and_reconcile'}}};
    };
  })(window.__registrationFixture)`);
  await until("document.body.innerText.includes('Alice')");
  await click('본문 편집');
  await input('textarea[name=document-markdown]', '새 본문');
  await click('변경 확인');
  await click('저장');
  await until("document.body.innerText.includes('본문 저장 완료') && !!window.__registrationFixture.releaseBody");
  assert.equal(await js("document.body.innerText.includes('Alice')"), false);
  await js('window.__registrationFixture.releaseBody()');
  await until("document.body.innerText.includes('Bob')");
  for (const selector of ['header', 'aside li[aria-current=true]'])
    assert.equal(await js(`document.querySelector('${selector}').innerText.includes('2026.03.04 11:20')`), true);
  assert.equal(await js("document.body.innerText.includes('임시 파일 정리 경고 1개')"), true);
}

/** 준비와 실행은 실제 화면에서 요청하고 서버 응답만 대체합니다. */
async function openExtraction(path: string): Promise<void> {
  await openReader(path, '', { writable: true, extract: true });
  await js(`(f => {
    f.preparations = [];
    f.knowledgeGateway.read = async () => ({ok:true,data:{
      ...f.reader,sourceRevision:f.reader.revision,stateRevision:'1'.repeat(64),
      machineGraph:{status:'missing',entities:[]},claims:[]}});
    f.analysisProposalsGateway.execute = async ({operation,input}) => {
      if (operation === 'read') return f.recovered;
      f.preparations.push(input.expected_source_revision);
      const {tenant,userId} = f.scope;
      const hash = await crypto.subtle.digest('SHA-256',
        new TextEncoder().encode([tenant,userId,input.request_id].join(':')));
      const proposal_id = [...new Uint8Array(hash)].slice(0,16)
        .map(n => n.toString(16).padStart(2,'0')).join('');
      f.proposal = {proposal_id,state_revision:'2'.repeat(64),basis_status:'current',
        basis:{target_document:input.document,documents:[{document:input.document,
          source:{revision:input.expected_source_revision}}]},candidate_ref:null};
      if (f.losePreparation) throw new Error('응답 유실');
      return {ok:true,data:f.proposal};
    };
    f.losePreparation = false;
    f.proposalExecutionGateway.start = async ({proposalId,requestId}) => ({ok:true,data:{
      proposalId,executionId:requestId,local:{status:'exited',phase:'종료'},
      server:{state:f.outcome}}});
    window.dispatchEvent(new Event('wiki-data-changed'));
  })(window.__registrationFixture)`);
  await until("document.body.innerText.includes('관계 추출 필요')");
}

/** 실패·다른 요청은 잠금을 유지하고 원래 요청과 변경된 본문을 확인한 뒤에만 새 준비를 허용합니다. */
async function verifyObsoleteExtraction(): Promise<void> {
  await openExtraction('obsolete.md');
  await js('window.__registrationFixture.losePreparation = true');
  await click('관계 추출');
  await until("document.body.innerText.includes('결과 확인')");
  // 원문 판본이 그대로면 기준을 확인할 수 없다는 응답만으로 잠금을 풀지 않습니다.
  await js(`(f => {
    f.recovered = {ok:true,data:{...f.proposal,basis_status:'changed_or_unavailable'}};
  })(window.__registrationFixture)`);
  await click('결과 확인');
  await js(`(f => {
    f.reader = {...f.reader,revision:'c'.repeat(64), metadata:{title:'수정한 문서'}};
    f.recovered = {ok:false,error:{code:'read_failed',message:'조회 실패'}};
    window.dispatchEvent(new Event('focus'));
  })(window.__registrationFixture)`);
  await until("document.querySelector('h1').textContent === '수정한 문서'");
  await click('결과 확인');
  await js(`(f => {
    f.recovered = {ok:true,data:{...f.proposal,basis_status:'changed_or_unavailable',proposal_id:'0'.repeat(32)}};
  })(window.__registrationFixture)`);
  await click('결과 확인');
  await js(`(f => {
    f.recovered.data.proposal_id = f.proposal.proposal_id;
    f.losePreparation = false;
    f.outcome = 'candidate_ready';
  })(window.__registrationFixture)`);
  await click('결과 확인');
  assert.deepEqual(await js('window.__registrationFixture.preparations'), ['b'.repeat(64)]);
  await click('관계 추출');
  await until("document.body.innerText.includes('결과 비교·반영')");
  assert.deepEqual(await js('window.__registrationFixture.preparations'), ['b'.repeat(64), 'c'.repeat(64)]);
}

/** 프로세스가 정상 종료돼도 취소한 실행에는 비교할 결과가 없습니다. */
async function verifyCancelledExtraction(): Promise<void> {
  await openExtraction('cancelled.md');
  await js("window.__registrationFixture.outcome = 'cancelled'");
  await click('관계 추출');
  await until("document.body.innerText.includes('관계 추출을 취소했습니다')");
  assert.doesNotMatch(String(await js('document.body.innerText')), /관계 추출을 마쳤습니다|결과 비교·반영/);
  await js(`(f => {
    f.outcome = 'ready';
    f.proposalExecutionGateway.read = async ({proposalId,executionId}) => ({ok:true,data:{
      proposalId,executionId,local:{status:'exited',phase:'cancelled'},
      server:{state:'cancelled',candidate_ref:null}}});
  })(window.__registrationFixture)`);
  await click('관계 추출');
  await until("document.body.innerText.includes('결과 미확인')");
  assert.doesNotMatch(String(await js('document.body.innerText')), /관계 추출을 마쳤습니다|결과 비교·반영/);
  await click('결과 확인');
  await until("document.body.innerText.includes('관계 추출을 취소했습니다')");
  assert.doesNotMatch(String(await js('document.body.innerText')), /관계 추출을 마쳤습니다|결과 비교·반영/);
}

/** 보관 시각만 있는 과거 버전을 저장 시각으로 표시하지 않습니다. */
async function verifyArchiveTime(): Promise<void> {
  await openReader('archive.md', '?panel=info');
  await click('비교');
  await until(
    '!!document.querySelector("[aria-label=\'버전 변경 보기\'] summary")',
  );
  await js(
    'document.querySelector("[aria-label=\'버전 변경 보기\'] summary").click()',
  );
  const details = await js(
    'document.querySelector("[aria-label=\'버전 변경 보기\'] details").innerText',
  );
  assert.match(String(details), /보관 시각 2026\.12\.\d+ \d+:\d+/);
  assert.match(String(details), /원래 저장 시각 확인 불가/);
  assert.doesNotMatch(String(details), /에 저장됨/);
}

/** 읽기 전용으로도 목록에서 비교에 진입하고 복원·수정은 막습니다. */
async function verifyReaderVersions(): Promise<void> {
  await openReader('readonly.md');
  await click('문서 정보');
  await click('비교');
  await until("document.body.innerText.includes('과거 본문')");
  assert.equal(
    await js("document.querySelector('[data-version-restore]').disabled"),
    true,
  );
  assert.equal(
    await js("document.body.innerText.includes('제목·태그·설명 고치기')"),
    false,
  );
}

/** 다른 첫 제목과 그 안의 근거는 실제 표시 영역이 있어야 합니다. */
async function verifyHeadingEvidence(): Promise<void> {
  const evidence = '?evidence=1&startLine=6&sourceRevision=' + 'b'.repeat(64);
  const target =
    "document.querySelector('article h1 [data-evidence-target]')?.textContent";
  await openReader('heading.md', evidence);
  await until("document.body.innerText.includes('선택한 근거의 원문 위치')");
  assert.equal(await js(target), '긴급 복구 절차');
  const duplicate = { heading: '운영 가이드' };
  await openReader('duplicate.md', '', duplicate);
  await until("document.querySelector('article')?.innerText.trim() === '본문'");
  await openReader('cited-duplicate.md', evidence, duplicate);
  await until("document.body.innerText.includes('선택한 근거의 원문 위치')");
  assert.equal(await js(target), duplicate.heading);
}

/** 본문 판본이 같아도 보관한 화면에 복귀하면 검토 판단을 다시 읽습니다. */
async function verifyRelationReturn(): Promise<void> {
  await openReader('decision.md', '?view=relations');
  await until("document.body.innerText.includes('판단 대기 1')");
  await js('window.__registrationFixture.showReader(false)');
  await js(
    'new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))',
  );
  await js(
    "(f => { f.decision = 'accept'; f.showReader(true); })(window.__registrationFixture)",
  );
  await until(
    "document.body.innerText.includes('판단 대기 0') && document.body.innerText.includes('승인')",
  );
  // 이전 조회가 나중에 끝나도 최신 판단을 덮어쓰지 않습니다.
  await js(`(f => {
    const read = f.knowledgeGateway.read;
    f.knowledgeGateway.read = async () => {
      f.knowledgeGateway.read = read;
      const previous = await read();
      await new Promise(done => { f.releaseDecision = done; });
      return previous;
    };
    window.dispatchEvent(new Event('wiki-data-changed'));
  })(window.__registrationFixture)`);
  await until('!!window.__registrationFixture.releaseDecision');
  await js(`(f => {
    f.decision = 'reject';
    window.dispatchEvent(new Event('wiki-data-changed'));
  })(window.__registrationFixture)`);
  await until("document.body.innerText.includes('반려')");
  await js('window.__registrationFixture.releaseDecision()');
  await js(
    'new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))',
  );
  assert.equal(await js("document.body.innerText.includes('반려')"), true);
}

/** 실패와 판본 불일치는 빈 결과가 아니며 다시 읽을 때 쓰기를 보내지 않습니다. */
async function verifyUnknownRelations(): Promise<void> {
  await openReader('unknown.md', '?view=relations', { unavailable: true });
  for (let attempt = 0; attempt < 2; attempt++) {
    await until("document.body.innerText.includes('관계 상태 확인 불가')");
    assert.doesNotMatch(
      String(await js('document.body.innerText')),
      /개념 0|관계가 없습니다/,
    );
    await click('관계 다시 확인');
  }
  await until(
    "document.body.innerText.includes('개념 2 · 관계 1 · 판단 대기 1')",
  );
  await js(`(f => {
    f.knowledgeGateway.read = async () => ({ok:true,data:{sourceRevision:f.reader.revision,
      machineGraph:{status:'ready',entities:[]},claims:[]}});
    window.dispatchEvent(new Event('wiki-data-changed'));
  })(window.__registrationFixture)`);
  await until(
    "document.body.innerText.includes('개념 0 · 관계 0 · 판단 대기 0') && document.body.innerText.includes('관계가 없습니다')",
  );
  assert.deepEqual(await js('window.__registrationFixture.writes'), []);
}

/** 패널을 닫고 새 판본을 읽어도 입력과 원래 저장 기준은 함께 유지합니다. */
async function verifyInfoDraft(): Promise<void> {
  await openReader('info-draft.md', '?panel=info', { writable: true });
  await click('제목·태그·설명 고치기');
  await input('input[name=title]', '새 제목');
  await input('input[name=description]', '새 설명');
  await js(
    'document.querySelector(\'button[aria-label="태그 처음 삭제"]\').click()',
  );
  await click('문서 정보 닫기');
  assert.equal(
    await js("document.body.innerText.includes('미저장 초안 있음')"),
    true,
  );
  assert.equal(
    await js(
      "window.dispatchEvent(new Event('beforeunload', {cancelable:true}))",
    ),
    false,
  );
  await js(`(f => {
    f.reader = {...f.reader,revision:'c'.repeat(64),metadata:{...f.reader.metadata,title:'동료 수정'}};
    window.dispatchEvent(new Event('focus'));
  })(window.__registrationFixture)`);
  await until(
    "document.querySelector('header h1')?.textContent === '동료 수정'",
  );
  await click('문서 정보');
  await click('비교');
  await until(
    "document.querySelector('[data-version-restore]')?.title.includes('미저장 초안')",
  );
  assert.equal(
    await js("document.querySelector('[data-version-restore]').disabled"),
    true,
  );
  assert.equal(
    await js("document.querySelector('input[name=title]').value"),
    '새 제목',
  );
  assert.equal(
    await js("document.querySelector('input[name=description]').value"),
    '새 설명',
  );
  assert.deepEqual(await js('window.__registrationFixture.writes'), []);
  await click('저장');
  await until("document.body.innerText.includes('그사이 문서가 바뀌었습니다')");
  assert.equal(
    await js('window.__registrationFixture.writes[0].expected_revision'),
    'b'.repeat(64),
  );
  assert.match(
    String(await js('window.__registrationFixture.writes[0].content')),
    /tags: \[\]/,
  );
  await click('취소');
  assert.equal(
    await js("document.body.innerText.includes('미저장 초안 있음')"),
    false,
  );
}

/** 제품 등록 컴포넌트의 영수증별 상태를 별도 fixture 창에서 확인합니다. */
async function verifyRegistrationFixtures(): Promise<void> {
  window.webContents.on('console-message', (details): void => {
    if (details.level === 'error')
      console.error('Registration fixture:', details.message);
  });
  await window.loadURL(
    pathToFileURL(join(root, 'registration/index.html')).href,
  );
  await until("document.body.innerText.includes('실행할 준비가 되었습니다')");
  assert.equal(
    await js(
      "getComputedStyle(document.documentElement).getPropertyValue('--wiki-component-control-height').trim()",
    ),
    '36px',
  );
  for (const [phase, label, expected] of [
    ['ready', 'ready', '실행할 준비가 되었습니다'],
    ['running', 'running', '개인 CLI가 작업을 진행 중입니다'],
    ['error', 'error', '문서를 만들지 못했습니다'],
    ['partial', 'partial', '문서는 저장됐지만 관계 추출이 중단됐습니다'],
    ['complete', 'complete', '문서를 만들고 관계를 추출했습니다'],
    ['error', 'saved-error', '저장한 문서의 상태를 다시 확인해 주세요'],
  ]) {
    await js(`window.__registrationFixture.change(${JSON.stringify(phase)})`);
    await until(
      `document.body.innerText.includes(${JSON.stringify(expected)})`,
    );
    for (const width of [1440, 480, 320]) {
      window.setContentSize(width, 960);
      await capture(`registration-fixture-${label}-${width}`);
      assert.ok(await js('document.documentElement.scrollWidth <= innerWidth'));
    }
    if (phase === 'complete' || phase === 'partial') {
      assert.ok(
        await js(
          "[...document.querySelectorAll('a')].some(a=>a.textContent.includes('문서 열기') && a.getAttribute('href')==='/document?path='+encodeURIComponent('운영-안내.md'))",
        ),
      );
      assert.equal(
        await js("document.body.innerText.includes('저장 결과')"),
        true,
      );
    }
    if (phase === 'error')
      assert.ok(await js("!!document.querySelector('[role=alert]')"));
  }
  // 등록 직후 관계 추출은 자동으로 한 번만 시작되며, 이후 상태 변화나 새로고침이 다시 실행하지 않습니다.
  assert.equal(await js('window.__registrationFixture.executions()'), 1);
  await verifyDocumentDrafts();
  await verifyPasteReturn();
  await verifyAnalysisPolling();
  await verifyBatchRecovery();
  await verifyBatchConversion();
  await verifyInfoReceipt();
  await verifyPartialHistory();
  await verifyArchiveTime();
  await verifyReaderVersions();
  await verifyHeadingEvidence();
  await verifyRelationReturn();
  await verifyUnknownRelations();
  await verifyInfoDraft();
  await verifyBodyAuthorship();
  await verifyObsoleteExtraction();
  await verifyCancelledExtraction();
  console.log(
    'PASS receipt-schema fixtures: registration ready/running/partial/complete/error at wide/480/320px, saved-document actions and error visibility; exactly one automatic start (fixture API, no real AI)',
  );
}
/** 임시 서버의 합성 자료로 실제 앱 흐름을 검증합니다. */
async function verify(): Promise<void> {
  await app.whenReady();
  const location = pathToFileURL(join(appRoot, 'out/renderer/index.html')).href;
  stop = await registerConnectionHandlers(
    (): BrowserWindow | null => window ?? null,
    location,
  );
  window = new BrowserWindow({
    show: false,
    width: 1440,
    height: 960,
    webPreferences: {
      preload: join(appRoot, 'out/preload/index.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  await registerRuntimeHandlers((): BrowserWindow => window, location);
  if (process.env.WIKI_REGISTRATION_FIXTURE_ONLY === '1') {
    await verifyRegistrationFixtures();
    return;
  }
  await window.loadURL(location);
  await until("!!document.querySelector('input[name=name]')");
  await auditAccessibility(window, 'doc-login', {
    textSpacing: true,
    zoom: true,
  });
  await input('input[name=name]', '문서 비교 격리 검증');
  await input('input[name=serverUrl]', url);
  await js("document.querySelector('input[value=signup]').click()");
  await click('가입하고 시작');
  await assignNewAccount();
  await until('!!document.querySelector(\'a[href="#/documents"]\')');
  await verifyRichReading();
  if (process.env.WIKI_DOCUMENT_READING_ONLY === '1') {
    const document = await read('문서-변경과-검토-안내.md');
    const artifact = await operation('createSavedResult', {
      request_id: randomUUID().replaceAll('-', ''),
      title: '문서 검토 안내 초안',
      content: document.body ?? document.content,
      context_request: { documents: ['문서-변경과-검토-안내.md'] },
    });
    await js(`location.hash='#/artifact?artifactId=${artifact.record.id}'`);
    await until("document.body.innerText.includes('개인 초안 ·')");
    console.log(
      'ARTIFACT TABLE DIAGNOSTIC',
      await js(
        `JSON.stringify(Array.from(document.querySelectorAll('article table, article thead, article th, article tbody td')).map(e=>({tag:e.tagName,html:e.outerHTML.slice(0,400),display:getComputedStyle(e).display,position:getComputedStyle(e).position,left:e.getBoundingClientRect().left,width:e.getBoundingClientRect().width,padding:getComputedStyle(e).padding})))`,
      ),
    );
    await capture('artifact-reference-wide');
    window.setContentSize(480, 820);
    await capture('artifact-reference-480');
    return;
  }
  await verifyOverlappingHistoryReads();
  await verifyHistoryRetry();
  const body = Array.from(
    { length: 180 },
    (_value: unknown, i: number): string =>
      `문장 ${i} 한글과 😀 공백  보존\r\n`,
  ).join('');
  await operation('saveDocument', {
    document: 'comparison.md',
    content: body,
    expected_revision: null,
  });
  const original = await read();
  const seededHistoryCount = 21;
  for (let i = 0; i < seededHistoryCount; i++) {
    const current = await read();
    await operation('saveDocument', {
      document: 'comparison.md',
      content: current.content + `이력 ${i}\n`,
      expected_revision: current.revision,
    });
  }
  // D-186 6번 A안: 제목·태그·설명은 본문 편집이 아니라 문서 정보 칸의 ‘고치기’에서 고치고 저장합니다.
  await js("location.hash='#/document?panel=info&path=comparison.md'");
  await until('!!document.querySelector(\'[aria-label="문서 본문"]\')');
  assert.equal(
    await js(
      "[...document.querySelectorAll('button')].some(b => b.textContent.trim() === '문서 정보 (제목 · 태그 · 설명)')",
    ),
    false,
  );
  await click('제목·태그·설명 고치기');
  await until("!!document.querySelector('aside input[name=title]')");
  await input('input[name=description]', '적용 버튼 없이 보존한 설명');
  await input('input[name=title]', '');
  assert.ok(
    await js(
      "[...document.querySelectorAll('aside button')].find(b => b.textContent.trim() === '저장').disabled",
    ),
  );
  await click('취소');
  await click('제목·태그·설명 고치기');
  await until("!!document.querySelector('aside input[name=title]')");
  await input('input[name=description]', '적용 버튼 없이 보존한 설명');
  await input('input[name=title]', '비교 검증 제목');
  await input('input[placeholder^="태그 입력"]', '한글, 검증');
  await click('저장');
  await until("!document.querySelector('aside input[name=title]')");
  let saved = await read();
  assert.equal(saved.metadata?.description, '적용 버튼 없이 보존한 설명');
  assert.equal(saved.metadata?.title, '비교 검증 제목');
  assert.equal(saved.documentId, original.documentId);
  assert.equal(
    saved.body,
    body +
      Array.from(
        { length: seededHistoryCount },
        (_value: unknown, i: number): string => `이력 ${i}\n`,
      ).join(''),
  );
  console.log(
    'PASS real HTTP metadata-only save from the info panel, invalid title blocks save, stable document ID and exact CRLF body',
  );
  await operation('saveDocument', {
    document: 'comparison.md',
    content: saved.content.replaceAll('\r\n', '\n'),
    expected_revision: saved.revision,
  });
  saved = await read();
  await js("location.hash='#/documents'");
  await until('!!document.querySelector(\'[aria-label="문서 보관함"]\')');
  await js("location.hash='#/document?path=comparison.md'");
  await until('!!document.querySelector(\'[aria-label="문서 본문"]\')');
  await click('본문 편집');
  await until("!!document.querySelector('textarea[name=document-markdown]')");
  assert.equal(
    await js(
      "document.querySelector('textarea[name=document-markdown]').value",
    ),
    saved.body ?? saved.content,
  );
  await input(
    'textarea[name=document-markdown]',
    (saved.body ?? saved.content)
      .replace('문장 50 ', '수정 50 ')
      .replace('문장 130 ', '수정 130 '),
  );
  await click('변경 확인');
  await until(
    "document.querySelector('[aria-label=\"본문 비교\"]').innerText.includes('1 / 2 변경 구간')",
  );
  await js(
    "document.querySelector('[aria-label=\"본문 비교\"] h4').scrollIntoView({block:'start'})",
  );
  await capture('comparison-wide');
  await click('다음 변경');
  assert.ok(
    await js(
      "document.querySelector('[aria-label=\"본문 비교\"]').innerText.includes('수정 130')",
    ),
  );
  assert.equal(await js('document.activeElement.tagName'), 'H4');
  await click('전체 줄 보기');
  assert.ok(await js("document.querySelectorAll('[data-kind]').length <= 120"));
  await click('다음 줄');
  await capture('comparison-page');
  window.setContentSize(480, 820);
  await js(
    "document.querySelector('[aria-label=\"본문 비교\"] h4').scrollIntoView({block:'start'})",
  );
  await until(
    "document.querySelector('[data-kind]').getBoundingClientRect().width < 640",
  );
  assert.equal(
    await js("getComputedStyle(document.querySelector('[data-kind]')).display"),
    'block',
  );
  assert.ok(
    await js(
      'document.querySelector(\'[aria-label="본문 비교"]\').scrollWidth <= document.querySelector(\'[aria-label="본문 비교"]\').clientWidth + 1',
    ),
  );
  await capture('comparison-narrow');
  // 테마는 설정의 화면 구분에서 고르며, 다녀온 뒤에도 보관된 비교 화면이 그대로여야 합니다.
  await js("location.hash='#/settings?section=appearance'");
  await until("!!document.querySelector('input[type=radio][value=dark]')");
  await js("document.querySelector('input[type=radio][value=dark]').click()");
  await js('history.back()');
  await until(
    "!!document.querySelector('[aria-label=\"본문 비교\"]') && document.querySelector('[data-wiki-theme]')?.getAttribute('data-wiki-theme') === 'dark'",
  );
  await capture('comparison-dark');
  window.setContentSize(1440, 960);
  console.log(
    'PASS change navigation/focus, paged full context, 480px unified view, light/dark rendering',
  );
  // External writer creates a real CAS conflict; UI must keep both drafts.
  const remote = saved.content + '다른 사람 수정\n';
  await operation('saveDocument', {
    document: 'comparison.md',
    content: remote,
    expected_revision: saved.revision,
  });
  await click('저장');
  await until("document.body.innerText.includes('다른 사람이 먼저')");
  await click('최신 내용과 비교');
  await until("!!document.querySelector('textarea[name=reconciled-document]')");
  assert.ok(
    await js(
      "document.querySelector('textarea[name=reconciled-document]').value.includes('다른 사람 수정')",
    ),
  );
  await input('input[name=description]', '충돌에서 검토한 설명');
  await input(
    'textarea[name=reconciled-document]',
    (saved.body ?? saved.content) + '다른 사람 수정\n검토한 재반영\n',
  );
  await click('검토한 본문으로 비교 계속');
  await click('저장');
  await until(
    "document.body.innerText.includes('본문 저장 완료') && document.querySelector('[aria-label=\"문서 본문\"]')?.innerText.includes('검토한 재반영') && !document.querySelector('textarea[name=document-markdown]')",
  );
  const reconciled = await read();
  assert.equal(reconciled.metadata?.description, '충돌에서 검토한 설명');
  assert.ok(reconciled.body?.endsWith('다른 사람 수정\n검토한 재반영\n'));
  const history = await operation('documentVersions', {
    document: 'comparison.md',
    cursor: null,
    limit: 50,
  });
  assert.ok(
    history.items.some(
      (item: (typeof history.items)[number]): boolean =>
        item.revision === saved.revision,
    ),
  );
  const originalVersion = history.items.find(
    (item: (typeof history.items)[number]): boolean =>
      item.revision === original.revision,
  );
  assert.ok(originalVersion);
  const historical = z.object({ content: z.string() }).parse(
    await operation('documentVersion', {
      document: 'comparison.md',
      history_id: originalVersion.history_id,
    }),
  );
  assert.equal(historical.content, original.content);
  console.log(
    'PASS actual concurrent writer/CAS conflict, explicit rebase with metadata and full history retained',
  );
  await click('문서 정보');
  // 문서 정보 칸의 버전 목록에서 ‘비교’를 누르면 본문 자리에 그 버전의 변경 보기가 열립니다(시안 DH-04).
  const openVersionMenu = (): Promise<void> =>
    until('!!document.querySelector(\'aside ul[aria-label="버전"]\')');
  const menu = 'aside ul[aria-label="버전"]';
  const comparison = '[aria-label="버전 변경 보기"]';
  await openVersionMenu();
  await until(`document.querySelectorAll('${menu} li').length === 21`);
  await js(`document.querySelector('${menu} li:last-child button').click()`);
  await until(
    `document.querySelector('${comparison}')?.innerText.includes('바로 앞 버전을 확인하지 못해')`,
  );
  await openVersionMenu();
  await click('이전 버전 더 보기');
  await until(
    `document.querySelectorAll('${menu} li').length === ${history.items.length + 1}`,
  );
  const previousNumber = history.items.length - 20;
  await until(
    `[...document.querySelectorAll('${comparison} button')].some(b => !b.disabled && b.textContent === '버전 ${previousNumber}과 비교' && b.getAttribute('aria-pressed') === 'true')`,
  );
  // 이 표본의 이력 n번째 추가 줄은 ‘이력 n-1’이므로 비교 내용도 실제 두 판본과 대조합니다.
  await until(
    `document.querySelector('${comparison} [aria-label="본문 비교"]')?.innerText.includes('이력 ${previousNumber - 1}')`,
  );
  await js(`document.querySelector('${menu} li:last-child button').click()`);
  await until(
    `document.querySelector('${comparison}')?.innerText.includes('가장 오래된 버전이라 비교할 앞 버전이 없습니다')`,
  );
  await openVersionMenu();
  await until(`!!document.querySelector('${menu} li:nth-child(2) button')`);
  await js(
    'document.querySelector(\'aside ul[aria-label="버전"] li:nth-child(2) button\').click()',
  );
  await until(
    `document.querySelector('${comparison} [aria-label="본문 비교"]')?.innerText.includes('다른 사람 수정')`,
  );
  assert.ok(
    await js("location.hash.includes('version=')"),
    'selected version is addressable',
  );
  await capture('history');
  window.setContentSize(480, 820);
  await until('!!document.querySelector(\'[aria-label="버전 변경 보기"]\')');
  await capture('history-narrow');
  window.setContentSize(320, 820);
  await js(
    'new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))',
  );
  assert.ok(await js('document.documentElement.scrollWidth <= innerWidth'));
  assert.ok(
    await js(`(() => {
      const page = document.querySelector('[data-workspace-route][data-active="true"]');
      const panel = document.querySelector('aside[aria-label="문서 정보"]');
      const versions = panel && panel.querySelector('ul[aria-label="버전"]');
      if (!page || !panel || !versions || page.scrollWidth > page.clientWidth + 1) return false;
      const area = page.getBoundingClientRect();
      return [panel, versions].every(element => {
        const rect = element.getBoundingClientRect();
        return rect.width > 0 && rect.left >= area.left - 1 && rect.right <= area.right + 1;
      });
    })()`),
    '320px에서 문서 정보와 버전 선택이 활성 작업면 안에 표시되어야 합니다',
  );
  await capture('history-320');
  await click('현재 본문으로 돌아가기');
  await until(
    '!document.querySelector(\'[aria-label="버전 변경 보기"]\') && !!document.querySelector(\'[aria-label="문서 본문"]\')',
  );
  window.setContentSize(1440, 960);
  assert.equal(await js("location.hash.includes('version=')"), false);
  console.log(
    'PASS version chip menu opens the selected version change view, 480/320px fit and return to current body',
  );
  await goToList();
  await until('!!document.querySelector(\'input[aria-label="문서 검색"]\')');
  await input('input[aria-label="문서 검색"]', '검토한 재반영');
  // 검색은 Enter(양식 제출)로 실행합니다.
  await js(
    'document.querySelector(\'input[aria-label="문서 검색"]\').form.requestSubmit()',
  );
  await until(
    "document.querySelector('table')?.innerText.includes('comparison')",
  );
  // 목록 줄은 문서 제목(앞에서 저장한 ‘비교 검증 제목’)을 보이므로, 파일 이름이 든 줄의 제목을 누릅니다.
  await until(
    `(() => { const row = [...document.querySelectorAll('tr')].find(r => r.innerText.includes('comparison')); const b = row?.querySelector('[data-slot=row-title]'); if (!b) return false; b.click(); return true; })()`,
  );
  await until('!!document.querySelector(\'[aria-label="문서 본문"]\')');
  await goToList();
  await until("!!document.querySelector('tr[data-state=selected]')");
  assert.equal(
    await js('document.querySelector(\'input[aria-label="문서 검색"]\').value'),
    '검토한 재반영',
  );
  assert.equal(
    await js(
      "document.activeElement === document.querySelector('tr[data-state=selected] [data-slot=row-title]')",
    ),
    true,
  );
  console.log('PASS search/detail/list return context and selected row focus');
  const id = (): string => randomUUID().replaceAll('-', '');
  let conversation = await operation('createConversation', {
    request_id: id(),
    title: '읽는 위치 검증',
  });
  const questionId = id();
  conversation = await operation('appendTurn', {
    record_id: conversation.record.id,
    request_id: questionId,
    expected_revision: conversation.revision,
    role: 'user',
    content: '검증용 질문',
    context_request: { documents: ['comparison.md'] },
  });
  conversation = await operation('appendTurn', {
    record_id: conversation.record.id,
    request_id: id(),
    expected_revision: conversation.revision,
    role: 'assistant',
    content: Array.from(
      { length: 90 },
      (_value: unknown, i: number): string =>
        `문단 ${i} 보관된 시험 답변입니다.\n\n`,
    ).join(''),
    reply_to: questionId,
  });
  await js(`location.hash='#/chat?conversationId=${conversation.record.id}'`);
  await until(
    "document.querySelector('[role=log]')?.innerText.includes('문단 89')",
  );
  await until(
    "!!document.querySelector('#knowledge-chat-question') && !document.querySelector('#knowledge-chat-question').disabled",
  );
  // 대화를 불러온 직후의 자동 하단 이동이 끝난 다음, 긴 답변의 처음으로 스크롤합니다.
  await until(
    `(() => { const log=document.querySelector('[role=log]'); return log.scrollHeight>log.clientHeight+100 && log.scrollTop>0; })()`,
  );
  await until(
    `(() => { const log=document.querySelector('[role=log]'); log.scrollTop=0; log.dispatchEvent(new Event('scroll')); return !!document.querySelector('button[aria-label="최신 답변으로 이동"]') && log.scrollTop===0; })()`,
  );
  const question = '센서 경고 조건을 한글과 영어로 적어 주세요. #한글영문';
  const reply = 'Sensor alarm 조건: threshold 초과 시 ALARM. 이모지 확인 ✅ 😀';
  await input('#knowledge-chat-question', question);
  await click('질문 보내기');
  await until(
    `[...document.querySelectorAll('[role=log] article')].some(article => article.innerText.includes(${JSON.stringify(reply)}))`,
  );
  // 진행 중 미리보기와 구별해 같은 서버 대화에 질문과 그 답변이 저장되었는지 확인합니다.
  const savedTurns = await js(`(async () => {
    const result = await ${request}('conversation', {record_id: ${JSON.stringify(conversation.record.id)}});
    if (!result.ok) throw new Error(result.error.code);
    const events = result.data.data.record.events;
    const [question, answer] = events.slice(-2);
    return [events.length, question.role, question.content.includes(${JSON.stringify(question)}),
      answer.role, answer.reply_to === question.id, answer.content];
  })()`);
  assert.deepEqual(savedTurns, [4, 'user', true, 'assistant', true, reply]);
  assert.equal(await js("document.querySelector('[role=log]').scrollTop"), 0);
  await capture('chat-reading-position');
  await click('최신 답변으로 이동');
  assert.ok(await js("document.querySelector('[role=log]').scrollTop > 0"));
  console.log(
    'PASS isolated fake CLI answer saved to the same conversation, reading position retained until explicit latest jump',
  );
  const artifactDocument = await read('문서-변경과-검토-안내.md');
  const artifact = await operation('createSavedResult', {
    request_id: id(),
    title: '개인 산출물 검증',
    content: artifactDocument.body ?? artifactDocument.content,
    context_request: { documents: ['문서-변경과-검토-안내.md'] },
  });
  // 만든 뒤 근거 문서를 고치면 결과물 맨 위에 ‘근거 문서가 바뀌었습니다’가 나와야 합니다(시안 AR-02).
  await operation('saveDocument', {
    document: '문서-변경과-검토-안내.md',
    content: `${artifactDocument.content}\n산출물 근거 변경 확인 줄\n`,
    expected_revision: artifactDocument.revision,
  });
  await js(`location.hash='#/artifact?artifactId=${artifact.record.id}'`);
  await until("document.body.innerText.includes('개인 초안 ·')");
  await until(
    "document.querySelector('[data-evidence-changed]')?.innerText.includes('만든 뒤 근거 문서가 바뀌었습니다') && document.querySelector('[data-evidence-changed]')?.innerText.includes('버전 1 → 2') && document.querySelector('[data-evidence-changed]')?.innerText.includes('바뀐 곳')",
  );
  console.log(
    'PASS artifact shows that a basis document changed after it was made',
  );
  assert.ok(
    await js(
      `!!document.querySelector('select[aria-label="내려받을 형식"]:enabled')?.querySelector('option[value="md"]') &&
       [...document.querySelectorAll('button:enabled')].some(b => b.textContent.trim() === '내려받기')`,
    ),
  );
  await capture('artifact-content-wide');
  window.setContentSize(480, 820);
  await capture('artifact-content-narrow');
  window.setContentSize(1440, 960);
  await click('본문 편집');
  await input('#artifact-title', '개인 초안 수정 제목');
  await capture('artifact-editing-wide');
  await click('프리뷰 보기');
  assert.ok(
    await js("document.body.innerText.includes('개인 초안 수정 제목')"),
  );
  console.log(
    'PASS actual saved artifact preview/edit retention, personal scope before long text, desktop Markdown export available',
  );
  for (let i = 0; i < 12; i++)
    await operation('saveDocument', {
      document: `target-${i}.md`,
      content: `연결 대상 ${i}\n`,
      expected_revision: null,
    });
  await operation('saveDocument', {
    document: 'connection-index.md',
    content: Array.from(
      { length: 12 },
      (_value: unknown, i: number): string => `[target-${i}](target-${i}.md)\n`,
    ).join(''),
    expected_revision: null,
  });
  await js("location.hash='#/connections?path=connection-index.md'");
  await until(
    "location.hash==='#/document?path=connection-index.md' && document.querySelector('[aria-label=\"문서 본문\"]')?.innerText.includes('target-11')",
  );
  window.setContentSize(480, 820);
  assert.equal(
    await js('document.querySelector(\'[aria-label="문서 연결 지도"]\')'),
    null,
  );
  assert.equal(
    await js('document.querySelector(\'a[href="#/connections"]\')'),
    null,
  );
  await capture('connections-selected-narrow');
  window.setContentSize(1440, 960);
  console.log(
    'PASS legacy connection address opens its actual document with reference text preserved and hidden map absent',
  );
  await js("location.hash='#/settings?section=ai'");
  await until(
    '!!document.querySelector(\'[data-settings-section="ai"]\') && !!document.querySelector(\'[data-settings-section="diagnostics"]\')',
  );
  await until(`(() => {
    const button = [...document.querySelectorAll('[data-settings-section="ai"] [role=group][aria-label="연결할 AI 선택"] button:enabled')]
      .find(b => b.textContent.trim() === 'Claude Code');
    if (!button) return false;
    button.click();
    return true;
  })()`);
  await until(
    `!!document.querySelector('[aria-label="연결할 AI 선택"] button[aria-pressed=true]:enabled')?.textContent.includes('Claude Code')`,
  );
  // 프로그램 위치는 접지 않고 ‘진단 · 프로그램 위치’ 칸에 늘 보입니다.
  assert.ok(
    await js(
      '!!document.querySelector(\'[data-settings-section="diagnostics"] [data-runtime-diagnostics]\')',
    ),
  );
  await click('변경한 위치 저장');
  await until(
    "!![...document.querySelectorAll('[role=status]')].find(n=>n.innerText.includes('다시 시작하면'))",
  );
  assert.ok(
    await js(
      "[...document.querySelectorAll('[role=status]')].find(n=>n.innerText.includes('다시 시작하면')).getBoundingClientRect().height>0",
    ),
  );
  await capture('settings-ai');
  console.log(
    'PASS settings one-page sections, temporary runtime save and restart notice',
  );
  for (const route of [
    'connections',
    'chat',
    'artifact',
    'register',
    'settings',
  ]) {
    await js(`location.hash='#/${route}'`);
    await new Promise<void>((done: () => void): void => {
      setTimeout(done, 400);
    });
    await capture(route + '-wide');
    window.setContentSize(480, 820);
    await capture(route + '-narrow');
    window.setContentSize(1440, 960);
  }
  console.log(
    'PASS non-ontology routes mounted, wide/narrow screenshots (no AI call or synthetic returned files)',
  );
  await js("location.hash='#/register'");
  await click('글 붙여넣기');
  await input('#import-title', '운영 안내 원본');
  await input(
    '#import-content',
    '등록한 원본은 그대로 보관합니다.\n\n편집 가능한 위키 문서와 원본 자료의 판본을 구분해 확인합니다.',
  );
  await capture('register-text');
  const beforeRegistration = await readFile(join(root, 'calls.jsonl'), 'utf8');
  await click('문서 등록');
  // 가입한 계정의 원본을 보관한 뒤 같은 등록 작업의 처리 단계와 원본 열기를 확인합니다.
  await until(
    `(() => {const t=document.querySelector('[data-task-detail]'); return t && new URLSearchParams(location.hash.split('?')[1]).get('taskId')===t.dataset.taskDetail && document.body.innerText.includes('운영 안내 원본') && t.querySelectorAll('[data-stage]').length===3 && [...document.querySelectorAll('[role=tab]')].some(e=>e.textContent.trim()==='원본' && !e.disabled);})()`,
  );
  await capture('register-prepared');
  window.setContentSize(480, 820);
  await capture('register-prepared-480');
  assert.ok(await js('document.documentElement.scrollWidth <= innerWidth'));
  window.setContentSize(1440, 960);
  // Radix 탭은 마우스 누름이나 키보드로 선택합니다.
  await js(`[...document.querySelectorAll('[role=tab]')].find(e=>e.textContent.trim()==='원본' && e.getBoundingClientRect().width && !e.disabled).dispatchEvent(new MouseEvent('mousedown',{button:0,bubbles:true}))`);
  await until("new URLSearchParams(location.hash.split('?')[1]).get('view')==='source'");
  await until(
    "document.body.innerText.includes('편집 가능한 위키 문서와 원본 자료의 판본을 구분해 확인합니다.')",
  );
  await until('!!document.querySelector(\'aside[aria-label="원본 정보"]\')');
  const sourceFacts = await js(
    'document.querySelector(\'aside[aria-label="원본 정보"]\').textContent',
  );
  assert.ok(String(sourceFacts).includes('버전 1'));
  assert.equal(String(sourceFacts).includes('원본 ID'), false);
  assert.equal(String(sourceFacts).includes('버전 ID'), false);
  assert.equal(/[a-f0-9]{32}/.test(String(sourceFacts)), false);
  // 원본은 같은 작업의 탭에 남고 다음 등록은 목록에서 시작합니다.
  await js("location.hash='#/documents'");
  await click('문서 등록');
  await until(
    `!!document.querySelector('[data-slot=dropzone]') && !document.querySelector('[data-task-detail]')`,
  );
  assert.equal(
    await readFile(join(root, 'calls.jsonl'), 'utf8'),
    beforeRegistration,
  );
  console.log(
    'PASS actual text registration, preserved original preview and prepared-state wide/480px rendering without AI execution',
  );
  await js("location.hash='#/document?path=missing-fixture.md'");
  await until("document.body.innerText.includes('문서를 찾을 수 없습니다')");
  // 같은 주소에 문서가 생긴 뒤 ‘문서 찾기’에서 이름을 이어받아 실제 본문을 다시 엽니다.
  await operation('saveDocument', {
    document: 'missing-fixture.md',
    content: '다시 찾은 문서의 본문',
    expected_revision: null,
  });
  await click('문서 찾기');
  await until(
    `document.querySelector('input[aria-label="문서 검색"]')?.value==='missing-fixture'`,
  );
  await click('missing-fixture');
  await until(
    `document.querySelector('[aria-label="문서 본문"]')?.innerText.includes('다시 찾은 문서의 본문')`,
  );
  await operation('saveDocument', {
    document: 'empty-fixture.md',
    content: '',
    expected_revision: null,
  });
  await js("location.hash='#/document?path=empty-fixture.md'");
  await until('!!document.querySelector(\'[aria-label="문서 본문"]\')');
  await click('본문 편집');
  await click('변경 확인');
  await until("document.body.innerText.includes('두 본문 모두 비어 있습니다')");
  assert.ok(
    await js("document.body.innerText.includes('빈 본문을 저장합니다')"),
  );
  console.log('PASS actual missing-document error and empty-body comparison');
  const restoration = await verifyRestoration();
  await js("location.hash='#/settings'");
  await click('로그아웃');
  await until(
    "!!document.querySelector('#account-title') && !document.querySelector('aside')",
  );
  // 최근 계정 목록에서 다른 계정의 가입 양식으로 이동합니다.
  await click('다른 계정으로 로그인');
  await js("document.querySelector('input[value=signup]').click()");
  await input('input[name=name]', '별도 탐색 사용자');
  await click('가입하고 시작');
  await assignNewAccount();
  await until(
    "!document.querySelector('#account-title') && !!document.querySelector('aside')",
  );
  await js("location.hash='#/documents'");
  await until('!!document.querySelector(\'input[aria-label="문서 검색"]\')');
  assert.equal(
    await js('document.querySelector(\'input[aria-label="문서 검색"]\').value'),
    '',
  );
  console.log('PASS account transition clears previous navigation context');
  await verifyReadOnlyRestore(restoration);
  await verifyRegistrationFixtures();
}
/** 모듈 평가가 Electron ready를 막지 않게 실행하고 창을 정리합니다. */
async function run(): Promise<void> {
  try {
    await verify();
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  } finally {
    globalThis.fetch = actualFetch;
    if (window && !window.isDestroyed()) window.destroy();
    if (stop) await stop();
    app.exit(process.exitCode ? 1 : 0);
  }
}
void run();
