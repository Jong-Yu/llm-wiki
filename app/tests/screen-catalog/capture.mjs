// 실제 Electron 앱의 모든 화면·상태를 격리 자료로 띄워 캡처합니다.
// 사용법: node tests/screen-catalog/capture.mjs <출력 폴더> [ID 접두어 필터...]
// 먼저 `npx electron-vite build --config config/electron.vite.config.ts`로 out/을 최신화해야 합니다.
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import {
  adminFixture,
  appRoot,
  createRoot,
  launchApp,
  makeFixtures,
  prepareFakeAi,
  queueFiles,
  resize,
  seed,
  setRules,
  startServer,
} from './runtime.mjs';
import { authScenarios, scenarios } from './scenarios.mjs';
import { collectElements, collectLayerLeaks } from './elements.mjs';

const output = resolve(process.argv[2] ?? 'test-results/screen-catalog');
const filters = process.argv.slice(3);
const wanted = (id) => filters.length === 0 || filters.some((prefix) => id.startsWith(prefix));
await mkdir(output, { recursive: true });

const root = await createRoot();
const server = await startServer(root);
const cli = await prepareFakeAi(root);
const files = await makeFixtures(root);
// 긴 촬영 도중 out/을 다시 빌드해도 이 실행에서 읽는 HTML과 자산은 같은 빌드로 유지합니다.
const builds = join(appRoot,'test-results');
await mkdir(builds,{recursive:true});
const build = await mkdtemp(join(builds,'.screen-catalog-'));
await cp(join(appRoot,'out'), build, {recursive:true});
const { application, page } = await launchApp(root, cli, undefined, build);
page.setDefaultTimeout(8000);
const manifest = [];
const failures = [];

/** 상태를 고정하기 위해 주소를 바꾼 뒤 새로 읽어 이전 화면 인스턴스를 남기지 않습니다. */
async function open(route) {
  await page.evaluate((hash) => {
    window.location.hash = hash;
    window.location.reload();
  }, route);
  await page.waitForLoadState('domcontentloaded');
  await page.waitForTimeout(400);
}

/** 사용자의 화면 확대(⌘+)와 같은 배율을 적용합니다. 창 최소 폭이 960px이라 좁은 배치는 확대로만 나타납니다. */
async function zoom(factor) {
  await application.evaluate(({ BrowserWindow }, value) => {
    BrowserWindow.getAllWindows()[0]?.webContents.setZoomFactor(value);
  }, factor);
}

/** 화면이 안정될 때까지 기다린 뒤 캡처하고 목록에 기록합니다. */
async function capture(scenario) {
  const file = `${scenario.id}.png`;
  if(!await page.evaluate(()=>document.body.innerText.trim().length>0 || !!document.querySelector('[role="status"],[aria-busy="true"]'))){
    throw new Error('화면 내용이 비어 있습니다.');
  }
  if (scenario.zoom) {
    // 확대 배율에서는 Playwright 화면 크기 계산이 어긋나므로 Electron 창을 직접 캡처합니다.
    const png = await application.evaluate(async ({ BrowserWindow }) => {
      const image = await BrowserWindow.getAllWindows()[0].webContents.capturePage();
      return image.toPNG().toString('base64');
    });
    await writeFile(join(output, file), Buffer.from(png, 'base64'));
  } else {
    await page.screenshot({ path: join(output, file), animations: 'disabled', caret: 'hide' });
    // CATALOG_GUTTER=1이면 화면 본문(현재 화면 칸)과 첫 내용 사이 여백을 재어 남깁니다(페이지 여백 검수용).
    if (process.env.CATALOG_GUTTER) gutters[scenario.id] = await page.evaluate(measureGutter);
    // 확대 장면은 좌표가 사진과 어긋나므로 요소 수집에서 뺍니다.
    // CATALOG_LEAKS=1이면 층 밖 옛 규칙이 Tailwind 유틸리티를 덮는 곳을 남깁니다(시안 클래스 무시 검사).
    if (process.env.CATALOG_LEAKS)
      await writeFile(join(output, `${scenario.id}.leaks.json`), JSON.stringify(await page.evaluate(collectLayerLeaks), null, 1));
    if (process.env.CATALOG_ELEMENTS)
      await writeFile(join(output, `${scenario.id}.elements.json`), JSON.stringify(await page.evaluate(collectElements)));
  }
  manifest.push({
    id: scenario.id,
    group: scenario.group,
    screen: scenario.screen,
    state: scenario.state,
    route: scenario.route ?? null,
    kind: scenario.kind ?? 'state',
    data: scenario.data ?? 'real',
    note: scenario.note ?? '',
    file,
  });
}

const gutters = {};

