import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import {
  createHash,
  createCipheriv,
  createDecipheriv,
  randomBytes,
  randomUUID,
} from 'node:crypto';
import { join, resolve } from 'node:path';
import type {
  ConnectionResult,
  ConnectionSnapshot,
} from '@contracts/connection.contract';
import type { ImportScope } from '@renderer/features/import-document-content/api/importRegistration.api';
import type { SourceRegistrationRecord } from '@contracts/sources.contract';
import { SourceConversionService } from '@main/backend/SourceConversionService';
import { NotificationContentReader } from '@main/backend/NotificationContentReader';
import { apiFailure, type ReadApiResult } from '@main/backend/readApi';
import type { AnalysisContext } from '@main/backend/ConnectionService';
import { ProtectedRecoveryStore } from '@main/backend/ProtectedRecoveryStore';
import type { ConnectionCipher } from '@main/backend/ProtectedConnectionStore';
import { RecoveryService } from '@main/backend/RecoveryService';
import {
  readProcessJournal,
  writeProcessJournal,
} from '@main/backend/processRecovery';
import {
  conversionCliEventSchema,
  conversionId,
  conversionPartStoredSchema,
  conversionStoredSchema,
} from '@main/backend/sourceConversionProtocol';
import { notificationDetailDataSchema } from '@contracts/notifications.contract';
import { contentText } from '@renderer/features/review-source-notifications/model/notificationView';
import { readConversionParts } from '@main/backend/sourceConversionParts';
import { conversionReportSchema } from '@contracts/sourceConversion.contract';

/** 서버가 저장한 순서와 같은 키 순서로 합성 보고의 판본을 계산한다. */
function revisionOf(manifest: object): string {
  const raw = JSON.stringify(
    manifest,
    (_key: string, value: unknown): unknown =>
      value && typeof value === 'object' && !Array.isArray(value)
        ? Object.fromEntries(
            Object.entries(value).sort(
              ([a]: [string, unknown], [b]: [string, unknown]): number =>
                a < b ? -1 : a > b ? 1 : 0,
            ),
          )
        : value,
  );
  return createHash('sha256')
    .update(raw + '\n')
    .digest('hex');
}

/** 1만 단위를 넘는 저장 보고를 부분별로 검증한 뒤 앱의 전체 보고로 복원한다. */
export async function verifyLargeConversion(): Promise<void> {
  await verifyConversionSize(10_001);
  await verifyConversionSize(64_000);
}

