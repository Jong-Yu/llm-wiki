import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { SourceVisualPreviewService } from '../../src/main/backend/SourceVisualPreviewService';
import { personalEnvironment } from '../../src/main/backend/personalProcess';
import type {
  AnalysisContext,
  ConnectionService,
} from '../../src/main/backend/ConnectionService';
import type {
  OfficeDocument,
  OfficePage,
} from '../../src/main/backend/OfficeDocument';
import type { OfficeFormat } from '@contracts/officeViewer.contract';
import type { NotificationService } from '../../src/main/backend/NotificationService';
import { notificationDetailResultSchema } from '@contracts/notifications.contract';
import { parseSourceVersionsResult } from '@contracts/sources.contract';
import type { SourceFormat } from '@contracts/documents.contract';
import type { SourceDownloadRequest } from '@contracts/sources.contract';
import { sourceVisualPreviewRequestSchema } from '@contracts/sourceVisualPreviews.contract';
import type { SourceVisualPreviewRequest } from '@contracts/sourceVisualPreviews.contract';

const projectRoot = resolve(process.cwd(), '..');
// Windows의 일반 설치 경로는 자식 실행기에 전달하되 임의 비밀 환경은 제외합니다.
for (const name of ['ProgramFiles', 'PROGRAMFILES(X86)', 'ProgramW6432']) {
  const previous = process.env[name];
  process.env[name] = 'C:\\Program Files';
  try {
    assert.equal(personalEnvironment()[name], 'C:\\Program Files');
  } finally {
    if (previous === undefined) delete process.env[name];
    else process.env[name] = previous;
  }
}
process.env.WIKI_PREVIEW_TEST_SECRET = 'must-not-cross-process-boundary';
try {
  assert.equal(personalEnvironment().WIKI_PREVIEW_TEST_SECRET, undefined);
} finally {
  delete process.env.WIKI_PREVIEW_TEST_SECRET;
}
const python = join(projectRoot, '.venv/bin/python');
const root = await mkdtemp('/private/tmp/wiki-source-preview-test-');
const generated = spawnSync(python, [
  '-c',
  'from PIL import Image; import sys; Image.new("RGB", (40, 30), "red").save(sys.stdout.buffer,format="PNG")',
]);
assert.equal(generated.status, 0);
const bytes = generated.stdout;
const sha256 = createHash('sha256').update(bytes).digest('hex');
const revision = 'a'.repeat(64);
const sourceId = 'b'.repeat(32);
const version = 'c'.repeat(32);
const workflowId = 'd'.repeat(32);
const trace = 'e'.repeat(32);
const context: AnalysisContext = {
  active: {
    status: 'connected',
    connectionId: 'fixture',
    serverUrl: 'http://127.0.0.1:1/api/v1/',
    userId: 'tester',
    policyRevision: revision,
    workspaces: [
      {
        id: 'fixture',
        permissions: ['read', 'source_write'],
        defaultProfile: 'default',
        profiles: [{ id: 'default', domain: null, viewpoint: null }],
      },
    ],
    selection: { tenant: 'fixture', profile: 'default' },
    checkedAt: new Date().toISOString(),
  },
  token: 'AUTH-MUST-NOT-ENTER-PREVIEW-FILES',
  generation: 1,
  selection: { tenant: 'fixture', profile: 'default' },
};
const access = {
  userId: 'tester',
  tenant: 'fixture',
  profileId: 'default',
  policyRevision: revision,
  domain: null,
  viewpoint: null,
};
let allowed = true;
let sourceFormat: SourceFormat = 'png';
let registrationRevision = revision;
let currentVersion = version;
let scopeChanged: () => void = (): void => {};
let downloads = 0;
let catalogReads = 0;
let denyAt = 0;
let waitDownload: (() => Promise<void>) | null = null;
const connection: Pick<
  ConnectionService,
  | 'analysisContext'
  | 'isAnalysisCurrent'
  | 'onScopeChanged'
  | 'readSourceVersions'
  | 'readSourceDownload'
