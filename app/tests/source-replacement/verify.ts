import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join, basename, dirname } from 'node:path';
import { z } from 'zod';
import {
  checkedReading,
  createSourceContentCheck,
} from '@main/backend/SourceContentCheck';
import { BUSY_PAUSES } from '@main/backend/serverFetch';
import { writeSourceApi } from '@main/backend/writeSourceApi';
import { SourceRegistrationService } from '@main/backend/SourceRegistrationService';
import type { RegistrationSession } from '@main/backend/SourceRegistrationService';
import { DocumentReadService } from '@main/backend/DocumentReadService';
import { parseAccessContext } from '@contracts/connection.contract';
import type { ConnectionSnapshot } from '@contracts/connection.contract';
import { sourcesGateway } from '@renderer/platform/sources';
import { connectionGateway } from '@renderer/platform/connection';
import { documentsGateway } from '@renderer/platform/documents';
import {
  ImportRegistrationSession,
  registrationSession,
  retainedReplacementSession,
} from '@renderer/features/import-document-content/model/ImportRegistrationSession';
import {
  readImportReplacement,
  readImportScope,
  checkTargetExistence,
  findFreeTarget,
} from '@renderer/features/import-document-content/api/importRegistration.api';
import { initialImportValues } from '@renderer/features/import-document-content/model/importDocument.schema';
import { importProcessingSession } from '@renderer/features/import-document-content/model/importProcessingSessions';
import { targetWithNumber } from '@renderer/features/import-document-content/model/importTargetName';
import { verifyResumableConversion } from './conversion-parts';
import { ImportBatch } from '@renderer/features/import-document-content/model/ImportBatch';
import type { SourceRegistrationRequest } from '@contracts/sources.contract';
import {
  MAX_CHOSEN_SOURCES,
  parseChooseSourceFileResult,
  sourceChooseRequestSchema,
} from '@contracts/sources.contract';

