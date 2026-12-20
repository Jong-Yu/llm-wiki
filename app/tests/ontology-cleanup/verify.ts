import assert from 'node:assert/strict';
import { readFile, writeFile, rename, realpath } from 'node:fs/promises';
import { join, dirname, basename } from 'node:path';
import { pathToFileURL } from 'node:url';
import { app, BrowserWindow } from 'electron';
import { registerConnectionHandlers } from '@main/ipc/registerConnectionHandlers';
import { auditAccessibility } from '../accessibility/audit';

/** 모든 검증 경로는 실행기가 만든 임시 공간으로 제한합니다. */
function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing isolated setting: ${name}`);
  return value;
}
const root = required('WIKI_CLEANUP_ROOT');
const appRoot = required('WIKI_CLEANUP_APP');
const serverUrl = required('WIKI_CLEANUP_URL');
app.setPath('userData', join(root, 'electron-user'));
app.setName('LLM Wiki Clean Up isolated verification');
let window: BrowserWindow;
const windows = new Set<BrowserWindow>();
let stop: (() => Promise<void>) | undefined;
const originalFetch = globalThis.fetch;
let writes = 0;
let loseNext = false;
let loseBeforeSend = false;
let failPreview = false;
let releasePreview: (() => void) | null = null;
let delayNextPreview = false;

/** 실제 HTTP를 사용하며 실패 조건에 한해 전송 완료 뒤 응답을 유실시킵니다. */
globalThis.fetch = async (
  input: string | URL | Request,
  init?: RequestInit,
): Promise<Response> => {
  const url =
    input instanceof Request
      ? input.url
      : input instanceof URL
        ? input.href
        : input;
  const mutation =
    init?.method === 'POST' &&
    /\/documents\/(cleanup|cleanup-undos)$/.test(url);
  if (mutation) writes += 1;
  if (mutation && loseBeforeSend) {
    loseBeforeSend = false;
    throw new Error('simulated unconfirmed dispatch');
  }
  if (failPreview && url.includes('/cleanup-preview'))
    throw new Error('simulated offline');
  const response = await originalFetch(input, init);
  if (delayNextPreview && url.includes('/cleanup-preview')) {
    delayNextPreview = false;
    await new Promise<void>((resolve: () => void): void => {
      releasePreview = resolve;
    });
  }
  if (mutation && loseNext) {
    loseNext = false;
    await response.body?.cancel();
    throw new Error('simulated lost receipt');
  }
  return response;
};

/** 렌더러의 실제 DOM과 공개 bridge만 사용합니다. */
async function js(source: string): Promise<unknown> {
  try {
    return await window.webContents.executeJavaScript(source);
  } catch (error: unknown) {
    const body = await window.webContents.executeJavaScript(
      'document.body.innerText',
    );
    throw new Error(`Renderer evaluation failed: ${source}\n${body}`, {
      cause: error,
    });
  }
}
/** 비동기 UI가 기대 상태에 도착했는지 제한 시간 안에 확인합니다. */
async function until(source: string): Promise<void> {
  for (let count = 0; count < 100; count += 1) {
    if (await js(source)) return;
    await new Promise<void>((resolve: () => void): void => {
      setTimeout(resolve, 50);
    });
  }
  const body = await js('document.body.innerText');
  throw new Error(
    `UI condition timed out: ${source}\n${typeof body === 'string' ? body : 'Unavailable DOM'}`,
  );
}
/** 접근 가능한 버튼의 문구를 기준으로 실제 클릭을 보냅니다. */
/** 머리줄의 ‘← 돌아갈 곳’ 단추를 누릅니다(이름은 문서 이름이라 표시로 찾습니다). */
async function back(): Promise<void> {
  await until(
    "!!document.querySelector('[data-page-back]') && document.querySelector('[data-page-back]').getBoundingClientRect().width > 0",
  );
  await js("document.querySelector('[data-page-back]').click()");
}
async function click(label: string): Promise<void> {
  await until(
    `[...document.querySelectorAll('button')].some(b => b.textContent.trim() === ${JSON.stringify(label)} && b.getBoundingClientRect().width > 0 && !b.disabled)`,
  );
  await js(
    `(() => { const button = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === ${JSON.stringify(label)} && b.getBoundingClientRect().width > 0); if (!button || button.disabled) throw new Error('Button not available: ' + ${JSON.stringify(label)}); button.click(); })()`,
  );
  await js(
    'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))',
  );
}
const visiblePage =
  "document.querySelector('[data-workspace-page]:not([hidden])')";
/** 보이는 정리 화면의 글입니다. */
async function pageText(): Promise<string> {
  return String(await js(`${visiblePage}?.innerText ?? ''`));
}
/** 보이는 정리 항목 수입니다. */
async function itemCount(): Promise<number> {
  return Number(
    await js(
      `${visiblePage}?.querySelectorAll('[data-slot=cleanup-item]').length ?? 0`,
    ),
  );
}
/** 미리보기를 다 읽어 정리할 것(또는 없음)이 보일 때까지 기다립니다. */
async function settled(): Promise<void> {
  await until(
    `(() => { const page = ${visiblePage}; const text = page?.innerText ?? ''; return !!page && !page.querySelector('[role=alert]') && (text.includes('정리할 것 없음') || text.includes('판단할 것 0')); })()`,
  );
}
/** 대상 문서 칸을 바꿉니다. 바뀐 문서의 미리보기는 화면이 바로 읽습니다. */
async function selectDocument(document: string): Promise<void> {
  await until(
    `(() => { const field = ${visiblePage}?.querySelector('select[aria-label="정리할 문서"]'); return !!field && !field.disabled && [...field.options].some(option => option.value === ${JSON.stringify(document)}); })()`,
  );
  await js(
    `(() => { const field = ${visiblePage}.querySelector('select[aria-label="정리할 문서"]'); if (field.value === ${JSON.stringify(document)}) return; field.value = ${JSON.stringify(document)}; field.dispatchEvent(new Event('change', {bubbles:true})); })()`,
  );
  await until(
    `${visiblePage}?.querySelector('select[aria-label="정리할 문서"]')?.value === ${JSON.stringify(document)}`,
  );
}
/** 문서를 고르고 미리보기를 기다립니다. */
async function preview(document: string): Promise<void> {
  await selectDocument(document);
  if (!failPreview) await settled();
}
/** 저장 알림이 떴는지 확인합니다. */
async function toastShown(title: string, document?: string): Promise<void> {
  // 같은 제목의 앞 알림과 헷갈리지 않게, 주면 문서 이름까지 확인합니다.
  const name = document?.replace(/\.md$/, '');
  await until(
    `(() => { const text = document.querySelector('[data-sonner-toast][data-front=true]')?.innerText ?? ''; return text.includes(${JSON.stringify(title)}) && ${name ? `text.includes(${JSON.stringify(name)})` : 'true'}; })()`,
  );
}
/** 가장 최근 반영 알림의 ‘되돌리기’를 누릅니다. */
async function undoFromToast(): Promise<void> {
  await until(
    "[...document.querySelectorAll('[data-sonner-toast][data-front=true] button')].some(b => b.textContent.trim() === '되돌리기')",
  );
  await js(
    "(() => { const buttons = [...document.querySelectorAll('[data-sonner-toast][data-front=true] button')].filter(b => b.textContent.trim() === '되돌리기'); buttons[0].click(); })()",
  );
}
/** 원하는 경우 밝음/어두움·작은 창의 실제 렌더링을 저장합니다. */
async function capture(name: string): Promise<void> {
  await new Promise<void>((resolve: () => void): void => {
    setTimeout(resolve, 100);
  });
  if (process.env.WIKI_CLEANUP_CAPTURE_DIR)
    await writeFile(
      join(process.env.WIKI_CLEANUP_CAPTURE_DIR, `${name}.png`),
      (await window.webContents.capturePage()).toPNG(),
    );
}
/** 통과한 동작만 이름으로 기록하며 인증정보를 출력하지 않습니다. */
function pass(name: string): void {
  console.log(`PASS ${name}`);
}

/** 관계 정리는 헤더에서 사라졌으므로 직접 주소로 엽니다. */
async function openCleanup(): Promise<void> {
  // 선택한 문서(document)는 주소에 남아 있으므로 다른 값은 보존하고 view만 바꿉니다.
  await js(
    "(() => { const query = new URLSearchParams(location.hash.split('?')[1] || ''); query.set('view', 'cleanup'); location.hash = '/ontology?' + query; })()",
  );
  await until(
    "document.querySelector('[data-workspace-page]:not([hidden]) h2')?.textContent === '관계 정리'",
  );
}

async function verify(): Promise<void> {
  assert.equal(await realpath(root), root);
  assert.equal(dirname(root), '/private/tmp');
  assert.ok(basename(root).startsWith('wiki-cleanup-ui-'));
  assert.equal(
    await readFile(join(root, 'cleanup-test-root'), 'utf8'),
    'isolated-cleanup-ui-only',
  );
  await app.whenReady();
  const location = pathToFileURL(join(root, 'renderer/index.html')).href;
  let current: BrowserWindow | null = null;
  stop = await registerConnectionHandlers(
    (): BrowserWindow | null => current,
    location,
  );
  window = new BrowserWindow({
    show: false,
    width: 1280,
    height: 900,
    webPreferences: {
      preload: join(appRoot, 'out/preload/index.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  windows.add(window);
  current = window;
  await window.loadURL(location);
  await until("!!document.querySelector('input[name=name]')");
  await js(
    `(() => { const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; for (const [name, value] of Object.entries(${JSON.stringify({ name: 'Clean Up 검증', serverUrl })})) { const input = document.querySelector('input[name="' + name + '"]'); setter.call(input, value); input.dispatchEvent(new Event('input', {bubbles:true})); } })()`,
  );
  await click('로그인');
  await until('!!document.querySelector(\'a[href="#/ontology"]\')');
  // OD-08 문서별 지도에서는 문서를 다시 고르는 칸이 없어야 합니다.
  await js("location.hash = '/ontology?path=cleanup.md&view=cleanup'");
  await settled();
  assert.equal(await itemCount(), 1);
  assert.equal(
    await js(
      `!!${visiblePage}.querySelector('select[aria-label="정리할 문서"]')`,
    ),
    false,
  );
  if (process.env.WIKI_CLEANUP_CAPTURE_DIR) {
    await js(
      "(() => {localStorage.setItem('llm-wiki.theme-preference','light');window.dispatchEvent(new StorageEvent('storage',{key:'llm-wiki.theme-preference'}));})()",
    );
    await until(
      "document.querySelector('.wiki-theme').dataset.wikiTheme === 'light'",
    );
    window.setContentSize(1296, 820);
    await until('innerWidth===1296 && innerHeight===820');
    await capture('OD-08');
    window.setContentSize(1280, 900);
  }
  pass('scoped cleanup shows the selected document only');
  await js('document.querySelector(\'a[href="#/ontology"]\').click()');
  await until("location.hash==='#/ontology'");
  await openCleanup();
  await preview('cleanup.md');
  // 시안 OD-08: 고르는 칸 · 이유 칸 · 탭 없이 정리할 항목과 ‘반영’ 하나만 보입니다.
  assert.equal(await itemCount(), 1);
  assert.equal(
    await js(
      "document.querySelectorAll('[data-workspace-page]:not([hidden]) input[type=checkbox], [data-workspace-page]:not([hidden]) textarea, [data-workspace-page]:not([hidden]) [role=tab]').length",
    ),
    0,
  );
  assert.ok((await pageText()).includes('반려된 관계'));
  assert.ok(
    (await pageText()).includes('판단할 것 0 · 바로 반영할 수 있습니다'),
  );
  assert.ok((await pageText()).includes('그대로인 관계'));
  if (process.env.WIKI_A11Y === '1') {
    window.setContentSize(320, 900);
    await auditAccessibility(window, 'cleanup-preview-narrow', {
      textSpacing: true,
    });
    window.setContentSize(1280, 900);
  }
  if (process.env.WIKI_CLEANUP_CAPTURE_DIR) {
    await js(
      "(() => {localStorage.setItem('llm-wiki.theme-preference','light');window.dispatchEvent(new StorageEvent('storage',{key:'llm-wiki.theme-preference'}));})()",
    );
    await until(
      "document.querySelector('.wiki-theme').dataset.wikiTheme === 'light'",
    );
    window.setContentSize(1296, 820);
    await until('innerWidth===1296 && innerHeight===820');
  }
  await capture('preview');
  window.setContentSize(480, 740);
  await until(
    "document.querySelector('[data-workspace-page]:not([hidden])').scrollWidth <= document.querySelector('[data-workspace-page]:not([hidden])').clientWidth",
  );
  await capture('preview-narrow');
  window.setContentSize(1280, 900);
  await back();
  await js(
    "(() => { localStorage.setItem('llm-wiki.theme-preference','dark'); window.dispatchEvent(new StorageEvent('storage',{key:'llm-wiki.theme-preference'})); })()",
  );
  await openCleanup();
  await until(
    "document.querySelector('.wiki-theme').dataset.wikiTheme === 'dark'",
  );
  assert.notEqual(
    await js(
      "getComputedStyle(document.querySelector('[data-workspace-page]:not([hidden])')).backgroundColor",
    ),
    'rgb(255, 255, 255)',
  );
  await capture('preview-dark');
  await auditAccessibility(window, 'cleanup-preview-dark');
  await back();
  await js(
    "(() => { localStorage.setItem('llm-wiki.theme-preference','light'); window.dispatchEvent(new StorageEvent('storage',{key:'llm-wiki.theme-preference'})); })()",
  );
  await openCleanup();
  await settled();
  const before = writes;
  await js(
    "(() => { const b = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === '반영' && b.getBoundingClientRect().width > 0); b.click(); b.click(); })()",
  );
  await toastShown('관계 1개를 정리했습니다', 'cleanup.md');
  assert.equal(writes, before + 1);
  await auditAccessibility(window, 'cleanup-applied-light');
  await until(
    "document.querySelector('[data-workspace-page]:not([hidden])').innerText.includes('정리할 것 없음')",
  );
  const raw = await js(
    `(async () => { const c = await window.wiki.connection.getState(); const r = await window.wiki.knowledge.read({connectionId:c.data.connectionId, document:'cleanup.md'}); return r.ok && {raw:r.data.claims.length, current:r.data.currentClaims.length}; })()`,
  );
  assert.deepEqual(raw, { raw: 2, current: 1 });
  pass(
    'real preview, one-click apply with fixed reason, duplicate-click guard, current list refresh and raw claims retained',
  );
  await undoFromToast();
  await toastShown('정리를 되돌렸습니다');
  await until(
    "document.querySelectorAll('[data-workspace-page]:not([hidden]) [data-slot=cleanup-item]').length === 1",
  );
  pass('toast undo restores the current list');

  await preview('past.md');
  assert.ok(
    (await pageText()).includes('근거 문장이 바뀌어 지난 판단이 맞지 않음'),
  );
  await click('반영');
  await toastShown('관계 1개를 정리했습니다', 'past.md');
  pass('previous-generation review is archived without current approval');
  failPreview = true;
  await preview('empty.md');
  await until(
    "document.querySelector('[data-workspace-page]:not([hidden]) [role=alert]')?.innerText.includes('처리하지 못했습니다')",
  );
  failPreview = false;
  await click('다시 확인');
  await settled();
  pass('transport failure is not shown as empty success');
  assert.ok((await pageText()).includes('정리할 것 없음'));
  assert.equal(await itemCount(), 0);
  pass('empty preview shows nothing to clean');

  await preview('candidate.md');
  assert.ok((await pageText()).includes('반려된 연결 후보'));
  pass('rejected AI candidate is named as a candidate');

  await preview('many.md');
  assert.equal(await itemCount(), 50);
  assert.ok((await pageText()).includes('일부 결과'));
  await click('다음 정리 대상 읽기');
  await until(
    "document.querySelectorAll('[data-workspace-page]:not([hidden]) [data-slot=cleanup-item]').length === 53",
  );
  assert.ok((await pageText()).includes('한 번에 50개까지 반영합니다'));
  pass(
    'actual cursor pagination shows the incomplete range and the apply limit',
  );

  await preview('cleanup.md');
  loseNext = true;
  const lostBefore = writes;
  await click('반영');
  await until(
    "document.querySelector('[data-workspace-page]:not([hidden]) [role=alert]')?.innerText.includes('저장 결과 확인 필요')",
  );
  await back();
  await openCleanup();
  assert.ok(
    await js(
      "document.querySelector('[data-workspace-page]:not([hidden]) [role=alert]')?.innerText.includes('저장 결과 확인 필요')",
    ),
  );
  await click('저장 결과 확인');
  await toastShown('관계 1개를 정리했습니다', 'cleanup.md');
  assert.equal(writes, lostBefore + 1);
  pass(
    'lost mutation response survives close and is resolved by receipt GET without a second write',
  );
  await undoFromToast();
  await toastShown('정리를 되돌렸습니다');
  await until(
    "document.querySelectorAll('[data-workspace-page]:not([hidden]) [data-slot=cleanup-item]').length === 1",
  );
  await js(
    `(async () => { const c = (await window.wiki.connection.getState()).data; const d = (await window.wiki.documents.content({connectionId:c.connectionId,document:'cleanup.md'})).data; const saved = await window.wiki.workspace.execute({connectionId:c.connectionId,expectedScope:{userId:c.userId,tenant:c.selection.tenant,profileId:c.selection.profile,policyRevision:c.policyRevision,accessRevision:c.accessRevision},operation:'saveDocument',input:{document:'cleanup.md',content:d.content+'Changed after preview.\\n',expected_revision:d.revision}}); if(!saved.ok) throw new Error('Isolated document change failed'); })()`,
  );
  await click('반영');
  await until(
    "document.querySelector('[data-workspace-page]:not([hidden]) [role=alert]')?.innerText.includes('자료가 변경되었습니다')",
  );
  assert.equal(await itemCount(), 0);
  pass(
    'real source revision conflict discards stale preview and requires a fresh check',
  );

  await click('다시 확인');
  await settled();
  loseBeforeSend = true;
  const unconfirmedWrites = writes;
  await click('반영');
  await until(
    "document.querySelector('[data-workspace-page]:not([hidden]) [role=alert]')?.innerText.includes('저장 결과 확인 필요')",
  );
  await click('저장 결과 확인');
  await until(
    "document.querySelector('[data-workspace-page]:not([hidden]) [role=alert]')?.innerText.includes('저장 기록이 아직 없습니다')",
  );
  assert.equal(writes, unconfirmedWrites + 1);
  assert.ok(
    await js(
      "document.querySelector('[data-workspace-page]:not([hidden]) select').disabled",
    ),
  );
  pass(
    'receipt 404 retains unresolved request and never treats missing receipt as cancellation',
  );
  await back();
  await js('document.querySelector(\'a[href="#/documents"]\').click()');
  await until(
    '!document.querySelector(\'[aria-label="온톨로지 탐색"]\')?.getBoundingClientRect().width',
  );
  await js('document.querySelector(\'a[href="#/ontology"]\').click()');
  await openCleanup();
  await js(
    "(() => { const select=document.querySelector('[data-workspace-page]:not([hidden]) select'); select.value='cleanup.md'; select.dispatchEvent(new Event('change',{bubbles:true})); })()",
  );
  await until(
    "document.querySelector('[data-workspace-page]:not([hidden]) [role=alert]')?.innerText.includes('저장 기록이 아직 없습니다')",
  );
  pass(
    'unresolved cleanup receipt survives navigation to another menu and back',
  );
  await js('window.wiki.connection.disconnect()');
  await js(
    `window.wiki.connection.authenticate(${JSON.stringify({ name: 'Clean Up 검증', serverUrl, mode: 'login' })})`,
  );
  window.reload();
  await until(
    "document.querySelector('[data-workspace-page]:not([hidden]) h2')?.textContent === '관계 정리'",
  );
  await preview('cleanup.md');
  delayNextPreview = true;
  await selectDocument('past.md');
  for (let i = 0; i < 100 && !releasePreview; i += 1)
    await new Promise<void>((resolve: () => void): void => {
      setTimeout(resolve, 50);
    });
  assert.ok(releasePreview);
  await js('window.wiki.connection.disconnect()');
  releasePreview();
  await until("!document.querySelector('[data-workspace-page]:not([hidden])')");
  pass('late preview after logout cannot restore previous account data');

  const policyPath = join(root, 'server/.local/tenancy/access.json');
  assert.equal(await realpath(policyPath), policyPath);
  const policy = JSON.parse(await readFile(policyPath, 'utf8'));
  for (const user of Object.values(policy.users)) {
    if (typeof user === 'object' && user !== null && 'memberships' in user) {
      const memberships = user.memberships;
      if (
        typeof memberships === 'object' &&
        memberships !== null &&
        'sdv-platform' in memberships
      ) {
        const membership = memberships['sdv-platform'];
        if (
          typeof membership === 'object' &&
          membership !== null &&
          'permissions' in membership
        )
          membership.permissions = ['read'];
      }
    }
  }
  await writeFile(`${policyPath}.test`, JSON.stringify(policy));
  await rename(`${policyPath}.test`, policyPath);
  // 새 페이지 수명은 실제 read-only 로그인 상태에서 시작합니다.
  await js(
    `window.wiki.connection.authenticate(${JSON.stringify({ name: 'Clean Up 검증', serverUrl, mode: 'login' })})`,
  );
  window.reload();
  await until(
    "document.querySelector('[data-workspace-page]:not([hidden]) h2')?.textContent === '관계 정리'",
  );
  await preview('cleanup.md');
  assert.ok((await pageText()).includes('관계 판단 · 정리 권한이 없습니다'));
  assert.equal(
    await js(
      "[...document.querySelectorAll('[data-workspace-page]:not([hidden]) button')].some(b => b.textContent.trim() === '반영')",
    ),
    false,
  );
  pass('actual read-only permission allows preview but no apply');
}

/** Electron ready는 모듈 평가가 끝난 뒤 발생하므로 최상위 await로 막지 않습니다. */
async function run(): Promise<void> {
  try {
    await verify();
  } catch (error: unknown) {
    console.error(error);
    process.exitCode = 1;
  } finally {
    globalThis.fetch = originalFetch;
    for (const opened of windows) opened.destroy();
    await stop?.();
    app.exit(process.exitCode ? 1 : 0);
  }
}
void run();
