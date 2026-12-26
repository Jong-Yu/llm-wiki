import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { OpenDialogReturnValue, SaveDialogReturnValue } from 'electron';
import { test, expect } from './fixtures';
import { answered, ask, conversation } from './chat';

const PYTHON = '../.venv/bin/python';
const FORM = `import sys
from docx import Document
d=Document(); d.add_heading('{{ 문서명 }}',1)
for t in ('{%p if 대외비 %}','대외비 문서입니다.','{%p endif %}'): d.add_paragraph(t)
t=d.add_table(rows=0,cols=2,style='Table Grid')
for r in (('번호','요건'),('{%tr for r in 요건목록 %}',''),('{{ r.번호 }}','{{ r.요건 }}'),('{%tr endfor %}','')):
    for c,v in zip(t.add_row().cells,r): c.text=v
d.save(sys.argv[1])`;
const ROWS = `import sys,json
from docx import Document
d=Document(sys.argv[1]); print(json.dumps({'rows':[[c.text for c in r.cells] for r in d.tables[0].rows],'text':[p.text for p in d.paragraphs]},ensure_ascii=False))`;

test('반복 표시가 있는 Word 양식을 등록해 40행 산출물로 내려받기', async ({
  launch,
  openChat,
  seedWiki,
  app,
  workRoot,
  shot,
}): Promise<void> => {
  const page = await launch();
  await openChat(page);
  await seedWiki();
  const source = join(workRoot, '요건서.docx');
  const output = join(workRoot, '요건서-결과.docx');
  execFileSync(PYTHON, ['-c', FORM, source]);
  await app().evaluate(
    ({ dialog }, paths: { source: string; output: string }): void => {
      dialog.showOpenDialog = async (): Promise<OpenDialogReturnValue> => ({
        canceled: false,
        filePaths: [paths.source],
      });
      dialog.showSaveDialog = async (): Promise<SaveDialogReturnValue> => ({
        canceled: false,
        filePath: paths.output,
      });
    },
    { source, output },
  );
  await page
    .getByRole('navigation', { name: '기본 메뉴' })
    .getByRole('link', { name: '템플릿', exact: true })
    .click();
  await page
    .getByRole('button', { name: '템플릿 등록', exact: true })
    .first()
    .click();
  await page.getByRole('button', { name: /고르기/ }).click();
  await page.getByRole('textbox', { name: '이름', exact: true }).fill('요건서');
  await page
    .getByRole('textbox', { name: '지침', exact: true })
    .fill('요건을 모두 적으세요.');
  await page.getByRole('button', { name: '저장', exact: true }).click();
  await expect(
    page.getByRole('button', { name: '편집', exact: true }),
    // Word 양식의 첫 장 미리보기를 LibreOffice로 만드는 시간입니다.
  ).toBeVisible({ timeout: 60_000 });
  const preview = page.getByRole('region', { name: '양식에서 읽은 내용' });
  await expect(
    preview.getByRole('columnheader', { name: '요건', exact: true }),
  ).toBeVisible();
  await expect(preview).not.toContainText('---');
  await expect(
    page.getByRole('region', { name: '반복 표와 조건' }),
  ).toContainText('행마다 번호, 요건');
  await shot(page, '반복표-양식');
  await page.getByRole('button', { name: 'AI 채팅에서 사용' }).click();
  await ask(page, '센서 경고 요건서를 작성해 주세요. #반복표');
  const answer = await answered(page);
  const download = answer.getByRole('button', {
    name: '내려받기',
    exact: true,
  });
  await expect(download).toBeVisible({ timeout: 30_000 });
  await shot(page, '반복표-산출물');
  await download.click();
  await expect
    .poll(
      async (): Promise<number> =>
        (await readFile(output).catch((): Buffer => Buffer.alloc(0))).length,
    )
    .toBeGreaterThan(0);
  const result = JSON.parse(
    execFileSync(PYTHON, ['-c', ROWS, output], { encoding: 'utf8' }),
  ) as { rows: string[][]; text: string[] };
  expect(result.rows).toHaveLength(41);
  expect(result.rows[40]).toEqual(['REQ-040', '센서 경고 요건 40']);
  expect(result.text).toEqual(['센서 경고 요건서', '대외비 문서입니다.']);
});

test('채팅 답변의 Mermaid 코드를 그림으로 보여 주고 잘못된 그림은 원문으로 남기기', async ({
  launch,
  openChat,
  seedWiki,
  shot,
}): Promise<void> => {
  const page = await launch();
  const errors: string[] = [];
  page.on('console', (message): void => {
    if (message.type() === 'error') errors.push(message.text());
  });
  await openChat(page);
  await seedWiki();
  await ask(page, '경고 처리 흐름을 그려 주세요. #그림');
  await answered(page);
  const log = conversation(page);
  const image = log.locator('[data-slot="markdown-diagram"] img');
  await expect(image).toHaveCount(1);
  await expect(image).toBeVisible();
  expect(
    await image.evaluate(
      (element): number => (element as HTMLImageElement).naturalWidth,
    ),
  ).toBeGreaterThan(100);
  await expect(log.locator('pre:visible')).toContainText('끝나지 않은');
  await shot(page, '채팅-그림');
  await log.getByText('그림 원문', { exact: true }).click();
  await expect(log.locator('pre').first()).toContainText('온도 측정');
  expect(errors.filter((text) => /Content Security/i.test(text))).toEqual([]);
});