/** 마지막 부분만 짧은 보고와 64부분을 모두 채운 보고를 각각 대조합니다. */
async function verifyConversionSize(count: number): Promise<void> {
  const request = 'a'.repeat(32);
  const access = {
    user_id: 'tester',
    tenant: 'test',
    profile_id: 'default',
    policy_revision: '1'.repeat(64),
  };
  const base = {
    user_id: access.user_id,
    tenant: access.tenant,
    source_ref: {
      source_id: request,
      source_version: request,
      source_sha256: '1'.repeat(64),
      registration_revision: '2'.repeat(64),
    },
    method: 'docx_text',
    complete: true,
    unread_ranges: [],
    warnings: [],
    origin: 'client_reported',
    coverage: 'reported_units_only',
    original_coverage: 'not_verified',
    semantic_validation: 'not_run',
  };
  const descriptor = {
    file: 'text',
    size_bytes: 1,
    sha256: createHash('sha256').update('x').digest('hex'),
  };
  const stored = new Map<string, unknown>();
  const parts: { part_id: string; part_revision: string }[] = [];
  for (let offset = 0; offset < count; offset += 1000) {
    const id = offset.toString(16).padStart(32, '0');
    const units = [];
    const descriptors: Record<string, typeof descriptor> = {};
    const components: Record<string, string> = {};
    for (
      let start = offset + 1;
      start <= Math.min(offset + 1000, count);
      start++
    ) {
      const unitId = 'p' + start;
      units.push({
        unit_id: unitId,
        location: { kind: 'paragraphs', start, end: start },
      });
      descriptors[unitId] = descriptor;
      components[unitId] = 'x';
    }
    const manifest = {
      ...base,
      id,
      kind: 'conversion_parts',
      request_id: id,
      conversion_request_id: request,
      part_index: parts.length,
      units,
      components: descriptors,
    };
    const revision = revisionOf(manifest);
    parts.push({ part_id: id, part_revision: revision });
    stored.set(id, { data: { manifest, revision, components, access } });
  }
  const manifest = {
    ...base,
    id: request,
    request_id: request,
    kind: 'conversions',
    parts,
    unit_count: count,
    text_bytes: count,
  };
  const { data } = conversionStoredSchema.parse({
    data: { manifest, revision: revisionOf(manifest), components: {}, access },
  });
  const result = await readConversionParts(
    data,
    async (id: string): Promise<unknown> => stored.get(id),
  );
  const units = result.units.map((unit) => ({
    ...unit,
    content: result.components[unit.unit_id],
  }));
  assert.equal(
    conversionReportSchema.parse({ ...base, units }).units.length,
    count,
  );
  if (count !== 64_000) return;
  const total =
    conversionStoredSchema.shape.data.shape.manifest.shape.unit_count;
  assert.equal(total.safeParse(64_000).success, true);
  assert.equal(total.safeParse(64_001).success, false);
  const cli = {
    schema_version: 1,
    type: 'result',
    request_id: request,
    source_ref: base.source_ref,
    state: 'complete',
    format: 'docx',
    receipt: { state: 'saved' },
  };
  const shape = conversionStoredSchema.shape.data.shape.manifest.shape;
  const notification =
    notificationDetailDataSchema.shape.conversion.unwrap().shape.manifest;
  const first = units[0];
  assert.ok(first);
  for (const size of [10_001, 64_000, 64_001]) {
    const selected: typeof units =
      size > count
        ? [...units, { ...first, unit_id: 'extra' }]
        : units.slice(0, size);
    assert.equal(
      conversionCliEventSchema.safeParse({
        ...cli,
        conversion: { ...base, units: selected },
      }).success,
      size <= count,
    );
    assert.equal(shape.units.safeParse(selected).success, size <= count);
    assert.equal(
      notification.safeParse({ ...manifest, units: selected }).success,
      size <= count,
    );
  }
  const partUnits =
    conversionPartStoredSchema.shape.data.shape.manifest.shape.units;
  assert.ok(partUnits.safeParse(units.slice(0, 1000)).success);
  assert.ok(!partUnits.safeParse(units.slice(0, 1001)).success);
  assert.ok(shape.parts.safeParse(parts).success);
  assert.ok(!shape.parts.safeParse([...parts, parts[0]]).success);
  assert.ok(shape.text_bytes.safeParse(20 * 1024 * 1024).success);
  assert.ok(!shape.text_bytes.safeParse(20 * 1024 * 1024 + 1).success);

  // 원문뿐 아니라 단위 목록도 응답에 담을 수 없을 때 고정된 부분에서 둘 다 복원한다.
  const selection = { tenant: access.tenant, profile: access.profile_id };
  const context: AnalysisContext = {
    active: {
      status: 'connected',
      connectionId: request,
      serverUrl: 'https://example.invalid/',
      userId: access.user_id,
      policyRevision: access.policy_revision,
      workspaces: [],
      selection,
      checkedAt: 'now',
    },
    selection,
    token: '',
    generation: 1,
  };
  const summary = {
    access,
    content_included: false,
    source_format: 'docx',
    conversion: { manifest, revision: data.revision, components: {} },
    corrections: [],
    events: [],
    workflow: {
      workflow_id: request,
      revision: '3'.repeat(64),
      source_ref: base.source_ref,
      conversion_ref: {
        conversion_id: request,
        conversion_revision: data.revision,
      },
      title: '대형 보고',
      target_document: null,
      state: 'review',
      pages: [{ whole_document: true, state: 'pending' }],
      approval: null,
      execution: null,
      resume_request_id: request,
      created_at: 'now',
      updated_at: 'now',
    },
  };
  const path = `notification-workflows/${request}`;
  const reader = new NotificationContentReader(
    async (_context: AnalysisContext, url: string): Promise<ReadApiResult> => {
      if (url === path) return apiFailure('input_limit', '응답 한도', 413);
      if (url === path + '?include_content=false')
        return { ok: true, value: summary };
      assert.ok(url.startsWith('analysis-conversion-parts/'));
      const id = url.slice('analysis-conversion-parts/'.length);
      return {
        ok: true,
        value: conversionPartStoredSchema.parse(stored.get(id)).data,
      };
    },
  );
  const opened = await reader.read(context, request);
  assert.ok(opened.ok);
  assert.deepEqual(opened.data.conversion?.manifest.units, result.units);
  assert.deepEqual(opened.data.conversion?.components, result.components);
  // 전체 입력을 만들 때 각 단위마다 같은 목록을 재탐색하지 않는지 확인한다.
  const firstUnit = opened.data.conversion?.manifest.units[0];
  assert.ok(firstUnit);
  const firstId = firstUnit.unit_id;
  let visits = 0;
  Object.defineProperty(firstUnit, 'unit_id', {
    get(): string {
      assert.ok(++visits < 10);
      return firstId;
    },
  });
  assert.equal(
    contentText(opened.data, { whole_document: true }, { 'unit:p1': '수정' }),
    '수정' + '\n\nx'.repeat(count - 1),
  );
  summary.conversion.manifest.text_bytes--;
  const changed = await reader.read(context, request);
  assert.ok(!changed.ok && changed.error.code === 'content_mismatch');
}