/** 두 번에 나누어 골라도 먼저 받은 파일과 실패 후 다시 올릴 파일을 보존합니다. */
async function verifyBatchCapacity(directory: string): Promise<void> {
  const revision = 'a'.repeat(64);
  const access = {
    user_id: 'tester',
    tenant: 'fixture',
    profile_id: 'default',
    policy_revision: revision,
    domain: null,
    viewpoint: null,
    memberships: {
      fixture: {
        permissions: ['read', 'write', 'source_write', 'ontology_write'],
        default_profile: 'default',
        profiles: { default: { domain: null, viewpoint: null } },
      },
    },
  };
  const envelope = (data: unknown): Response =>
    Response.json({ data, meta: { trace_id: '1'.repeat(32) } });
  const connected = {
    ...parseAccessContext(await envelope(access).json()),
    status: 'connected' as const,
    connectionId: 'offline-batch',
    serverUrl: 'https://fixture.invalid/api/v1/',
    selection: { tenant: 'fixture', profile: 'default' },
    checkedAt: new Date().toISOString(),
  };
  const paths = Array.from(
    { length: MAX_CHOSEN_SOURCES + 1 },
    (_, index: number): string => join(directory, `item${index}.txt`),
  );
  for (const path of paths) await writeFile(path, basename(path));
  let selected = paths.slice(0, -1);
  const service = new SourceRegistrationService(
    () => ({ ...connected, generation: 1, token: 'fixture' }),
    () => {},
    async () => ({ canceled: false, filePaths: selected }),
  );
  const original = globalThis.fetch;
  const getState = connectionGateway.getState;
  const content = documentsGateway.content;
  const { chooseFile, register } = sourcesGateway;
  const uploads: string[] = [];
  const submissions: SourceRegistrationRequest[] = [];
  let lastReceipt: Response | undefined;
  globalThis.fetch = async (input, options): Promise<Response> => {
    if (String(input).endsWith('/access-context')) return envelope(access);
    if (String(input).includes('/requests/') && lastReceipt) return lastReceipt;
    const form = options?.body;
    assert.ok(form instanceof FormData);
    const file = form.get('file');
    assert.ok(file instanceof File);
    uploads.push(await file.text());
    if (uploads.length === 1) return Response.json({}, { status: 422 });
    const receipt = {
      request_id: form.get('request_id'),
      source_id: form.get('request_id'),
      source_version: '2'.repeat(32),
      registration_revision: revision,
      source_sha256: createHash('sha256').update(file.name).digest('hex'),
      size_bytes: file.size,
    };
    const response = envelope({
      ...receipt,
      access,
      state: 'complete',
      cleanup_failures: [],
      replayed: false,
      receipt: {
        ...receipt,
        actor: access,
        storage_status: 'stored',
        analysis_status: 'not_started',
      },
    });
    lastReceipt = response.clone();
    return response;
  };
  connectionGateway.getState = async () => ({ ok: true, data: connected });
  documentsGateway.content = async () => ({
    ok: false,
    error: { code: 'not_found', message: '빈 경로' },
  });
  sourcesGateway.chooseFile = async (request) =>
    parseChooseSourceFileResult(
      await service.chooseFile(sourceChooseRequestSchema.parse(request)),
    );
  sourcesGateway.register = (request) => {
    submissions.push(request);
    return service.register(request);
  };
  try {
    const ready = await readImportScope();
    assert.ok(ready.status === 'ready');
    const batch = new ImportBatch(ready.scope);
    await batch.choose();
    const first = batch.getSnapshot().rows[0];
    selected = paths.slice(-1);
    await batch.choose();
    assert.equal(batch.getSnapshot().rows.length, MAX_CHOSEN_SOURCES);
    assert.deepEqual(
      batch.getSnapshot().rejected.map((row) => row.filename),
      [basename(selected[0])],
    );
    const full = await service.acceptFile(
      { connectionId: connected.connectionId },
      'extra.txt',
      Buffer.from('추가'),
    );
    assert.ok(!full.ok && full.error.code === 'source_limit');
    await batch.submitAll();
    assert.deepEqual(
      uploads,
      paths.slice(0, -1).map((path) => basename(path)),
    );
    assert.equal(batch.getSnapshot().rows[0].phase, 'failed');
    await batch.retry(first.key);
    assert.equal(uploads.at(-1), first.file.filename);
    assert.equal(batch.getSnapshot().completed.length, MAX_CHOSEN_SOURCES);
    // 완료한 선택의 바이트를 해제한 뒤에도 같은 요청은 GET으로만 확인합니다.
    const replay = submissions.at(-1);
    assert.ok(replay?.kind === 'file' && replay.fileId === first.file.fileId);
    assert.ok((await service.register(replay)).ok);
    const changed = await service.register({ ...replay, title: '다른 제목' });
    assert.ok(!changed.ok && changed.error.code === 'request_conflict');
    assert.equal(uploads.length, MAX_CHOSEN_SOURCES + 1);
    await batch.choose();
    assert.equal(
      batch.getSnapshot().rows.at(-1)?.file.filename,
      basename(selected[0]),
    );
    // 목록에서 뺀 파일은 다음 선택의 자리를 차지하지 않습니다.
    const next = new ImportBatch(ready.scope);
    selected = paths.slice(0, -2);
    await next.choose();
    assert.equal(next.getSnapshot().rows.length, MAX_CHOSEN_SOURCES - 1);
    next.remove(next.getSnapshot().rows[1].key);
    selected = paths.slice(-2);
    await next.choose();
    assert.equal(
      next.getSnapshot().rows.at(-1)?.file.filename,
      basename(selected[0]),
    );
    assert.deepEqual(
      next.getSnapshot().rejected.map((row) => row.filename),
      [basename(selected[1])],
    );
  } finally {
    globalThis.fetch = original;
    connectionGateway.getState = getState;
    documentsGateway.content = content;
    sourcesGateway.chooseFile = chooseFile;
    sourcesGateway.register = register;
  }
}

