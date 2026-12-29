import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { app, BrowserWindow } from 'electron';
import { parseMarkdown } from '../../src/main/backend/DocumentConverter';
import { markdownToDocx } from '../../src/main/backend/DocumentConverter';
import { markdownToHtml } from '../../src/main/backend/DocumentConverter';
import { diagramSvgs } from '../../src/main/backend/diagramImages';
import {
  markdownToPptx,
  markdownToXlsx,
} from '../../src/main/backend/documentFormats';
import { markdownToPdf } from '../../src/main/backend/PdfRenderer';

const FLOW =
  'flowchart LR\n  A[요청 접수] --> B{승인 필요?}\n  B -->|예| C[담당자 검토]\n  B -->|아니오| D[바로 처리]\n  C --> D\n';
const SEQUENCE =
  'sequenceDiagram\n  participant 사용자\n  participant 서버\n  사용자->>서버: 로그인 요청\n  서버-->>사용자: 접속 토큰\n';
const HOSTILE =
  'flowchart LR\n  A["<img src=x onerror=alert(1)><script>alert(1)</script>"] --> B[끝]\n  click A "https://example.com" _blank\n  click B call alert(1)\n';
const BROKEN = 'flowchart LR\n  A[끝나지 않은 --> \n';
const fence = (code: string): string => '```mermaid\n' + code + '```';
const CONTENT = [
  '# 그림 시험',
  '',
  '첫 문단입니다.',
  '',
  '## 흐름',
  '',
  fence(FLOW),
  '',
  '- 목록 안',
  '',
  ...fence(SEQUENCE)
    .split('\n')
    .map((line: string): string => `  ${line}`),
  '',
  '## 그리지 못하는 그림',
  '',
  fence(BROKEN),
  '',
  '```js',
  'const kept = 1;',
  '```',
].join('\n');

/** 결과 ZIP을 열어 그림 수와 글자를 확인합니다. */
function inspect(path: string): { images: number; text: string } {
  const found: unknown = JSON.parse(
    execFileSync(
      process.env.WIKI_TEST_PYTHON ?? 'python3',
      [
        '-c',
        `import json,re,sys,zipfile
z=zipfile.ZipFile(sys.argv[1]);n=z.namelist()
print(json.dumps({'images':sum(x.endswith('.png') and z.read(x)[:4]==b'\\x89PNG' for x in n),'text':' '.join(re.sub('<[^>]+>','',z.read(x).decode()) for x in n if re.search(r'(document|slide\\d+|sheet\\d+|sharedStrings)\\.xml$',x))}))`,
        path,
      ],
      { encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1' } },
    ),
  );
  assert.ok(found && typeof found === 'object');
  assert.ok('images' in found && 'text' in found);
  return { images: Number(found.images), text: String(found.text) };
}

/** 이 PC의 글꼴로 그렸을 때 상자 밖으로 나간 글자를 찾습니다. 화살표 위의 설명은 상자가 없어 제외합니다. */
async function overflowing(svg: string): Promise<{
  labels: number;
  outside: string[];
}> {
  const window = new BrowserWindow({
    show: false,
    webPreferences: { sandbox: true, contextIsolation: true },
  });
  try {
    await window.loadURL('data:text/html;charset=utf-8,<body></body>');
    const result: unknown = await window.webContents
      .executeJavaScript(`(async (svg) => {
        document.body.innerHTML = svg;
        await document.fonts.ready;
        const boxes = [...document.querySelectorAll('g')].flatMap((group) => {
          const shape = group.querySelector(':scope > rect, :scope > polygon, :scope > path');
          const text = group.querySelector(':scope > text:not(.messageText)');
          return shape && text ? [[shape.getBoundingClientRect(), text.getBoundingClientRect(), text.textContent]] : [];
        });
        return {
          labels: boxes.length,
          outside: boxes.filter(([box, text]) => text.left < box.left - 0.5 || text.right > box.right + 0.5).map((item) => item[2]),
        };
      })(${JSON.stringify(svg)})`);
    assert.ok(result && typeof result === 'object');
    assert.ok('labels' in result && 'outside' in result);
    assert.ok(Array.isArray(result.outside));
    return {
      labels: Number(result.labels),
      outside: result.outside.map(String),
    };
  } finally {
    window.destroy();
  }
}

/** 실제 Electron에서 네 형식을 만들고 그리지 못한 그림의 원문 보존을 확인합니다. */
async function run(): Promise<void> {
  const root = process.env.WIKI_EXPORT_TEST_ROOT;
  if (!root) throw new Error('격리 테스트 경로가 없습니다.');
  const output = process.env.WIKI_DIAGRAM_OUTPUT ?? join(root, 'diagrams');
  app.setPath('userData', join(root, 'electron-diagrams'));
  // 그림용 숨은 창을 닫아도 다음 형식을 이어서 확인합니다.
  app.on('window-all-closed', (): void => undefined);
  await app.whenReady();
  await mkdir(output, { recursive: true });

  const drawn = await diagramSvgs(parseMarkdown(CONTENT));
  assert.deepEqual([...drawn.keys()], [FLOW, SEQUENCE]);
  for (const label of ['요청 접수', '승인 필요?', '담당자 검토'])
    assert.ok(drawn.get(FLOW)?.svg.includes(label), label);

  for (const { svg: drawing } of drawn.values()) {
    const fit = await overflowing(drawing);
    console.log('diagram labels', JSON.stringify(fit));
    assert.ok(fit.labels >= 4);
    assert.deepEqual(fit.outside, []);
  }

  const hostile = await diagramSvgs(parseMarkdown(fence(HOSTILE)));
  const svg = [...hostile.values()].map((item): string => item.svg).join('');
  assert.doesNotMatch(svg, /<script|<img|\son\w+=|javascript:|foreignObject/i);

  const html = markdownToHtml(parseMarkdown(CONTENT), '그림', drawn);
  assert.equal(html.match(/<figure>/g)?.length, 2);
  assert.ok(html.includes('끝나지 않은'));

  const docx = join(output, 'diagram.docx');
  await writeFile(docx, await markdownToDocx(CONTENT, '그림'));
  const word = inspect(docx);
  assert.equal(word.images, 2);
  assert.ok(word.text.includes('끝나지 않은') && word.text.includes('kept'));
  assert.ok(!word.text.includes('sequenceDiagram'));

  const pptx = join(output, 'diagram.pptx');
  await writeFile(pptx, await markdownToPptx(CONTENT, '그림'));
  const slides = inspect(pptx);
  assert.equal(slides.images, 2);
  assert.ok(slides.text.includes('끝나지 않은'));

  const xlsx = join(output, 'diagram.xlsx');
  await writeFile(xlsx, await markdownToXlsx(CONTENT, '그림'));
  assert.ok(inspect(xlsx).text.includes('sequenceDiagram'));

  const pdf = await markdownToPdf(CONTENT, '그림');
  await writeFile(join(output, 'diagram.pdf'), pdf);
  assert.ok(pdf.byteLength > 10000);
  console.log('PASS: Mermaid diagrams in DOCX/PDF/PPTX, text kept in XLSX');
  app.exit(0);
}

void run().catch((error: unknown): void => {
  console.error(error);
  app.exit(1);
});
