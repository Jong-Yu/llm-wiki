import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import { app, nativeImage, protocol } from 'electron';
import { officeFormatSchema } from '@contracts/officeViewer.contract';
import type { OfficeFormat } from '@contracts/officeViewer.contract';
import {
  openOfficeDocument,
  registerOfficeScheme,
} from '../../src/main/backend/OfficeDocument';
import { blocks } from '../../src/renderer/office-viewer/sheetPages';

/** 문서 생성기는 앱에 이미 있는 것을 씁니다. 묶은 파일은 앱 폴더 밖에 있어 경로를 정해 줍니다. */
const load = createRequire(join(process.cwd(), 'package.json'));
const output = process.env.WIKI_OFFICE_OUTPUT;
const files = process.argv
  .slice(2)
  .filter((value: string): boolean => extname(value) !== '.mjs');

/** 만든 문서 안에 바깥 주소를 가리키는 관계를 더합니다. */
async function linkOutside(
  bytes: Buffer,
  part: string,
  type: string,
  target: string,
): Promise<Buffer> {
  const Zip = load('jszip');
  const zip = await Zip.loadAsync(bytes);
  const xml: string = await zip.file(part).async('string');
  zip.file(
    part,
    xml.replace(
      '</Relationships>',
      `<Relationship Id="rIdOutside" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}" TargetMode="External"/></Relationships>`,
    ),
  );
  return zip.generateAsync({ type: 'nodebuffer' });
}

/** 숨긴 둘째 장이 있는 PPT입니다. 바탕색으로 장을 구분합니다. */
async function slides(outside: string): Promise<Buffer> {
  const Presentation = load('pptxgenjs');
  const deck = new Presentation();
  for (const [index, color] of ['F3B1AB', 'A8D8B9', 'A9C9F0'].entries()) {
    const slide = deck.addSlide();
    slide.background = { color };
    slide.hidden = index === 1;
    slide.addText(`한글 제목 ${index + 1}`, {
      x: 1,
      y: 1,
      w: 8,
      h: 1,
      fontSize: 40,
      fontFace: '없는글꼴 7 Bold',
    });
  }
  return linkOutside(
    Buffer.from(await deck.write({ outputType: 'nodebuffer' })),
    'ppt/slides/_rels/slide1.xml.rels',
    'image',
    outside,
  );
}

async function pages(outside: string): Promise<Buffer> {
  const { Document, Packer, Paragraph } = load('docx');
  const document = new Document({
    sections: [
      {
        children: [
          new Paragraph('첫 쪽'),
          new Paragraph({ text: '둘째 쪽', pageBreakBefore: true }),
        ],
      },
    ],
  });
  return linkOutside(
    await Packer.toBuffer(document),
    'word/_rels/document.xml.rels',
    'attachedTemplate',
    outside,
  );
}

/** 화면 하나를 넘는 시트와 짧은 시트입니다. */
async function sheets(): Promise<Buffer> {
  const writeExcelFile = load('write-excel-file/node');
  const long = Array.from({ length: 80 }, (_row: unknown, index: number) => [
    { value: `항목 ${index + 1}` },
    { value: index + 1 },
  ]);
  return writeExcelFile([
    { data: long, sheet: '긴 표' },
    { data: [[{ value: '끝' }]], sheet: '짧은 표' },
  ]).toBuffer();
}

/** 문서를 열어 모든 쪽을 그리고 빈 그림이 아닌지 봅니다. */
async function draw(
  name: string,
  format: OfficeFormat,
  bytes: Uint8Array,
): Promise<{ pictures: string[]; labels: (string | undefined)[] }> {
  const started = Date.now();
  const document = await openOfficeDocument(format, bytes);
  const pictures: string[] = [];
  const labels: (string | undefined)[] = [];
  try {
    for (let page = 1; page <= document.pageCount; page += 1) {
      const { png, label } = await document.render(page, 1280);
      const image = nativeImage.createFromBuffer(png);
      assert.equal(image.getSize().width, 1280, `${name} ${page}`);
      const pixels = image.toBitmap();
      assert.ok(
        pixels.some(
          (value: number, index: number): boolean =>
            value !== pixels[index % 4],
        ),
        `${name} ${page} is blank`,
      );
      pictures.push(png.toString('base64'));
      labels.push(label);
      if (output) await writeFile(join(output, `${name}-${page}.png`), png);
    }
  } finally {
    document.close();
  }
  if (output)
    console.log(`${name}: ${pictures.length}쪽 ${Date.now() - started}ms`);
  return { pictures, labels };
}

async function verify(): Promise<void> {
  assert.deepEqual(
    blocks(5, 100, (index: number): number => (index === 3 ? 250 : 40)),
    [
      { start: 1, count: 2 },
      { start: 3, count: 1 },
      { start: 4, count: 2 },
    ],
  );
  let hits = 0;
  const server = createServer((_request, response): void => {
    hits += 1;
    response.end();
  });
  await new Promise<void>((done: () => void): void => {
    server.listen(0, '127.0.0.1', done);
  });
  const address = server.address();
  assert(address && typeof address !== 'string');
  const outside = `http://127.0.0.1:${address.port}/outside.png`;

  const deck = await draw('fixture.pptx', 'pptx', await slides(outside));
  assert.equal(deck.pictures.length, 3);
  assert.equal(new Set(deck.pictures).size, 3);
  const text = await draw('fixture.docx', 'docx', await pages(outside));
  assert.equal(text.pictures.length, 2);
  assert.notEqual(text.pictures[0], text.pictures[1]);
  const book = await draw('fixture.xlsx', 'xlsx', await sheets());
  assert.ok(book.pictures.length >= 3);
  assert.deepEqual([...new Set(book.labels)], ['긴 표', '짧은 표']);
  assert.equal(hits, 0);
  server.close();

  await assert.rejects(
    openOfficeDocument('docx', Buffer.from('not a document')),
    /office_preview_failed/,
  );
  await assert.rejects(
    openOfficeDocument('docx', await pages(outside), AbortSignal.abort()),
    /preview_cancelled/,
  );
  console.log('PASS Office pages, hidden slide, sheets, isolation and failures');
}

registerOfficeScheme(protocol);
app.setPath(
  'userData',
  join(process.env.WIKI_OFFICE_TEST_ROOT ?? '', 'profile'),
);
if (process.platform === 'darwin') app.setActivationPolicy('prohibited');
// 창을 하나씩 닫아도 검사가 끝날 때까지 앱을 유지합니다.
app.on('window-all-closed', (): void => {});

async function main(): Promise<void> {
  await app.whenReady();
  if (output) await mkdir(output, { recursive: true });
  if (!files.length) await verify();
  for (const file of files)
    await draw(
      basename(file),
      officeFormatSchema.parse(extname(file).slice(1)),
      await readFile(file),
    );
}
void main().then(
  (): void => app.exit(0),
  (error: unknown): void => {
    console.error(error);
    app.exit(1);
  },
);