> = {
  analysisContext: async (): ReturnType<
    ConnectionService['analysisContext']
  > =>
    allowed
      ? context
      : { ok: false, error: { code: 'forbidden', message: '권한 회수' } },
  isAnalysisCurrent: (candidate: AnalysisContext): boolean =>
    allowed && candidate === context,
  onScopeChanged: (listener: () => void): void => {
    scopeChanged = listener;
  },
  readSourceVersions: async (): ReturnType<
    ConnectionService['readSourceVersions']
  > => {
    catalogReads += 1;
    if (denyAt === catalogReads)
      return { ok: false, error: { code: 'forbidden', message: '권한 회수' } };
    return parseSourceVersionsResult({
      ok: true,
      data: {
        connectionId: 'fixture',
        sourceId,
        title: '격리 이미지',
        currentVersion,
        registrationRevision,
        versions: [
          {
            sourceVersion: version,
            sourceSha256: sha256,
            sizeBytes: bytes.length,
            kind: 'file',
            format: sourceFormat,
            filename: `fixture.${sourceFormat}`,
            title: '격리 이미지',
            createdAt: '2026-11-25',
            actor: access,
          },
        ],
        documents: [],
        access,
        traceId: trace,
      },
    });
  },
  readSourceDownload: async (
    request: SourceDownloadRequest,
  ): ReturnType<ConnectionService['readSourceDownload']> => {
    downloads += 1;
    await waitDownload?.();
    return {
      ok: true,
      data: { ...request, bytes, text: null, access, traceId: trace },
    };
  },
};
const notifications: Pick<NotificationService, 'read'> = {
  read: async (): ReturnType<NotificationService['read']> =>
    notificationDetailResultSchema.parse({
      ok: true,
      data: {
        workflow: {
          workflow_id: workflowId,
          revision,
          source_ref: {
            source_id: sourceId,
            source_version: version,
            source_sha256: sha256,
            registration_revision: revision,
          },
          conversion_ref: null,
          title: '격리 이미지',
          target_document: null,
          state: 'review',
          pages: [],
          approval: null,
          execution: null,
          resume_request_id: trace,
          created_at: '2026-11-25',
          updated_at: '2026-11-25',
        },
        corrections: [],
        events: [],
        conversion: null,
        access: {
          user_id: 'tester',
          tenant: 'fixture',
          profile_id: 'default',
          policy_revision: revision,
        },
      },
    }),
};
// Office 원본은 숨은 창이 그리므로 여는 함수만 바꿔 열린 문서의 재사용과 정리를 봅니다.
const office = { opened: [] as string[], closed: 0, fail: false };
const service = new SourceVisualPreviewService(connection, notifications, {
  workRoot: root,
  runtime: { projectRoot, python },
  openOffice: async (
    format: OfficeFormat,
    original: Uint8Array,
  ): Promise<OfficeDocument> => {
    if (office.fail) throw new Error('office_preview_failed');
    assert.equal(Buffer.from(original).equals(bytes), true);
    office.opened.push(format);
    return {
      pageCount: 2,
      render: async (page: number): Promise<OfficePage> => ({
        png: bytes,
        label: `시트${page}`,
      }),
      close: (): void => {
        office.closed += 1;
      },
    };
  },
});
const request: SourceVisualPreviewRequest =
  sourceVisualPreviewRequestSchema.parse({
    connectionId: 'fixture',
    expectedScope: {
      userId: 'tester',
      tenant: 'fixture',
      profileId: 'default',
      policyRevision: revision,
    },
    workflowId,
    previewId: 'f'.repeat(32),
    page: 1,
  });
