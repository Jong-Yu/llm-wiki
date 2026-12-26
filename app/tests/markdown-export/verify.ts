import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mock } from 'node:test';
import type { FileHandle } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import {
  mkdir,
  open,
  readFile,
  readdir,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { app, BrowserWindow, dialog } from 'electron';
import type { SaveDialogReturnValue } from 'electron';
import { ArtifactService } from '../../src/main/backend/ArtifactService';
import {
  type AnalysisContext,
  ConnectionService,
} from '../../src/main/backend/ConnectionService';
import { apiFailure } from '../../src/main/backend/readApi';
import { markdownToXlsx } from '../../src/main/backend/documentFormats';
import {
  MarkdownExportService,
  saveMarkdownExport,
} from '../../src/main/backend/MarkdownExportService';
import { registerFileExportHandlers } from '../../src/main/ipc/registerFileExportHandlers';
import {
  markdownExportFilename,
  markdownExportResultSchema,
} from '../../src/shared/contracts/fileExports.contract';
import type {
  DesktopMarkdownExportRequest,
  MarkdownExportResult,
} from '../../src/shared/contracts/fileExports.contract';
import { verifyFileUi } from '../web-test/fileUi';

/** Excel 정밀도를 넘는 소수는 원문으로, 안전한 소수는 숫자로 저장합니다. */
async function verifyXlsxDecimals(): Promise<void> {
  const content =
    '| 값 |\n|---|\n| 999999999999999.99 |\n| 100000000000000.01 |\n' +
    '| 123456789012345.5 |\n| 12.25 |\n| -12345678901234.50 |\n';
  const cells = execFileSync(
    'python3',
    [
      '-c',
      `
import io, json, sys, zipfile, xml.etree.ElementTree as ET
with zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())) as book:
    strings = [s.findtext('{*}t') for s in ET.fromstring(book.read('xl/sharedStrings.xml'))]
    sheet = ET.fromstring(book.read('xl/worksheets/sheet1.xml'))
    values = []
    for cell in sheet.findall('.//{*}c')[1:]:
        value = cell.findtext('{*}v')
        values.append(strings[int(value)] if cell.get('t') == 's' else float(value))
    print(json.dumps(values))
`,
    ],
    { input: await markdownToXlsx(content, '소수'), encoding: 'utf8' },
  );
  assert.deepEqual(JSON.parse(cells), [
    '999999999999999.99',
    '100000000000000.01',
    '123456789012345.5',
    12.25,
    -12345678901234.5,
  ]);
}

/** 시트 이름과 중복 번호 앞에서 이모지가 잘려도 최종 이름은 서로 달라야 합니다. */
async function verifyXlsxSheetNames(): Promise<void> {
  const long = '가'.repeat(30);
  const short = '나'.repeat(26);
  const headings = [
    long,
    long + '😀',
    short + ' (2)',
    short + '😀',
    short + '😀',
  ];
  const content = headings
    .map((heading: string): string => `# ${heading}\n\n| 값 |\n|---|\n| 1 |`)
    .join('\n\n');
  const names = execFileSync(
    'python3',
    [
      '-c',
      `
import io, json, sys, zipfile, xml.etree.ElementTree as ET
with zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())) as book:
    workbook = ET.fromstring(book.read('xl/workbook.xml'))
    print(json.dumps([sheet.get('name') for sheet in workbook.findall('.//{*}sheet')]))
`,
    ],
    { input: await markdownToXlsx(content, '시트'), encoding: 'utf8' },
  );
  assert.deepEqual(JSON.parse(names), [
    long,
    '가'.repeat(27) + ' (2)',
    short + ' (2)',
    short + '😀',
    short + ' (3)',
    '본문',
  ]);
}

/** 산출물 일부만 쓴 뒤 실패해도 같은 이름으로 다시 내려받을 수 있어야 합니다. */
async function verifyArtifactDownload(
  context: AnalysisContext,
  output: string,
): Promise<void> {
  const connection = new ConnectionService();
  connection.analysisContext = async (): Promise<AnalysisContext> => ({
    ...context,
    active: { ...context.active, serverUrl: 'https://fixture.invalid/api/v1/' },
  });
  connection.isAnalysisCurrent = (): boolean => true;
  const service = new ArtifactService(connection);
  const bytes = Buffer.from('검증한 산출물');
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const { userId, connectionId, policyRevision } = context.active;
  const { tenant, profile } = context.selection;
  const id = '1'.repeat(32);
  const request = {
    connectionId,
    expectedScope: { userId, tenant, profileId: profile, policyRevision },
    jobId: id,
    extractionId: id,
    artifactId: id,
    expectedSha256: sha256,
    sizeBytes: bytes.length,
    filename: '산출물.bin',
  };
  const filePath = join(output, request.filename);
  const file = await open(import.meta.filename, 'r');
  const prototype: FileHandle = Object.getPrototypeOf(file);
  await file.close();
  const choose = mock.method(
    dialog,
    'showSaveDialog',
    async (): Promise<SaveDialogReturnValue> => ({ canceled: false, filePath }),
  );
  const fetch = mock.method(
    globalThis,
    'fetch',
    async (url: unknown): Promise<Response> =>
      String(url).includes('/artifacts/')
        ? new Response(bytes, {
            headers: {
              'content-type': 'application/octet-stream',
              'content-length': String(bytes.length),
              'x-artifact-sha256': sha256,
            },
          })
        : Response.json({
            meta: { trace_id: id },
            data: {
              access: {
                user_id: userId,
                tenant,
                profile_id: profile,
                policy_revision: policyRevision,
                domain: null,
                viewpoint: null,
              },
              manifest: {
                job_id: id,
                extraction_id: id,
                extraction_revision: sha256,
                run_id: id,
                tenant,
                user_id: userId,
                read_source_bundle: { bundle_id: id, bundle_revision: sha256 },
              },
              artifacts: [
                {
                  artifact_id: id,
                  artifact_revision: sha256,
                  sha256,
                  size_bytes: bytes.length,
                },
              ],
            },
          }),
  );
  const partial = mock.method(
    prototype,
    'writeFile',
    async function (this: FileHandle): Promise<never> {
      await this.write(bytes.subarray(0, 4));
      throw Object.assign(new Error('공간 부족'), { code: 'ENOSPC' });
    },
  );
  try {
    const failed = await service.download(request);
    assert.equal(partial.mock.callCount(), 1);
    assert.ok(!failed.ok && failed.error.code === 'file_transfer_failed');
    assert.deepEqual(await readdir(output), []);
    partial.mock.restore();
    assert.ok((await service.download(request)).ok);
    assert.deepEqual(await readFile(filePath), bytes);
    await writeFile(filePath, '기존 파일');
    assert.equal((await service.download(request)).ok, false);
    assert.equal(await readFile(filePath, 'utf8'), '기존 파일');
    assert.deepEqual(await readdir(output), [request.filename]);
  } finally {
    partial.mock.restore();
    fetch.mock.restore();
    choose.mock.restore();
  }
}

/** ESM 모듈 평가를 완료한 다음 Electron ready와 실제 IPC를 검증합니다. */
async function run(): Promise<void> {
  const temporary = process.env.WIKI_EXPORT_TEST_ROOT;
  if (!temporary) throw new Error('격리 테스트 경로가 없습니다.');
  app.setPath('userData', join(temporary, 'electron'));
  await app.whenReady();
  const options = {
    show: false,
    webPreferences: {
      preload: join(temporary, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  };
  const window = new BrowserWindow(options);
  const other = new BrowserWindow(options);
  let selected: BrowserWindow | null = window;
  const renderer = pathToFileURL(join(temporary, 'index.html')).href;
  const output = join(temporary, 'exports');
  await mkdir(output);
  const request: DesktopMarkdownExportRequest = {
    title: '수정 중인/제목',
    content: '\ufeff# 편집본\r\n끝 공백  \r\n',
    connectionId: 'connection-one',
    expectedScope: {
      userId: 'user-one',
      tenant: 'tenant-one',
      profileId: 'default',
      policyRevision: 'a'.repeat(64),
    },
  };
  const context: AnalysisContext = {
    active: {
      status: 'connected',
      connectionId: request.connectionId,
      serverUrl: 'http://127.0.0.1:1',
      userId: request.expectedScope.userId,
      policyRevision: request.expectedScope.policyRevision,
      selection: { tenant: 'tenant-one', profile: 'default' },
      checkedAt: new Date(0).toISOString(),
      workspaces: [
        {
          id: 'tenant-one',
          permissions: ['read'],
          defaultProfile: 'default',
          profiles: [{ id: 'default', domain: null, viewpoint: null }],
        },
      ],
    },
    generation: 1,
    token: 'isolated-test-token',
    selection: { tenant: 'tenant-one', profile: 'default' },
  };
  let current = true;
  let permission = true;
  let reads = 0;
  let choices = 0;
  let destination = join(output, 'current.md');
  let choose: () => Promise<SaveDialogReturnValue> = async () => ({
    canceled: false,
    filePath: destination,
  });
  const connection: Pick<
    ConnectionService,
    'analysisContext' | 'isAnalysisCurrent'
  > = {
    analysisContext: async (connectionId: string) => {
      reads++;
      assert.equal(connectionId, request.connectionId);
      return permission
        ? context
        : apiFailure('forbidden', '접근 권한이 없습니다.');
    },
    isAnalysisCurrent: (): boolean => current,
  };
  const service = new MarkdownExportService(connection, {
    choose: async (
      parent: BrowserWindow,
      filename: string,
    ): Promise<SaveDialogReturnValue> => {
      choices++;
      assert.equal(parent, window);
      assert.equal(filename, '수정 중인_제목.md');
      return choose();
    },
    save: saveMarkdownExport,
  });
  const unregister = registerFileExportHandlers(
    (): BrowserWindow | null => selected,
    renderer,
    service,
  );

  /** 결과는 실제 preload와 IPC를 거쳐 엄격한 공개 계약으로 검증합니다. */
  async function invoke(
    args: unknown[] = [request],
    from: BrowserWindow = window,
    bridge: boolean = false,
  ): Promise<MarkdownExportResult> {
    const result: unknown = await from.webContents.executeJavaScript(
      `${bridge ? 'window.wiki.fileExports.exportMarkdown' : 'window.exportProbe'}(...${JSON.stringify(args)})`,
    );
    return markdownExportResultSchema.parse(result);
  }
  function failed(result: MarkdownExportResult, code: string): void {
    assert(!result.ok);
    assert.equal(result.error.code, code);
    assert(!result.error.message.includes(output));
  }
  async function absent(path: string): Promise<void> {
    await assert.rejects(stat(path), { code: 'ENOENT' });
    assert(
      !(await readdir(output)).some((name: string): boolean =>
        name.startsWith('.wiki-export-'),
      ),
    );
  }

  try {
    await verifyArtifactDownload(context, output);
    await Promise.all([window.loadURL(renderer), other.loadURL(renderer)]);
    let checks = 0;
    assert.deepEqual(await invoke([request], window, true), {
      ok: true,
      data: { started: true },
    });
    assert.deepEqual(
      await readFile(destination),
      Buffer.from(request.content, 'utf8'),
    );
    assert.equal((await stat(destination)).mode & 0o777, 0o600);
    assert.equal(reads, 2);
    checks++;

    const largeContent = '가'.repeat(350000);
    destination = join(output, 'large.md');
    assert.deepEqual(
      await invoke([{ ...request, content: largeContent }], window, true),
      {
        ok: true,
        data: { started: true },
      },
    );
    assert.deepEqual(
      await readFile(destination),
      Buffer.from(largeContent, 'utf8'),
    );
    checks++;

    const before = choices;
    failed(await invoke([], window), 'invalid_request');
    failed(await invoke([request, 'extra']), 'invalid_request');
    failed(
      await invoke([{ ...request, path: join(output, 'arbitrary.md') }]),
      'invalid_request',
    );
    failed(await invoke([{ ...request, content: 123 }]), 'invalid_request');
    failed(
      await invoke([{ ...request, expectedScope: undefined }]),
      'invalid_request',
    );
    failed(await invoke([request], other), 'forbidden');
    assert.equal(choices, before);
    checks++;

    failed(
      await invoke([
        {
          ...request,
          expectedScope: { ...request.expectedScope, tenant: 'wrong' },
        },
      ]),
      'scope_changed',
    );
    assert.equal(choices, before);
    checks++;

    destination = join(output, 'canceled.md');
    choose = async (): Promise<SaveDialogReturnValue> => ({
      canceled: true,
      filePath: destination,
    });
    assert.deepEqual(await invoke(), { ok: true, data: { started: false } });
    await absent(destination);
    checks++;

    let finish: (value: SaveDialogReturnValue) => void = (): void => {
      throw new Error('저장 창이 아직 열리지 않았습니다.');
    };
    let opened: () => void = (): void => {};
    const opening = new Promise<void>((resolve): void => {
      opened = resolve;
    });
    choose = (): Promise<SaveDialogReturnValue> =>
      new Promise((resolve): void => {
        finish = resolve;
        opened();
      });
    const pending = invoke();
    await opening;
    failed(await invoke(), 'export_in_progress');
    finish({ canceled: true, filePath: '' });
    assert.deepEqual(await pending, { ok: true, data: { started: false } });
    checks++;

    destination = join(output, 'changed.md');
    choose = async (): Promise<SaveDialogReturnValue> => {
      current = false;
      return { canceled: false, filePath: destination };
    };
    failed(await invoke(), 'scope_changed');
    await absent(destination);
    current = true;
    checks++;

    choose = async (): Promise<SaveDialogReturnValue> => {
      selected = other;
      return { canceled: false, filePath: destination };
    };
    failed(await invoke(), 'scope_changed');
    await absent(destination);
    selected = window;
    checks++;

    choose = async (): Promise<SaveDialogReturnValue> => {
      permission = false;
      return { canceled: false, filePath: destination };
    };
    failed(await invoke(), 'forbidden');
    await absent(destination);
    permission = true;
    checks++;

    choose = async (): Promise<SaveDialogReturnValue> => ({
      canceled: false,
      filePath: destination,
    });
    destination = join(output, 'current.md');
    failed(await invoke(), 'file_save_failed');
    assert.deepEqual(
      await readFile(destination),
      Buffer.from(request.content, 'utf8'),
    );
    destination = join(output, 'link.md');
    const target = join(output, 'preserve.md');
    await writeFile(target, '기존 사용자 파일');
    await symlink(target, destination);
    failed(await invoke(), 'file_save_failed');
    assert.equal(await readFile(target, 'utf8'), '기존 사용자 파일');
    destination = join(output, 'directory.md');
    await mkdir(destination);
    failed(await invoke(), 'file_save_failed');
    assert((await stat(destination)).isDirectory());
    destination = join(output, 'missing', 'failed.md');
    failed(await invoke(), 'file_save_failed');
    await absent(destination);
    checks++;

    destination = join(output, 'before-publish.md');
    await assert.rejects(
      saveMarkdownExport(destination, request.content, (): boolean => false),
    );
    await absent(destination);
    const competing = await Promise.allSettled([
      saveMarkdownExport(destination, 'first', (): boolean => true),
      saveMarkdownExport(destination, 'second', (): boolean => true),
    ]);
    assert.equal(
      competing.filter((result): boolean => result.status === 'fulfilled')
        .length,
      1,
    );
    assert(['first', 'second'].includes(await readFile(destination, 'utf8')));
    assert(
      !(await readdir(output)).some((name: string): boolean =>
        name.startsWith('.wiki-export-'),
      ),
    );
    checks++;

    // 형식별 파일명·본문: txt는 본문 그대로, md는 기존 동작을 유지합니다.
    assert.equal(markdownExportFilename('보고서', 'txt'), '보고서.txt');
    assert.equal(markdownExportFilename('보고서', 'docx'), '보고서.docx');
    assert.equal(markdownExportFilename('보고서', 'pdf'), '보고서.pdf');
    let askedFormat = '';
    let askedName = '';
    const formatService = new MarkdownExportService(connection, {
      choose: async (
        _parent: BrowserWindow,
        filename: string,
        format?: string,
      ): Promise<SaveDialogReturnValue> => {
        askedName = filename;
        askedFormat = format ?? '';
        return { canceled: false, filePath: destination };
      },
      save: saveMarkdownExport,
    });
    const formatted = await formatService.exportMarkdown(
      { ...request, title: '형식', format: 'txt' },
      window,
      (): boolean => true,
    );
    destination = join(output, 'plain.txt');
    assert(formatted.ok || formatted.error.code === 'file_save_failed');
    destination = join(output, 'plain2.txt');
    const plain = await formatService.exportMarkdown(
      { ...request, title: '형식', format: 'txt' },
      window,
      (): boolean => true,
    );
    assert.deepEqual(plain, { ok: true, data: { started: true } });
    assert.equal(askedFormat, 'txt');
    assert.equal(askedName, '형식.txt');
    assert.deepEqual(
      await readFile(destination),
      Buffer.from(request.content, 'utf8'),
    );
    checks++;

    await verifyXlsxDecimals();
    await verifyXlsxSheetNames();
    checks += 2;

    // DOCX·PDF: 내장 변환기가 올바른 파일 시그니처로 저장하고, 원본 HTML은 실행 글자로 남지 않습니다.
    const converting = new MarkdownExportService(connection, {
      choose: async (): Promise<SaveDialogReturnValue> => ({
        canceled: false,
        filePath: destination,
      }),
      save: saveMarkdownExport,
    });
    {
      const body =
        '# 제목\n\n본문 **굵게** 한글\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n<script>alert(1)</script>\n';
      destination = join(output, 'real.docx');
      assert.deepEqual(
        await converting.exportMarkdown(
          { ...request, content: body, format: 'docx' },
          window,
          (): boolean => true,
        ),
        { ok: true, data: { started: true } },
      );
      assert.equal(
        (await readFile(destination)).subarray(0, 2).toString(),
        'PK',
      );
      destination = join(output, 'real.pdf');
      assert.deepEqual(
        await converting.exportMarkdown(
          { ...request, content: body, format: 'pdf' },
          window,
          (): boolean => true,
        ),
        { ok: true, data: { started: true } },
      );
      assert.equal(
        (await readFile(destination)).subarray(0, 5).toString(),
        '%PDF-',
      );
      for (const format of ['xlsx', 'pptx'] as const) {
        destination = join(output, `real.${format}`);
        const content =
          body +
          '\n| ID | 영문 코드 | 구분선 |\n|---|---|---|\n' +
          `| A | ${'QODQ8G'.repeat(50)} | ${'—'.repeat(175)} |\n`;
        assert.deepEqual(
          await converting.exportMarkdown(
            { ...request, content, format },
            window,
            (): boolean => true,
          ),
          { ok: true, data: { started: true } },
        );
        assert.equal(
          (await readFile(destination)).subarray(0, 2).toString(),
          'PK',
        );
      }
      // 저장된 PPTX 도형과 실제 행의 높이가 다르면 뷰어별로 다른 크기의 표를 표시한다.
      const cellLines = execFileSync('python3', [
        '-c',
        `
import json, sys, zipfile, xml.etree.ElementTree as ET
lines = []
with zipfile.ZipFile(sys.argv[1]) as deck:
    tables = [frame for name in deck.namelist() if name.startswith('ppt/slides/slide') and name.endswith('.xml')
              for frame in ET.fromstring(deck.read(name)).iterfind('.//{*}graphicFrame') if frame.find('.//{*}tbl') is not None]
    assert tables
    for frame in tables:
        extent = frame.find('{*}xfrm/{*}ext')
        assert int(extent.get('cy')) == sum(int(row.get('h')) for row in frame.findall('.//{*}tbl/{*}tr'))
        widths = [int(c.get('w')) for c in frame.findall('.//{*}tblGrid/{*}gridCol')]
        for row in frame.findall('.//{*}tbl/{*}tr'):
            cells = row.findall('{*}tc')
            assert len(widths) == len(cells)
            for width, cell in zip(widths, cells):
                props = cell.find('{*}tcPr')
                inner = (width - int(props.get('marL')) - int(props.get('marR'))) / 12700
                for paragraph in cell.findall('{*}txBody/{*}p'):
                    lines.append([inner, ''.join(t.text or '' for t in paragraph.findall('.//{*}t'))])
print(json.dumps(lines))
`,
        join(output, 'real.pptx'),
      ]).toString();
      // 실제 브라우저 글꼴로 파일에 저장된 각 줄이 셀 안쪽 너비에 들어가는지도 검사한다.
      assert.equal(
        await window.webContents.executeJavaScript(`(() => {
        const context = document.createElement('canvas').getContext('2d');
        context.font = '13pt "Malgun Gothic", Arial, sans-serif';
        return ${cellLines}.every(([points, line]) => context.measureText(line).width <= points * 96 / 72);
      })()`),
        true,
      );
      console.log('built-in DOCX/PDF/XLSX/PPTX checked');
    }
    checks++;

    assert.equal(markdownExportFilename('CON.txt'), '_CON.txt.md');
    assert.equal(markdownExportFilename('LPT9'), '_LPT9.md');
    assert.equal(markdownExportFilename('..'), 'result.md');
    checks++;
    checks += await verifyFileUi();
    console.log(
      `PASS: ${checks} Markdown export service/IPC and file UI checks`,
    );
  } catch (error: unknown) {
    console.error(error);
    process.exitCode = 1;
  } finally {
    unregister();
    window.destroy();
    other.destroy();
    app.exit(process.exitCode ? 1 : 0);
  }
}

void run().catch((error: unknown): void => {
  console.error(error);
  app.exit(1);
});
