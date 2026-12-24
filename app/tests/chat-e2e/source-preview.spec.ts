import { execFileSync } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';

const projectRoot = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../..',
);
/** 실제 파일 하나를 추가로 확인할 때만 지정합니다. 사본이 격리 서버에만 들어갑니다. */
const extra = process.env.WIKI_PREVIEW_FILE;

/** 격리 서버의 자료 폴더에 형식별 원본을 보관하고 식별자를 돌려줍니다. */
function seedSources(workRoot: string): Record<string, string> {
  return JSON.parse(
    execFileSync(
      join(projectRoot, '.venv/bin/python'),
      [
        join(projectRoot, 'app/tests/source-visual-previews/seed_sources.py'),
        join(workRoot, 'server/data/sdv-platform'),
        ...(extra ? [extra] : []),
      ],
      {
        cwd: projectRoot,
        env: { ...process.env, PYTHONPATH: projectRoot },
        encoding: 'utf8',
      },
    ),
  ) as Record<string, string>;
}

/** 원본 상세 주소를 열고 첫 그림이 실제로 그려질 때까지 기다립니다. */
async function openSource(page: Page, sourceId: string): Promise<void> {
  await page.evaluate((id: string): void => {
    window.location.hash = `#/source?sourceId=${id}`;
  }, sourceId);
}

test('원본 화면에서 형식마다 쪽을 넘겨 본다', async ({
  launch,
  openChat,
  workRoot,
}, testInfo) => {
  const page = await launch();
  await openChat(page);
  const sources = seedSources(workRoot);
  const expected: [string, string, number][] = [
    ['fixture.pptx', '슬라이드', 3],
    ['fixture.docx', '페이지', 2],
    ['fixture.xlsx', '인쇄 페이지', 1],
    ['fixture.pdf', '페이지', 2],
    ['fixture.png', '이미지', 1],
  ];
  for (const [name, unit, count] of expected) {
    await openSource(page, sources[name]);
    const first = page.getByRole('img', { name: `원본 ${unit} 1` });
    await expect(first, name).toBeVisible({ timeout: 40_000 });
    await expect(page.getByText(`/ ${count}`, { exact: true })).toBeVisible();
    if (count > 1) {
      await page.getByRole('button', { name: `다음 ${unit}` }).click();
      await expect(
        page.getByRole('img', { name: `원본 ${unit} 2` }),
      ).toBeVisible();
    }
    expect(
      await page
        .getByRole('region', { name: `원본 ${unit} 보기` })
        .getByRole('img')
        .evaluate(
          (image: HTMLImageElement): boolean =>
            image.complete && image.naturalWidth > 0,
        ),
    ).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`${name}.png`) });
  }
});

test('쪽 번호·연속 넘기기를 처리하고 화면을 떠나면 임시 사본을 지운다', async ({
  launch,
  openChat,
  workRoot,
}, testInfo) => {
  const page = await launch();
  await openChat(page);
  const sources = seedSources(workRoot);
  // 범위를 벗어난 번호는 현재 쪽으로 되돌립니다.
  await openSource(page, sources['fixture.pptx']);
  const number = page.getByRole('spinbutton', { name: '슬라이드 번호' });
  await expect(number).toHaveValue('1', { timeout: 40_000 });
  await number.fill('99');
  await number.press('Enter');
  await expect(number).toHaveValue('1');
  // 연달아 눌러도 마지막 쪽이 표시됩니다.
  await page.getByRole('button', { name: '다음 슬라이드' }).dblclick();
  await expect(
    page.getByRole('img', { name: '원본 슬라이드 3' }),
  ).toBeVisible();
  // 다른 화면에 다녀와도 보던 쪽을 다시 엽니다.
  await openSource(page, sources['fixture.png']);
  await expect(page.getByRole('img', { name: '원본 이미지 1' })).toBeVisible();
  await openSource(page, sources['fixture.pptx']);
  await expect(page.getByRole('img', { name: '원본 슬라이드 3' })).toBeVisible({
    timeout: 40_000,
  });
  // 열 수 없는 파일은 이유와 함께 원본을 받을 길을 남깁니다.
  await openSource(page, sources['broken.pdf']);
  const failure = page
    .getByRole('alert')
    .filter({ hasText: 'PDF를 표시하지 못했습니다' });
  await expect(failure).toBeVisible();
  await expect(
    failure.getByRole('button', { name: '원본 내려받기' }),
  ).toBeEnabled();
  await page.screenshot({ path: testInfo.outputPath('failure.png') });
  await page.getByRole('link', { name: 'AI 채팅' }).click();
  const run = (await readdir(workRoot)).find((name: string): boolean =>
    name.startsWith('run-'),
  );
  await expect
    .poll(async (): Promise<string[]> =>
      readdir(join(workRoot, run ?? '', 'user/source-previews')),
    )
    .toEqual([]);
});

test('지정한 실제 파일을 끝 쪽까지 연다', async ({
  launch,
  openChat,
  workRoot,
}, testInfo) => {
  test.skip(!extra, 'WIKI_PREVIEW_FILE이 있을 때만 확인합니다.');
  const page = await launch();
  await openChat(page);
  const sources = seedSources(workRoot);
  const name = (extra ?? '').split('/').at(-1) ?? '';
  await openSource(page, sources[name]);
  await expect(
    page.getByText('원본 미리보기를 준비하고 있습니다…'),
  ).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('loading.png') });
  const image = page
    .getByRole('region', { name: /^원본 .* 보기$/ })
    .getByRole('img');
  await expect(image).toBeVisible({ timeout: 70_000 });
  await page.screenshot({ path: testInfo.outputPath('first.png') });
  const number = page.getByRole('spinbutton');
  const last = await number.getAttribute('max');
  await number.fill(last ?? '');
  await number.press('Enter');
  await expect(image).toHaveAttribute('alt', new RegExp(` ${last}$`));
  await page.screenshot({ path: testInfo.outputPath('last.png') });
});