let checks = 0;
try {
  const first = await service.read(request);
  assert.equal(first.ok, true);
  if (first.ok) {
    assert.equal(first.data.kind, 'image');
    assert.equal(first.data.pageCount, 1);
    assert.ok(first.data.dataUrl.startsWith('data:image/png;base64,'));
  }
  assert.equal(downloads, 1);
  const [directory] = await readdir(root);
  assert.equal((await stat(join(root, directory))).mode & 0o077, 0);
  assert.equal(
    await readFile(join(root, directory, 'work/source.png')).then(
      (value: Buffer): boolean => value.equals(bytes),
    ),
    true,
  );
  assert.equal((await readdir(join(root, directory))).includes('auth'), false);
  assert.equal(
    (
      await readFile(join(root, directory, 'preview-owner.json'), 'utf8')
    ).includes(context.token),
    false,
  );
  checks += 1;
  assert.equal((await service.read(request)).ok, true);
  assert.equal(downloads, 1);
  assert.equal((await service.read({ ...request, page: 2 })).ok, false);
  assert.equal((await readdir(root)).length, 1);
  checks += 1;
  registrationRevision = '0'.repeat(64);
  const changed = await service.read(request);
  assert.equal(changed.ok, false);
  if (!changed.ok) assert.equal(changed.error.code, 'source_changed');
  assert.deepEqual(await readdir(root), []);
  registrationRevision = revision;
  checks += 1;
  catalogReads = 0;
  denyAt = 3;
  const denied = await service.read(request);
  assert.equal(denied.ok, false);
  if (!denied.ok) assert.equal(denied.error.code, 'forbidden');
  assert.deepEqual(await readdir(root), []);
  denyAt = 0;
  checks += 1;
  let unblock: () => void = (): void => {};
  let downloading: () => void = (): void => {};
  const started = new Promise<void>((done: () => void): void => {
    downloading = done;
  });
  const blocked = new Promise<void>((done: () => void): void => {
    unblock = done;
  });
  waitDownload = async (): Promise<void> => {
    downloading();
    await blocked;
  };
  const pending = service.read(request);
  await started;
  allowed = false;
  scopeChanged();
  unblock();
  assert.equal((await pending).ok, false);
  await service.stop();
  assert.deepEqual(await readdir(root), []);
  allowed = true;
  waitDownload = null;
  checks += 1;
  assert.equal((await service.read(request)).ok, true);
  await service.release('0'.repeat(32));
  assert.equal((await readdir(root)).length, 1);
  await service.release(request.previewId);
  assert.deepEqual(await readdir(root), []);
  const cancelled = service.read(request);
  await service.release(request.previewId);
  assert.equal((await cancelled).ok, false);
  assert.deepEqual(await readdir(root), []);
  checks += 1;
  // 원본 상세는 등록 기준이 바뀌거나 지난 판본이어도 고른 판본을 그대로 보여 줍니다.
  const direct = sourceVisualPreviewRequestSchema.parse({
    connectionId: 'fixture',
    expectedScope: request.expectedScope,
    source: {
      connectionId: 'fixture',
      sourceId,
      sourceVersion: version,
      sourceSha256: sha256,
      sizeBytes: bytes.length,
      format: 'png',
    },
    previewId: '1'.repeat(32),
    page: 1,
  });
  assert.ok('source' in direct);
  registrationRevision = '0'.repeat(64);
  currentVersion = '9'.repeat(32);
  assert.equal((await service.read(direct)).ok, true);
  // 목록에 없는 내용의 판본은 거부하고 사본도 남기지 않습니다.
  const missing = await service.read({
    ...direct,
    source: { ...direct.source, sourceSha256: '0'.repeat(64) },
  });
  assert.equal(missing.ok, false);
  if (!missing.ok) assert.equal(missing.error.code, 'source_changed');
  assert.deepEqual(await readdir(root), []);
  const otherConnection = await service.read({
    ...direct,
    source: { ...direct.source, connectionId: 'other' },
  });
  assert.equal(otherConnection.ok, false);
  const text = await service.read({
    ...direct,
    source: { ...direct.source, format: 'md' },
  });
  assert.equal(text.ok, false);
  allowed = false;
  assert.equal((await service.read(direct)).ok, false);
  allowed = true;
  assert.equal((await service.read(direct)).ok, true);
  // 쪽을 빨리 넘겨 앞 요청이 취소돼도 받은 원본과 변환 사본을 다시 씁니다.
  const beforeFlip = downloads;
  const skipped = service.read(direct);
  await new Promise<void>((done: () => void): void => {
    setTimeout(done, 20);
  });
  const latest = service.read(direct);
  assert.equal((await skipped).ok, false);
  assert.equal((await latest).ok, true);
  assert.equal(downloads, beforeFlip);
  await service.release(direct.previewId);
  assert.deepEqual(await readdir(root), []);
  checks += 1;
  // Word·Excel·PPT는 사본 파일 없이 한 번만 열고, 화면을 닫으면 연 문서도 닫습니다.
  sourceFormat = 'xlsx';
  const sheet = {
    ...direct,
    source: { ...direct.source, format: sourceFormat },
  };
  for (const page of [1, 2]) {
    const shown = await service.read({ ...sheet, page });
    assert.ok(shown.ok);
    assert.equal(shown.data.kind, 'office');
    assert.equal(shown.data.pageCount, 2);
    assert.equal(shown.data.label, `시트${page}`);
  }
  assert.equal((await service.read({ ...sheet, page: 3 })).ok, false);
  assert.deepEqual(office.opened, ['xlsx']);
  assert.deepEqual(await readdir(root), []);
  await service.release(sheet.previewId);
  assert.equal(office.closed, office.opened.length);
  office.fail = true;
  const broken = await service.read(sheet);
  assert.equal(broken.ok, false);
  if (!broken.ok) assert.equal(broken.error.code, 'office_preview_failed');
  assert.deepEqual(await readdir(root), []);
  checks += 1;
  console.log(
    `PASS ${checks} local preview authorization, PNG, reuse, cancellation and cleanup checks`,
  );
} finally {
  await service.stop();
  await rm(root, { recursive: true, force: true });
}