const root = process.env.WIKI_REPLACEMENT_ROOT ?? '';
assert.equal(dirname(root), '/private/tmp');
assert.ok(basename(root).startsWith('wiki-source-replacement-'));
await verifyBatchCapacity(root);
const fixture: unknown = JSON.parse(
  await readFile(join(root, 'fixture.json'), 'utf8'),
);
const token = z.object({ token: z.string() }).parse(fixture).token;
const access = parseAccessContext({
  data: fixture,
  meta: { trace_id: 'a'.repeat(32) },
});
const connected: Extract<ConnectionSnapshot, { status: 'connected' }> = {
  ...access,
  status: 'connected',
  connectionId: 'replacement-test',
  serverUrl: `${process.env.WIKI_REPLACEMENT_URL}/api/v1/`,
  displayName: '교체 격리 검증',
  checkedAt: new Date().toISOString(),
  selection: { tenant: 'sdv-platform', profile: 'default' },
};
const session: RegistrationSession = {
  ...connected,
  token,
  generation: 1,
  selection: { tenant: 'sdv-platform', profile: 'default' },
};
let selected: string | null = null;
const service = new SourceRegistrationService(
  () => session,
  () => {},
  async () => ({
    canceled: selected === null,
    filePaths: selected ? [selected] : [],
  }),
  createSourceContentCheck({
    workRoot: join(root, 'source-checks'),
    runtime: {
      projectRoot: process.env.WIKI_REPLACEMENT_PROJECT ?? '',
      python: process.env.WIKI_REPLACEMENT_PYTHON ?? '',
    },
  }),
);
connectionGateway.getState = async () => ({ ok: true, data: connected });
sourcesGateway.chooseFile = (request) => service.chooseFile(request);
sourcesGateway.versions = (request) => service.versions(request);
sourcesGateway.receipt = (request) => service.receipt(request);
let writes = 0;
let loseResponse = false;
sourcesGateway.register = async (request) => {
  writes++;
  const result = await service.register(request);
  if (loseResponse && result.ok)
    throw new Error('fixture response loss after server commit');
  return result;
};
const documentReader = new DocumentReadService({
  context: () => ({
    active: connected,
    token,
    generation: 1,
    selection: session.selection,
    profile: { id: 'default', domain: null, viewpoint: null },
  }),
  isCurrent: () => true,
  disconnect: () => {},
  clearSelection: () => {},
  contentFailure: () => {},
});
documentsGateway.content = (request) =>
  documentReader.readDocumentContent(request);
const ready = await readImportScope();
assert.equal(ready.status, 'ready');
assert.ok(ready.status === 'ready');
const scope = ready.scope;
const original = await service.register({
  connectionId: scope.connectionId,
  expectedScope: {
    userId: scope.userId,
    tenant: scope.tenant,
    profileId: scope.profileId,
    policyRevision: scope.policyRevision,
    accessRevision: scope.accessRevision,
  },
  kind: 'text',
  requestId: '1'.repeat(32),
  title: '교체 문서',
  format: 'txt',
  content: '이전 원본 문자 보존',
});
assert.ok(
  original.ok && original.data.state === 'complete',
  original.ok ? original.data.state : JSON.stringify(original.error),
);
const first = original.data.item;
await verifyResumableConversion(root, connected, token, scope, first);
const conversionResponse = await fetch(
  `${connected.serverUrl}tenants/sdv-platform/analysis-conversions`,
  {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      profile: 'default',
      request_id: '2'.repeat(32),
      source_ref: {
        source_id: first.sourceId,
        source_version: first.sourceVersion,
        source_sha256: first.sourceSha256,
        registration_revision: first.registrationRevision,
      },
      method: 'verbatim',
      units: [
        {
          unit_id: 'whole',
          location: { kind: 'whole' },
          content: '이전 변환 보존',
        },
      ],
      complete: false,
      unread_ranges: ['whole source: manual_review_required'],
      warnings: ['기존 경고 보존'],
    }),
  },
);
assert.equal(conversionResponse.status, 201);
const conversion = z
  .object({
    data: z
      .object({
        manifest: z.object({ id: z.string() }).passthrough(),
        revision: z.string(),
      })
      .passthrough(),
  })
  .parse(await conversionResponse.json()).data;
