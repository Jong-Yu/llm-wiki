// 실제 화면 컴포넌트를 기존 시험의 임시 데이터 장치(tests/*/renderer)로 띄워 캡처합니다.
// 실제 흐름으로 만들기 어려운 상태(내용 확인 작업면·관계 비교·분석 작업 상세 등)를 채웁니다.
// 사용법: node tests/screen-catalog/harness.mjs <출력 폴더> [ID 접두어...]
import { chromium } from '@playwright/test';
import react from '@vitejs/plugin-react';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'vite';
import { collectElements } from './elements.mjs';
import { harnessScenarios } from './harness-scenarios.mjs';

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const output = resolve(process.argv[2] ?? 'test-results/screen-catalog-harness');
const filters = process.argv.slice(3);
const wanted = (id) => filters.length === 0 || filters.some((prefix) => id.startsWith(prefix));
await mkdir(output, { recursive: true });
const temporary = await mkdtemp('/private/tmp/wiki-screen-catalog-harness-');

/** 시험 장치의 진입 파일을 한 HTML로 묶습니다. 운영 서버·AI는 쓰지 않습니다. */
async function bundle(entry, mode = 'production') {
  const built = await build({
    configFile: false,
    root: dirname(entry),
    base: './',
    logLevel: 'error',
    plugins: [react()],
    resolve: {
      alias: {
        '@renderer': join(appRoot, 'src/renderer'),
        '@contracts': join(appRoot, 'src/shared/contracts'),
        '@main': join(appRoot, 'src/main'),
      },
    },
    define: { 'process.env.NODE_ENV': JSON.stringify(mode) },
    build: {
      write: false,
      assetsInlineLimit: 1_000_000,
      lib: { entry, name: 'ScreenCatalogHarness', formats: ['iife'] },
    },
  });
  const parts = (Array.isArray(built) ? built : [built]).flatMap((item) => item.output);
  const scripts = parts.filter((part) => part.type === 'chunk').map((part) => part.code).join('\n');
  const css = parts
    .filter((part) => part.type === 'asset' && part.fileName.endsWith('.css'))
    .map((part) => part.source)
    .join('\n');
  const file = join(temporary, `${entry.split('/').slice(-2).join('-')}.html`);
  await writeFile(
    file,
    `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>화면 목록 임시 데이터</title><style>body{margin:0;height:100vh}#root{height:100%}.preview-toolbar{display:none!important}${css}</style></head><body data-wiki-theme="light"><div id="root"></div><script>${scripts.replaceAll('</script', '<\\/script')}</script></body></html>`,
  );
  return pathToFileURL(file).href;
}

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const context = await browser.newContext({
  viewport: { width: 1280, height: 900 },
  deviceScaleFactor: 2,
  locale: 'ko-KR',
});
const manifest = [];
const failures = [];
const built = new Map();
try {
  for (const group of harnessScenarios) {
    const scenarios = group.scenarios.filter((scenario) => wanted(scenario.id));
    if (scenarios.length === 0) continue;
    if (!built.has(group.entry))
      built.set(group.entry, await bundle(join(appRoot, group.entry), group.mode));
    const base = built.get(group.entry);
    for (const scenario of scenarios) {
      const page = await context.newPage();
      page.setDefaultTimeout(8000);
      page.on('dialog', (dialog) => dialog.accept());
      page.on('pageerror', (error) => process.stderr.write(`화면 오류 ${scenario.id}: ${error.message}\n`));
      try {
        await page.goto(`${base}${scenario.query ?? group.query ?? ''}#${scenario.route ?? group.route ?? '/'}`);
        await page.waitForTimeout(600);
        if (scenario.act) await scenario.act(page, { base });
        await page.waitForTimeout(scenario.settle ?? 900);
        const file = `${scenario.id}.png`;
        await page.screenshot({ path: join(output, file), animations: 'disabled', caret: 'hide' });
        if (process.env.CATALOG_ELEMENTS)
          await writeFile(join(output, `${scenario.id}.elements.json`), JSON.stringify(await page.evaluate(collectElements)));
        manifest.push({
          id: scenario.id,
          group: scenario.group,
          screen: scenario.screen,
          state: scenario.state,
          route: scenario.route ?? group.route ?? null,
          kind: scenario.kind ?? 'state',
          data: 'fixture',
          note: `임시 데이터 장치(${group.entry.split('/')[1]})로 띄운 실제 화면 컴포넌트입니다.${scenario.note ? ` ${scenario.note}` : ''}`,
          file,
        });
      } catch (error) {
        failures.push({ id: scenario.id, message: String(error?.message ?? error).slice(0, 400) });
        process.stderr.write(`실패 ${scenario.id}: ${error?.message ?? error}\n`);
      } finally {
        await page.close();
      }
    }
  }
} finally {
  await writeFile(join(output, 'manifest.json'), JSON.stringify({ manifest, failures }, null, 2));
  await browser.close();
  await rm(temporary, { recursive: true, force: true });
  process.stdout.write(`임시 데이터 캡처 ${manifest.length}장 · 실패 ${failures.length}건 → ${output}\n`);
}
