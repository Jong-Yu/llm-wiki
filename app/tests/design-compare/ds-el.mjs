import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { writeFileSync } from 'node:fs';
const require = createRequire(
  fileURLToPath(new URL('../../', import.meta.url)) + 'package.json',
);
const { chromium } = require('@playwright/test');
const { collectElements } = await import(
  fileURLToPath(new URL('../../', import.meta.url)) +
    'tests/screen-catalog/elements.mjs'
);
const root = process.env.DESIGN_COMPARE_DIR
  ? process.env.DESIGN_COMPARE_DIR + '/ds'
  : (() => {
      throw new Error('DESIGN_COMPARE_DIR 를 지정하세요');
    })();
const ids = process.argv.slice(2);
const browser = await chromium.launch({
  ...(process.env.CHROMIUM_PATH
    ? { executablePath: process.env.CHROMIUM_PATH }
    : {}),
});
const page = await browser.newPage({
  viewport: { width: 1280 + 288 + 64, height: 1000 },
});
await page.goto(`file://${root}/src/llmwiki-shadcn/dist/index.html`);
const screens = await page.evaluate(() => window.__screens);
for (const id of ids) {
  const key = screens.find(([, s]) => s.includes(id))?.[0];
  await page.evaluate((h) => {
    location.hash = h;
  }, `${key}--${id}`);
  await page.waitForTimeout(500);
  const box = await page
    .locator('div[style*="translateZ"]')
    .first()
    .boundingBox();
  const fn = new Function(`return (${collectElements.toString()})()`);
  const r = await page.evaluate(`(${collectElements.toString()})()`);
  r.frame = box;
  writeFileSync(`${root}/el-${id}.json`, JSON.stringify(r));
  console.log(id, box);
}
await browser.close();