const preview = {
  connectionId: scope.connectionId,
  sourceId: first.sourceId,
  sourceVersion: first.sourceVersion,
  sourceSha256: first.sourceSha256,
  sizeBytes: first.sizeBytes,
  format: first.format,
};
const originalBytes = await documentReader.readSourceOriginal(preview);
assert.ok(originalBytes.ok);
const replacement = await readImportReplacement(
  scope,
  first.sourceId,
  first.sourceVersion,
);
assert.ok(replacement.ok);
const pending = registrationSession(scope, replacement.data);
assert.notEqual(pending, registrationSession(scope));
assert.equal(pending.getSnapshot().draft.content, '');
selected = join(root, 'new.md');
await writeFile(selected, '새 파일 내용');
const file = await pending.chooseFile();
assert.ok(file);
const draft = {
  ...initialImportValues(true),
  fileId: file.fileId,
  title: first.title,
  targetDocument: '교체-문서-2.md',
};
pending.updateDraft(draft);
selected = null;
assert.equal(await pending.chooseFile(), null);
assert.deepEqual(pending.getSnapshot().file, file);
selected = join(root, 'missing.md');
assert.equal(await pending.chooseFile(), null);
assert.deepEqual(pending.getSnapshot().draft, draft);
assert.deepEqual(pending.getSnapshot().file, file);
assert.equal(writes, 0);
console.log(
  'PASS canceled/failed file selection preserves old source and replacement draft without writes',
);

assert.equal(await checkTargetExistence(scope, '교체-문서.md'), 'exists');
assert.equal(
  await findFreeTarget(scope, '교체-문서', targetWithNumber),
  '교체-문서-2.md',
);
loseResponse = true;
await pending.submit(draft);
assert.ok(pending.getSnapshot().requestId);
assert.equal(pending.getSnapshot().completed, null);
await pending.submit(draft);
assert.equal(writes, 1);
assert.equal(
  retainedReplacementSession(scope, first.sourceId, first.sourceVersion),
  pending,
);
await pending.check();
const completed = pending.getSnapshot().completed;
assert.ok(completed);
assert.equal(completed.item.sourceId, first.sourceId);
assert.notEqual(completed.item.sourceVersion, first.sourceVersion);
assert.equal(writes, 1);
const versions = await service.versions({
  connectionId: scope.connectionId,
  sourceId: first.sourceId,
});
assert.ok(versions.ok);
assert.equal(versions.data.versions.length, 2);
const stillOriginal = await documentReader.readSourceOriginal(preview);
assert.ok(stillOriginal.ok);
assert.deepEqual(stillOriginal.data.bytes, originalBytes.data.bytes);
const oldConversion = await fetch(
  `${connected.serverUrl}tenants/sdv-platform/analysis-conversions/${conversion.manifest.id}?profile=default`,
  { headers: { Authorization: `Bearer ${token}` } },
);
assert.equal(oldConversion.status, 200);
const preservedConversion = z
  .object({
    data: z
      .object({
        manifest: z.object({ id: z.string() }).passthrough(),
        revision: z.string(),
      })
      .passthrough(),
  })
  .parse(await oldConversion.json()).data;
assert.deepEqual(preservedConversion.manifest, conversion.manifest);
assert.equal(preservedConversion.revision, conversion.revision);
const preservedWiki = await documentsGateway.content({
  connectionId: scope.connectionId,
  document: '교체-문서.md',
});
assert.ok(preservedWiki.ok);
assert.equal(preservedWiki.data.content, '기존 위키 보존');
console.log(
  'PASS same-source immutable replacement, original/Wiki preservation, name conflict and response-loss receipt recovery with one POST',
);

