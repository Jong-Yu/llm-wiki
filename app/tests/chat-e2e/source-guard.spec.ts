import { execFileSync } from 'node:child_process';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ElectronApplication, Page } from '@playwright/test';
import { expect, test } from './fixtures';

const projectRoot = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../..',
);
const python = join(projectRoot, '.venv/bin/python');
// 모두 이 검사에서 지어낸 값입니다.
const SECRET = 'Zx9!synthetic-7Qk';
const RESIDENT = '900101-1234568';
const MASKED_NOTICE =
  '비밀번호·인증키·주민등록번호 값을 가린 글을 원본으로 등록했습니다.';
const UNREAD_NOTICE = /읽지 못한 부분에는 .* 값이 있는지 확인하지 못했습니다/;

/** 표와 본문에 지정한 값을 넣은 Word 파일을 만듭니다. */
function writeDocx(path: string, password: string, resident: string): void {
  execFileSync(python, [
    '-c',
    `import sys, docx
d = docx.Document(); d.add_heading("접속 안내", 1)
d.add_paragraph("점검은 매주 화요일에 합니다.")
t = d.add_table(rows=2, cols=2)
for cell, text in zip([c for r in t.rows for c in r.cells], ["항목", "값", "비밀번호", sys.argv[2]]): cell.text = text
d.add_paragraph("담당자 주민등록번호: " + sys.argv[3])
d.save(sys.argv[1])`,
    path,
    password,
    resident,
  ]);
}

/** 압축된 Word 안까지 풀어, 값이 들어 있는 파일 이름을 찾습니다. */
function filesWith(root: string, values: string[]): string[] {
  return JSON.parse(
    execFileSync(
      python,
      [
        '-c',
        `import json, os, sys, zipfile
values = [v.encode() for v in sys.argv[2:]]; found = []
for folder, _, names in os.walk(sys.argv[1]):
    for name in names:
        path = os.path.join(folder, name)
        if not os.path.isfile(path): continue
        parts = [open(path, "rb").read()]
        if zipfile.is_zipfile(path): parts += [zipfile.ZipFile(path).read(n) for n in zipfile.ZipFile(path).namelist()]
        if any(v in p for v in values for p in parts): found.append(os.path.relpath(path, sys.argv[1]))
print(json.dumps(found))`,
        root,
        ...values,
      ],
      { encoding: 'utf8' },
    ),
  ) as string[];
}

/** 운영체제 파일 선택 창 대신 지정한 파일을 고르고 등록 단추까지 누릅니다. */
async function register(
  application: ElectronApplication,
  page: Page,
  path: string,
): Promise<void> {
  await application.evaluate(({ dialog }, file: string): void => {
    dialog.showOpenDialog =
      async (): Promise<Electron.OpenDialogReturnValue> => ({
        canceled: false,
        filePaths: [file],
      });
  }, path);
  await page.evaluate((): void => {
    window.location.hash = '#/register';
  });
  await page.getByRole('button', { name: /파일 고르기/ }).click();
  await page.getByRole('button', { name: '1개 등록' }).click();
}

test('비밀번호가 든 Word 파일은 가린 글만 서버에 올린다', async ({
  launch,
  openChat,
  workRoot,
  app,
}, testInfo) => {
  const page = await launch();
  await openChat(page);
  const path = testInfo.outputPath('접속 안내.docx');
  writeDocx(path, SECRET, RESIDENT);
  expect(filesWith(testInfo.outputDir, [SECRET, RESIDENT])).toHaveLength(1);
  await register(app(), page, path);
  // 이 시험 서버에는 규약과 AI가 없어 등록 뒤 처리는 진행되지 않습니다. 보관한 원본만 확인합니다.
  await expect
    .poll(
      (): string[] =>
        filesWith(join(workRoot, 'server/data'), ['비밀번호 가림']),
      { timeout: 60_000 },
    )
    .not.toEqual([]);
  // 가렸다는 사실을 실제로 열리는 등록 진행 화면에서 알립니다. 화면을 다시 열어도 남아 있어야 합니다.
  await expect(page.getByText(MASKED_NOTICE)).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('masked.png') });
  await page.reload();
  await expect(page.getByText(MASKED_NOTICE)).toBeVisible();
  // 서버와 이 PC의 앱 폴더 어디에도 값이 남지 않습니다.
  expect(filesWith(workRoot, [SECRET, RESIDENT])).toEqual([]);
});

test('값이 없는 Word 파일은 원본 그대로 올린다', async ({
  launch,
  openChat,
  workRoot,
  app,
}, testInfo) => {
  const page = await launch();
  await openChat(page);
  const path = testInfo.outputPath('점검 안내.docx');
  writeDocx(path, '', '');
  await register(app(), page, path);
  await expect
    .poll(
      (): string[] =>
        filesWith(join(workRoot, 'server/data'), ['word/document.xml']),
      { timeout: 60_000 },
    )
    .not.toEqual([]);
  await expect(
    page.getByText('Word는 변환한 글을 원본과 직접 대조하는 단계가 없습니다'),
  ).toBeVisible();
  await expect(page.getByText(MASKED_NOTICE)).toHaveCount(0);
  await expect(page.getByText(UNREAD_NOTICE)).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath('clean.png') });
});

test('읽지 못한 부분은 값이 있는지 확인하지 못했다고 알린다', async ({
  launch,
  openChat,
  app,
}, testInfo) => {
  const page = await launch();
  await openChat(page);
  const path = testInfo.outputPath('도면.png');
  // 글자가 없는 도형 그림은 등록되지만 읽은 글이 없습니다.
  execFileSync(python, [
    '-c',
    `import sys
from PIL import Image, ImageDraw
image = Image.new("RGB", (900, 600), "white"); draw = ImageDraw.Draw(image)
draw.rectangle((80, 80, 400, 300), outline="black", width=5); draw.ellipse((500, 200, 800, 500), fill="gray")
image.save(sys.argv[1])`,
    path,
  ]);
  await register(app(), page, path);
  await expect(page.getByText(UNREAD_NOTICE)).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText(MASKED_NOTICE)).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath('unread.png') });
});