/** 실제 main 복원·개인 CLI·격리 HTTP를 연결하되 OS 키체인은 시험용 AES로 대체한다. */
export async function verifyResumableConversion(
  root: string,
  active: Extract<ConnectionSnapshot, { status: 'connected' }>,
  token: string,
  scope: ImportScope,
  item: Extract<SourceRegistrationRecord, { state: 'complete' }>['item'],
): Promise<void> {
  await verifyLargeConversion();
  const secret = randomBytes(32);
  const cipher: ConnectionCipher = {
    availability: async () => ({
      availability: 'protected',
      backend: 'macos_keychain',
    }),
    encrypt: async (plain: string): Promise<Buffer> => {
      const iv = randomBytes(12);
      const c = createCipheriv('aes-256-gcm', secret, iv);
      const out = Buffer.concat([c.update(plain), c.final()]);
      return Buffer.concat([iv, c.getAuthTag(), out]);
    },
    decrypt: async (raw: Buffer): Promise<string> => {
      const c = createDecipheriv('aes-256-gcm', secret, raw.subarray(0, 12));
      c.setAuthTag(raw.subarray(12, 28));
      return Buffer.concat([c.update(raw.subarray(28)), c.final()]).toString();
    },
  };
  const context: AnalysisContext = {
    active,
    token,
    generation: 1,
    selection: { tenant: scope.tenant, profile: scope.profileId },
  };
  const connection = {
    analysisContext: async (): Promise<AnalysisContext> => context,
    isAnalysisCurrent: (): boolean => true,
    onScopeChanged: (): void => {},
    analysisAccessFailure: (): void => {},
    getState: (): ConnectionResult => ({ ok: true, data: active }),
  };
  const recovery = new RecoveryService(
    connection,
    new ProtectedRecoveryStore(join(root, 'conversion-recovery'), cipher),
  );
  const requestId = randomUUID().replaceAll('-', '');
  const source = {
    sourceId: item.sourceId,
    sourceVersion: item.sourceVersion,
    sourceSha256: item.sourceSha256,
    registrationRevision: item.registrationRevision,
  };
  const sourceRef = {
    source_id: item.sourceId,
    source_version: item.sourceVersion,
    source_sha256: item.sourceSha256,
    registration_revision: item.registrationRevision,
  };
  const units = Array.from({ length: 1001 }, (_, index: number) => ({
    unit_id: `line${index + 1}`,
    location: {
      kind: 'lines',
      start: index + 1,
      end: index + 1,
      sheet: null,
      cells: null,
    },
    content: `남길 문자 ${index + 1}`,
  }));
  const body = {
    request_id: requestId,
    source_ref: sourceRef,
    method: 'verbatim',
    complete: true,
    unread_ranges: [],
    warnings: [],
    units,
    profile: scope.profileId,
  };
  const conversion = {
    ...body,
    format: item.format,
    state: 'complete',
    origin: 'client_reported',
    coverage: 'reported_units_only',
    original_coverage: 'not_verified',
    semantic_validation: 'not_run',
    diagnostics: [],
    unit_methods: {},
  };
  const workRoot = join(root, 'conversion-work');
  const relative = 'exec-fixture/work';
  const directory = join(workRoot, relative, `conversion-${requestId}-fixture`);
  await mkdir(workRoot, { mode: 0o700 });
  await mkdir(join(workRoot, 'exec-fixture'), { mode: 0o700 });
  await mkdir(join(workRoot, relative), { mode: 0o700 });
  await mkdir(directory, { mode: 0o700 });
  const report = JSON.stringify(body);
  const reportHash = createHash('sha256').update(report).digest('hex');
  await writeFile(join(directory, 'report.json'), report, { mode: 0o600 });
  await writeFile(
    join(directory, 'conversion.json'),
    JSON.stringify(conversion),
    { mode: 0o600 },
  );
  await writeFile(
    join(directory, 'report-owner.json'),
    JSON.stringify({
      user_id: scope.userId,
      tenant: scope.tenant,
      profile_id: scope.profileId,
      request_id: requestId,
      source_ref: sourceRef,
      report_sha256: reportHash,
    }),
    { mode: 0o600 },
  );
  // 중단 전에 첫 부분만 서버에 보관된 상황을 실제 API로 준비합니다.
  const partial = await fetch(
    `${active.serverUrl}tenants/${scope.tenant}/analysis-conversion-parts`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        ...body,
        request_id: createHash('sha256')
          .update(`conversion-part:${requestId}:0`)
          .digest('hex')
          .slice(0, 32),
        conversion_request_id: requestId,
        part_index: 0,
        units: units.slice(0, 1000),
      }),
    },
  );
  assert.equal(partial.status, 201);
  await writeProcessJournal(
    recovery,
    context,
    'pending-source-conversion',
    `source:${item.sourceId}:${item.sourceVersion}`,
    {
      requestId,
      source,
      resumeWorkDirectory: relative,
      reportSha256: reportHash,
    },
  );
  const options = {
    workRoot,
    projectRoot: resolve('..'),
    python: resolve('../.venv/bin/python'),
  };
  const request = {
    ...source,
    connectionId: scope.connectionId,
    expectedScope: {
      userId: scope.userId,
      tenant: scope.tenant,
      profileId: scope.profileId,
      policyRevision: scope.policyRevision,
      accessRevision: scope.accessRevision,
    },
  };
  const conversions = new SourceConversionService(
    connection,
    options,
    recovery,
  );
  const read = await conversions.read(request);
  assert.ok(read.ok && read.data);
  assert.equal(read.data.canResumeUpload, true);
  const before = await readFile(
    join(root, 'server/test-request-paths.txt'),
    'utf8',
  );
  const started = await conversions.start({
    ...request,
    ocr: 'never',
    ocrLanguage: 'eng',
  });
  assert.ok(started.ok && started.data);
  assert.equal(started.data.requestId, requestId);
  let completed = started;
  for (let count = 0; count < 150; count++) {
    await new Promise<void>((done) => setTimeout(done, 30));
    const next = await conversions.read(request);
    assert.ok(next.ok && next.data);
    completed = next;
    if (next.data.receiptState === 'saved') break;
  }
  assert.ok(completed.ok && completed.data);
  const confirmed = await fetch(
    `${active.serverUrl}tenants/${scope.tenant}/analysis-conversions/${conversionId(scope.tenant, scope.userId, requestId)}?profile=${scope.profileId}`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
  assert.equal(
    confirmed.status,
    200,
    JSON.stringify(completed.data.diagnosticCodes),
  );
  await readConversionParts(
    conversionStoredSchema.parse(await confirmed.json()).data,
    async (partId: string): Promise<unknown> => {
      const part = await fetch(
        `${active.serverUrl}tenants/${scope.tenant}/analysis-conversion-parts/${partId}?profile=${scope.profileId}`,
        { headers: { Authorization: `Bearer ${token}` } },
      );
      return await part.json();
    },
  );
  assert.equal(completed.data.receiptState, 'saved', completed.data.message);
  assert.equal(completed.data.report?.units.length, 1001);
  assert.deepEqual(completed.data.report?.units, units);
  const after = (
    await readFile(join(root, 'server/test-request-paths.txt'), 'utf8')
  ).slice(before.length);
  assert.equal(
    after.split('\n').some((path: string): boolean => path.endsWith('/file')),
    false,
  );
  assert.equal(await readFile(join(directory, 'report.json'), 'utf8'), report);
  const restarted = new SourceConversionService(
    connection,
    options,
    new RecoveryService(
      connection,
      new ProtectedRecoveryStore(join(root, 'conversion-recovery'), cipher),
    ),
  );
  const restored = await restarted.read(request);
  assert.ok(restored.ok && restored.data);
  assert.equal(restored.data.receiptState, 'saved');
  assert.deepEqual(restored.data.report?.units, units);
  console.log(
    'PASS protected main restart → same-request report-only CLI resume → verified multipart GET; no original download or OCR',
  );
  const failedRequestId = randomUUID().replaceAll('-', '');
  const failed = await fetch(
    `${active.serverUrl}tenants/${scope.tenant}/analysis-conversions`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        ...body,
        request_id: failedRequestId,
        units: [],
        complete: false,
        unread_ranges: ['whole source: conversion_worker_exception'],
        warnings: ['conversion_attempt_no_text'],
      }),
    },
  );
  assert.equal(failed.status, 201, await failed.text());
  const previousEntries = await readProcessJournal(
    recovery,
    context,
    'pending-source-conversion',
  );
  const previousEntry = previousEntries.find(
    (entry) => entry.key === `source:${item.sourceId}:${item.sourceVersion}`,
  );
  assert.ok(previousEntry);
  await writeProcessJournal(
    recovery,
    context,
    'pending-source-conversion',
    `source:${item.sourceId}:${item.sourceVersion}`,
    { requestId: failedRequestId, source },
    previousEntry.revision,
  );
  const failedReader = new SourceConversionService(
    connection,
    options,
    recovery,
  );
  const observed = await failedReader.read(request);
  assert.ok(observed.ok && observed.data);
  assert.equal(observed.data.state, 'failed');
  assert.equal(observed.data.receiptState, 'saved');
  assert.ok(observed.data.reference);
  assert.deepEqual(observed.data.report?.units, []);
  assert.equal(observed.data.report?.complete, false);
  console.log(
    'PASS main preserves confirmed zero-text failure and reference without marking conversion complete or partial',
  );
}