loseResponse = false;
const stale = new ImportRegistrationSession(scope, replacement.data);
selected = join(root, 'new.md');
const staleFile = await stale.chooseFile();
assert.ok(staleFile);
await stale.submit({ ...draft, fileId: staleFile.fileId });
assert.equal(stale.getSnapshot().completed, null);
assert.ok(stale.getSnapshot().error);
const after = await service.versions({
  connectionId: scope.connectionId,
  sourceId: first.sourceId,
});
assert.ok(after.ok);
assert.equal(after.data.versions.length, 2);
assert.equal(
  (await readImportReplacement(scope, first.sourceId, first.sourceVersion)).ok,
  false,
);
const oldProcessing = importProcessingSession(scope, original.data, draft);
const newProcessing = importProcessingSession(scope, completed, draft);
assert.notEqual(oldProcessing, newProcessing);
assert.equal(newProcessing.getSnapshot().conversion, null);
assert.equal(newProcessing.getSnapshot().taskId, null);
const forbidden = new ImportRegistrationSession({
  ...scope,
  canPrepare: false,
});
const before = writes;
await forbidden.submit({
  ...initialImportValues(true),
  kind: 'text',
  title: '권한',
  content: '원본만 저장 금지',
});
assert.equal(writes, before);
console.log(
  'PASS stale CAS refusal, independent new-version processing and no source-only registration',
);

/** 가짜 비밀번호가 든 글은 가린 채 등록되고, 지문이 달라도 앱이 등록 완료로 확인해야 합니다. */
const maskedRequest = {
  connectionId: scope.connectionId,
  expectedScope: {
    userId: scope.userId,
    tenant: scope.tenant,
    profileId: scope.profileId,
    policyRevision: scope.policyRevision,
    accessRevision: scope.accessRevision,
  },
  kind: 'text' as const,
  requestId: '3'.repeat(32),
  title: '접속 안내',
  format: 'md' as const,
  content: '관리자 비밀번호: Fake!pass77\n비밀번호 입력 화면 설명\n',
};
const masked = await service.register(maskedRequest);
assert.ok(masked.ok && masked.data.state === 'complete');
assert.equal(masked.data.contentMasked, true);
const maskedReceipt = await service.receipt({
  connectionId: scope.connectionId,
  requestId: maskedRequest.requestId,
});
assert.ok(maskedReceipt.ok && maskedReceipt.data.state === 'complete');
assert.equal(maskedReceipt.data.contentMasked, true);
const maskedBytes = await documentReader.readSourceOriginal({
  connectionId: scope.connectionId,
  sourceId: masked.data.item.sourceId,
  sourceVersion: masked.data.item.sourceVersion,
  sourceSha256: masked.data.item.sourceSha256,
  sizeBytes: masked.data.item.sizeBytes,
  format: masked.data.item.format,
});
assert.ok(maskedBytes.ok);
assert.equal(
  Buffer.from(maskedBytes.data.bytes).toString('utf8'),
  '관리자 비밀번호: [비밀번호 가림]\n비밀번호 입력 화면 설명\n',
);
assert.ok(original.ok && !('contentMasked' in original.data));
console.log(
  'PASS text with a fake password is stored masked and confirmed by the app and its receipt',
);