/** 현재 화면 칸 안에서 보이는 내용(글자·테두리·배경)이 시작하는 왼쪽·위 거리(px)를 잽니다. */
function measureGutter() {
  const slot = document.querySelector('[data-workspace-route][data-active="true"]');
  if (!slot) return null;
  const box = slot.getBoundingClientRect();
  // 본문 카드와 같은 바탕색은 눈에 보이는 경계가 아니므로 셈에서 뺍니다.
  const canvas = getComputedStyle(document.getElementById('app-content') ?? slot).backgroundColor;
  let left = Infinity;
  let top = Infinity;
  for (const element of slot.querySelectorAll('*')) {
    const rect = element.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) continue;
    const style = getComputedStyle(element);
    if (style.visibility === 'hidden' || style.display === 'contents') continue;
    const painted =
      [...element.childNodes].some((node) => node.nodeType === 3 && node.textContent.trim()) ||
      parseFloat(style.borderLeftWidth) > 0 ||
      parseFloat(style.borderTopWidth) > 0 ||
      (style.backgroundColor !== 'rgba(0, 0, 0, 0)' && style.backgroundColor !== canvas) ||
      ['svg', 'img', 'input', 'textarea', 'canvas'].includes(element.tagName.toLowerCase());
    if (!painted) continue;
    left = Math.min(left, rect.left - box.left);
    top = Math.min(top, rect.top - box.top);
  }
  return { left: Math.round(left), top: Math.round(top), width: Math.round(box.width) };
}

/** 시나리오 하나를 실행합니다. 실패해도 나머지 캡처를 계속하고 실패 목록에 남깁니다. */
// CATALOG_SIZE=1296x820처럼 주면 크기를 정하지 않은 장면을 그 창 크기로 찍습니다(시안과 같은 크기로 겹쳐 보기).
const forcedSize = process.env.CATALOG_SIZE
  ? (([width, height]) => ({ width, height }))(process.env.CATALOG_SIZE.split('x').map(Number))
  : null;
async function run(scenario, context) {
  const shoot = wanted(scenario.id);
  if (!shoot && !scenario.required) return;
  const size = scenario.size ?? (shoot ? forcedSize : null);
  try {
    const rules = typeof scenario.rules === 'function' ? scenario.rules(context) : scenario.rules;
    await setRules(application, rules ?? {});
    if (size) {
      await resize(application, size);
      await page.waitForTimeout(500);
    }
    if (scenario.zoom) await zoom(scenario.zoom);
    if (scenario.files) await queueFiles(application, scenario.files);
    if (scenario.route) await open(scenario.route);
    if (scenario.act) await scenario.act(page, context);
    if (scenario.pause) await page.waitForTimeout(scenario.pause);
    if (shoot) {
      await page.waitForTimeout(scenario.settle ?? 900);
      await capture(scenario);
    }
    if (scenario.after) await scenario.after(page, context);
  } catch (error) {
    failures.push({ id: scenario.id, message: String(error?.message ?? error).slice(0, 400) });
    // 실패 원인을 다시 실행하지 않고 볼 수 있게 그 순간의 화면을 남깁니다(목록에는 넣지 않음).
    if (shoot) await page.screenshot({ path: join(output, `${scenario.id}.fail.png`) }).catch(() => undefined);
    process.stderr.write(`실패 ${scenario.id}: ${error?.message ?? error}\n`);
  } finally {
    if (size) await resize(application, { width: 1280, height: 900 });
    if (scenario.zoom) await zoom(1);
    // 장면이 고르지 않은 파일이 남으면 다음 장면의 파일 선택이 엉뚱한 파일을 받으므로 비웁니다.
    await application.evaluate(() => { globalThis.__catalogFiles.length = 0; }).catch(() => undefined);
    await page.keyboard.press('Escape').catch(() => undefined);
  }
}

const context = {
  serverUrl: server.url,
  root,
  application,
  output,
  files,
  tasks: {},
  queue: (paths) => queueFiles(application, paths),
  /** 장면 도중 응답 규칙을 바꿉니다(먼저 화면을 띄운 뒤 갱신만 실패시키는 경우). */
  rules: (rules) => setRules(application, rules),
  /** 가입한 사용자에게 소속과 합성 자료를 준비합니다. */
  seed: async () => {
    const state = await page.evaluate(() => window.wiki.connection.getState());
    if (!state.ok || state.data.status !== 'connected') throw new Error('가입 연결 확인 실패');
    context.sensor = JSON.parse(await seed(root, state.data.userId));
  },
  open,
  /** 관리자 표시·배정 요청 같은 서버 쪽 준비를 합니다. */
  admin: (action, name, note) => adminFixture(root, action, name, note),
};

try {
  await page.waitForTimeout(1500);
  // 고른 장면만 찍을 때는 마지막 장면 뒤의 준비 작업을 하지 않습니다.
  const all = [...authScenarios, ...scenarios];
  const last = all.findLastIndex((scenario) => wanted(scenario.id));
  for (const scenario of all.slice(0, last + 1)) await run(scenario, context);
} finally {
  await writeFile(join(output, 'manifest.json'), JSON.stringify({ manifest, failures }, null, 2));
  if (process.env.CATALOG_GUTTER) await writeFile(join(output, 'gutters.json'), JSON.stringify(gutters, null, 2));
  await application.close().catch(() => undefined);
  await rm(build, {recursive:true,force:true});
  // 가짜 AI 호출 기록은 AI 관련 실패를 진단할 때만 남깁니다.
  if (failures.length) await cp(join(root, 'fake-ai'), join(output, 'fake-ai'), { recursive: true }).catch(() => undefined);
  server.child.kill('SIGTERM');
  await rm(root, { recursive: true, force: true }).catch(() => undefined);
  process.stdout.write(`캡처 ${manifest.length}장 · 실패 ${failures.length}건 → ${output}\n`);
}
