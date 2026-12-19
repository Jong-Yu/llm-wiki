// 시안 상태를 찍습니다: node ds-cap.mjs ID... (화면키는 자동)
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
const require = createRequire(
  fileURLToPath(new URL('../../', import.meta.url)) + 'package.json',
);
const { chromium } = require('@playwright/test');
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
const want = ids.length ? ids : screens.flatMap(([, s]) => s);
for (const id of want) {
  const key = screens.find(([, s]) => s.includes(id))?.[0];
  if (!key) {
    console.log('no', id);
    continue;
  }
  await page.evaluate((h) => {
    location.hash = h;
  }, `${key}--${id}`);
  await page.waitForTimeout(350);
  const frame = page.locator('div[style*="translateZ"]').first();
  try {
    await frame.screenshot({ path: `${root}/design/${id}.png` });
  } catch (e) {
    console.log('fail', id, e.message.slice(0, 80));
  }
}
await browser.close();