/** 값이 든 Word 파일은 가린 글만 등록되고, 값이 없는 파일은 원래 바이트 그대로 등록되어야 합니다. */
for (const [name, expected] of [
  ['secret.docx', 'md'],
  ['clean.docx', 'docx'],
] as const) {
  selected = join(root, name);
  const chosen = await service.chooseFile({
    connectionId: scope.connectionId,
  });
  assert.ok(chosen.ok && chosen.data);
  const requestId = (expected === 'md' ? '4' : '5').repeat(32);
  const registered = await service.register({
    connectionId: scope.connectionId,
    expectedScope: maskedRequest.expectedScope,
    kind: 'file',
    requestId,
    title: name,
    fileId: chosen.data.fileId,
  });
  assert.ok(
    registered.ok && registered.data.state === 'complete',
    JSON.stringify(registered),
  );
  const item = registered.data.item;
  assert.equal(item.format, expected);
  assert.equal(registered.data.contentMasked === true, expected === 'md');
  const receipt = await service.receipt({
    connectionId: scope.connectionId,
    requestId,
  });
  assert.ok(receipt.ok && receipt.data.state === 'complete');
  const kept = await documentReader.readSourceOriginal({
    connectionId: scope.connectionId,
    sourceId: item.sourceId,
    sourceVersion: item.sourceVersion,
    sourceSha256: item.sourceSha256,
    sizeBytes: item.sizeBytes,
    format: item.format,
  });
  assert.ok(kept.ok);
  if (expected === 'md') {
    assert.ok(kept.data.text?.includes('[비밀번호 가림]'));
    assert.ok(!kept.data.text?.includes('Fake!pass77'));
    assert.equal(checkedReading(item.sourceSha256), undefined);
    assert.deepEqual(await readdir(join(root, 'source-checks')), []);
  } else {
    assert.deepEqual(
      Buffer.from(kept.data.bytes),
      await readFile(join(root, name)),
    );
    assert.ok(checkedReading(item.sourceSha256));
  }
}
selected = join(root, 'broken.docx');
const broken = await service.chooseFile({ connectionId: scope.connectionId });
assert.ok(broken.ok && broken.data);
const refused = await service.register({
  connectionId: scope.connectionId,
  expectedScope: maskedRequest.expectedScope,
  kind: 'file',
  requestId: '6'.repeat(32),
  title: 'broken',
  fileId: broken.data.fileId,
});
assert.ok(!refused.ok && refused.error.code === 'source_check_failed');
console.log(
  'PASS a file with a fake password is registered as masked text, a clean file keeps its bytes and an unreadable file is not sent',
);

/** 시간 제한에 걸린 파일은 보내지 않고 나눠 올리라고 안내해야 합니다. */
const slow = new SourceRegistrationService(
  () => session,
  () => {},
  async () => ({ canceled: false, filePaths: [join(root, 'clean.docx')] }),
  async () => {
    throw new Error('conversion_idle_timeout');
  },
);
const slowFile = await slow.chooseFile({ connectionId: scope.connectionId });
assert.ok(slowFile.ok && slowFile.data);
const timedOut = await slow.register({
  connectionId: scope.connectionId,
  expectedScope: maskedRequest.expectedScope,
  kind: 'file',
  requestId: '7'.repeat(32),
  title: 'slow',
  fileId: slowFile.data.fileId,
});
assert.ok(
  !timedOut.ok && timedOut.error.message.includes('파일을 나눠 올려 주세요'),
);
console.log('PASS a file that takes too long to check asks for a split upload');

/** 저장소가 바쁘다는 응답만 같은 요청으로 다시 보내고 다른 5xx는 미확인으로 남깁니다. */
const pauses = BUSY_PAUSES.splice(0, BUSY_PAUSES.length, 0, 0);
const realFetch = globalThis.fetch;
const failed = (code: string): Response =>
  Response.json(
    { error: { code }, meta: { trace_id: 'a'.repeat(32) } },
    { status: 503 },
  );
try {
  for (const [replies, expected, sent] of [
    [['storage_busy', 'ok'], 'ok', 2],
    [['storage_busy', 'storage_busy', 'storage_busy'], 'outcome_unknown', 3],
    [['access_unavailable', 'ok'], 'outcome_unknown', 1],
  ] as const) {
    const bodies: unknown[] = [];
    globalThis.fetch = async (_input, options): Promise<Response> => {
      const reply = replies[bodies.length];
      bodies.push(options?.body);
      return reply === 'ok' ? Response.json({ saved: true }) : failed(reply);
    };
    const outcome = await writeSourceApi(
      'http://127.0.0.1/sources',
      'token',
      '{"request_id":"same"}',
      new AbortController(),
    );
    assert.equal(outcome.ok ? 'ok' : outcome.error.code, expected);
    assert.deepEqual(bodies, Array(sent).fill('{"request_id":"same"}'));
  }
} finally {
  globalThis.fetch = realFetch;
  BUSY_PAUSES.splice(0, BUSY_PAUSES.length, ...pauses);
}
console.log('PASS a busy store is asked again with the same request only');
