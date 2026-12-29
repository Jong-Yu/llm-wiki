import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  createHash,
  createCipheriv,
  createDecipheriv,
  randomBytes,
} from 'node:crypto';
import { ConnectionService } from '@main/backend/ConnectionService';
import type { AnalysisContext } from '@main/backend/ConnectionService';
import { ProtectedRecoveryStore } from '@main/backend/ProtectedRecoveryStore';
import { RecoveryService } from '@main/backend/RecoveryService';
import type { ConnectionCipher } from '@main/backend/ProtectedConnectionStore';
import { DocumentTaskService } from '@main/backend/DocumentTaskService';
import { SourceConversionService } from '@main/backend/SourceConversionService';
import { AnalysisService } from '@main/backend/AnalysisService';
import {
  readProcessJournal,
  writeProcessJournal,
} from '@main/backend/processRecovery';
import { verifyImportProcessing } from './import-processing';
import { verifyUpdateReview } from './update-review';
import { verifyNotificationDelivery } from './notification-delivery';
import { verifyPageCorrections } from './page-corrections';
import { verifyPageOcr } from './page-ocr';
import { verifyImageRecovery } from './image-recovery';
import { verifyImageRecoveryNotifications } from './image-recovery-notifications';
import { verifyRegistrationContent } from './registration-content';
import {
  verifyNotifications,
  verifyMissingRegistration,
} from './notifications';
import {
  conversionId,
  conversionMessage,
} from '@main/backend/sourceConversionProtocol';
import type { RecoveryResult } from '@contracts/recovery.contract';
import type {
  DocumentTask,
  DocumentTaskCreateRequest,
  DocumentTaskSession,
} from '@contracts/documentTasks.contract';
import type {
  AnalysisJob,
  AnalysisStartRequest,
} from '@contracts/analysis.contract';
import type { SourceConversionRun } from '@contracts/sourceConversion.contract';
import {
  conversionNeedsTextReview,
} from '@contracts/sourceConversion.contract';

const root = process.env.WIKI_TASK_TEST_ROOT!;
const python = process.env.WIKI_TASK_TEST_PYTHON!;
const one = '1'.repeat(32),
  two = '2'.repeat(32),
  three = '3'.repeat(32),
  revision = 'a'.repeat(64);
const privateKey = randomBytes(32);
// 운영 OS 암호화 대신 같은 프로세스의 격리 AES 키로 디스크 보존·CAS만 검증합니다.
const cipher: ConnectionCipher = {
  availability: async () => ({
    availability: 'protected',
    backend: 'macos_keychain',
  }),
  encrypt: async (plain: string): Promise<Buffer> => {
    const iv = randomBytes(12);
    const encoder = createCipheriv('aes-256-gcm', privateKey, iv);
    const encrypted = Buffer.concat([encoder.update(plain), encoder.final()]);
    return Buffer.concat([iv, encoder.getAuthTag(), encrypted]);
  },
  decrypt: async (bytes: Buffer): Promise<string> => {
    const decoder = createDecipheriv(
      'aes-256-gcm',
      privateKey,
      bytes.subarray(0, 12),
    );
    decoder.setAuthTag(bytes.subarray(12, 28));
    return Buffer.concat([
      decoder.update(bytes.subarray(28)),
      decoder.final(),
    ]).toString();
  },
};
const context: AnalysisContext = {
  active: {
    status: 'connected',
    connectionId: 'connection-one',
    serverUrl: 'http://127.0.0.1:18766/api/v1/',
    userId: 'tester',
    policyRevision: revision,
    accessRevision: 'access-one',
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
  token: 'private-token-never-persist',
  generation: 1,
  selection: { tenant: 'fixture', profile: 'default' },
};
const connection = new ConnectionService();
let current = true;
connection.analysisContext = async () => context;
connection.isAnalysisCurrent = () => current;
connection.onScopeChanged = (): void => {};
connection.analysisAccessFailure = (): void => {};
const actor = {
  user_id: 'tester',
  tenant: 'fixture',
  profile_id: 'default',
  domain: null,
  viewpoint: null,
  policy_revision: revision,
  access_revision: 'access-one',
};
const item: DocumentTaskCreateRequest['item'] = {
  kind: 'source',
  sourceId: one,
  sourceVersion: two,
  sourceSha256: revision,
  registrationRevision: revision,
  title: '실제 흐름 검증 자료',
  sizeBytes: 20,
  format: 'pdf',
  linkedDocumentCount: 0,
  analysisStatus: 'not_started',
};
const project = join(root, 'runtime');
await mkdir(join(project, 'tools'), { recursive: true, mode: 0o700 });
await writeFile(
  join(project, 'tools/source_conversion_cli.py'),
  `import json, sys, time\nfrom pathlib import Path\nargs=sys.argv\ndef arg(name): return args[args.index(name)+1]\nwith open('executions.txt','a') as f: f.write('run\\n')\nprint(json.dumps({'schema_version':1,'type':'progress','stage':'convert','completed':4,'total':170,'location':'page:4'}),flush=True)\ntime.sleep(.05)\nprint(json.dumps({'schema_version':1,'type':'error','error':{'code':'worker_failed'}}),flush=True)\nprint(json.dumps({'schema_version':1,'type':'result','request_id':arg('--request-id'),'source_ref':{'source_id':arg('--source-id'),'source_version':arg('--source-version'),'source_sha256':arg('--source-sha256'),'registration_revision':arg('--registration-revision')},'state':'failed','format':'pdf','conversion':None,'error':{'code':'worker_failed'},'receipt':{'state':'not_submitted'}}),flush=True)\n`,
);
let postCount = 0;
let receiptGets = 0;
let conversionGets = 0;
let legacyReportVisible = false;
let submittedRequestId: string | null = null;
let remoteRequest: string | null = null;
let remoteDocument = 'saved.md';
let receiptVisible = true;
const reviewRequestId = 'c'.repeat(32);
const emptyRequestId = 'b'.repeat(32);
const reviewReport: NonNullable<SourceConversionRun['report']> = {
  method: 'pdf_text',
  complete: false,
  units: Array.from({ length: 170 }, (_, index: number) => ({
    unit_id: `page${index + 1}`,
    location: { kind: 'pages' as const, start: index + 1, end: index + 1 },
    content: `preserved OCR text ${index + 1}`,
  })),
  unread_ranges: Array.from(
    { length: 30 },
    (_, index: number): string =>
      `page ${index + 1}: ocr_low_or_missing_confidence_text_retained_manual_review_required`,
  ),
  warnings: [
    ...Array.from(
      { length: 99 },
      (_, index: number): string => `warning ${index}`,
    ),
    'remaining scopes: additional diagnostics exceed the report limit',
  ],
  origin: 'client_reported',
  coverage: 'reported_units_only',
  original_coverage: 'not_verified',
  semantic_validation: 'not_run',
  diagnostics: [],
  unit_methods: {},
};
const fetchOriginal = globalThis.fetch;
const emptyReport = {
  ...reviewReport,
  units: [],
  warnings: ['conversion_attempt_no_text'],
  unread_ranges: ['whole source: conversion_worker_exception'],
};
/** 서버 쓰기 유실은 의도적으로 발생시키고 이후 GET만 같은 작업을 반환합니다. */
globalThis.fetch = async (
  input: string | URL | Request,
  options?: RequestInit,
): Promise<Response> => {
  const url = String(input);
  const envelope = (data: unknown): Response =>
    Response.json({ data, meta: { trace_id: one } });
  if (options?.method === 'POST') {
    postCount += 1;
    assert.equal(typeof options.body, 'string');
    const body = JSON.parse(String(options.body));
    remoteRequest = body.request_id;
    remoteDocument = body.document;
    throw new Error('simulated lost response after server commit');
  }
  if (url.includes('/sources/'))
    return envelope({
      source_id: one,
      title: item.title,
      current_version: two,
      registration_revision: revision,
      versions: [
        {
          source_id: one,
          source_version: two,
          source_sha256: revision,
          size_bytes: 20,
          kind: 'file',
          format: 'pdf',
          filename: 'fixture.pdf',
          title: item.title,
          created_at: new Date().toISOString(),
          actor,
        },
      ],
      documents: [],
      access: actor,
    });
  if (url.includes('/analysis-conversions/')) {
    conversionGets += 1;
    const empty = url.endsWith(
      `/${conversionId('fixture', 'tester', emptyRequestId)}?profile=default`,
    );
    const report = empty ? emptyReport : reviewReport;
    const reportRequestId = empty ? emptyRequestId : reviewRequestId;
    const reviewId = conversionId('fixture', 'tester', reportRequestId);
    if (url.includes(`/analysis-conversions/${reviewId}`))
      return envelope({
        manifest: {
          ...report,
          id: reviewId,
          kind: 'conversions',
          user_id: 'tester',
          tenant: 'fixture',
          request_id: reportRequestId,
          source_ref: {
            source_id: one,
            source_version: two,
            source_sha256: revision,
            registration_revision: revision,
          },
          units: report.units.map(({ content: _content, ...unit }) => unit),
        },
        revision,
        components: Object.fromEntries(
          report.units.map((unit) => [unit.unit_id, unit.content]),
        ),
        access: actor,
      });
    if (legacyReportVisible || submittedRequestId) {
      const requestId = submittedRequestId ?? 'e'.repeat(32);
      const id = conversionId('fixture', 'tester', requestId);
      assert.ok(url.includes(`/analysis-conversions/${id}`));
      return envelope({
        manifest: {
          id,
          kind: 'conversions',
          user_id: 'tester',
          tenant: 'fixture',
          request_id: requestId,
          source_ref: {
            source_id: one,
            source_version: two,
            source_sha256: revision,
            registration_revision: revision,
          },
          method: 'pdf_text',
          complete: true,
          unread_ranges: [],
          warnings: [],
          origin: 'client_reported',
          coverage: 'reported_units_only',
          original_coverage: 'not_verified',
          semantic_validation: 'not_run',
          units: [
            { unit_id: 'page1', location: { kind: 'pages', start: 1, end: 1 } },
          ],
        },
        revision,
        components: { page1: 'fixture converted text' },
        access: actor,
      });
    }
    return Response.json(
      { error: { code: 'not_found', message: 'not found' } },
      { status: 404 },
    );
  }
  if (url.includes('/requests/')) {
    receiptGets += 1;
    if (!receiptVisible)
      return Response.json(
        { error: { code: 'not_found', message: 'not found' } },
        { status: 404 },
      );
    assert.ok(remoteRequest && url.endsWith(remoteRequest));
    return envelope({
      request_id: remoteRequest,
      state: 'complete',
      job_id: three,
      access: actor,
    });
  }
  if (url.includes('/results/'))
    return envelope({
      request_id: two,
      state: 'complete',
      saved: true,
      receipt: {
        actor,
        document: remoteDocument,
        stage: 'prepare_wiki',
        source_revision: revision,
        graph_revision: null,
        state_revision: null,
        bundle_id: two,
        bundle_revision: revision,
        review_status: 'unreviewed',
      },
      validation_report: null,
      current_output: { status: 'current' },
      cleanup_failures: [],
      access: actor,
    });
  if (url.includes('/analysis-jobs/'))
    return envelope({ ...job(), access: actor });
  throw new Error(`Unexpected fixture request: ${url}`);
};
/** Wiki 저장 성공과 추출 실패를 구분하는 서버 응답입니다. */
function job(): AnalysisJob {
  return {
    actor,
    job_id: three,
    tenant: 'fixture',
    user_id: 'tester',
    request_id: remoteRequest!,
    created_at: new Date().toISOString(),
    source_ref: {
      source_id: one,
      source_version: two,
      source_sha256: revision,
      registration_revision: revision,
      size_bytes: 20,
    },
    targets: [
      {
        document: remoteDocument,
        source_revision: revision,
        state_revision: null,
      },
    ],
    outputs: ['wiki', 'ontology'],
    state: 'claimed',
    run_id: one,
    reported_status: 'failed',
    job_revision: revision,
    events: [],
    active_input_ref: null,
    analysis_basis_ref: null,
    legacy_rebase_required: false,
    lease_status: 'expired',
    lease_expires_at: null,
    basis_status: 'current',
    blockers: [],
    input_readiness: 'ready',
    result_summary: {
      status: 'partial',
      saved_count: 1,
      required_count: 2,
      results: [
        {
          request_id: two,
          stage: 'prepare_wiki',
          document: remoteDocument,
          run_id: one,
          state: 'complete',
          saved: true,
        },
      ],
    },
  };
}
/** 재접속에서 connectionId가 바뀌어도 현재 주체·권한은 그대로 전달합니다. */
function session(): DocumentTaskSession {
  return {
    connectionId: context.active.connectionId,
    expectedScope: {
      userId: context.active.userId,
      tenant: context.selection.tenant,
      profileId: context.selection.profile,
      policyRevision: context.active.policyRevision,
      accessRevision: context.active.accessRevision,
    },
  };
}
/** 새 서비스 인스턴스로 디스크 복원과 기존 실행 어댑터를 같이 검사합니다. */
function services(
  name: string = 'history',
  maxEntries: number = 4096,
): {
  tasks: DocumentTaskService;
  conversions: SourceConversionService;
  analysis: AnalysisService;
  recovery: RecoveryService;
} {
  const recovery = new RecoveryService(
    connection,
    new ProtectedRecoveryStore(join(root, name), cipher, maxEntries),
  );
  const legacy = new RecoveryService(
    connection,
    new ProtectedRecoveryStore(join(root, 'legacy'), cipher),
  );
  const tasks = new DocumentTaskService(connection, recovery);
  const conversions = new SourceConversionService(
    connection,
    { workRoot: join(root, 'conversions'), projectRoot: project, python },
    legacy,
    tasks,
  );
  const analysis = new AnalysisService(
    connection,
    legacy,
    join(root, 'analysis'),
    tasks,
  );
  tasks.connect({
    conversion: (request) => conversions.read(request),
    analysis: (request) => analysis.read(request),
  });
  return { tasks, conversions, analysis, recovery };
}
/** 실제 자식 프로세스의 종료를 기다리되 조회 중 재실행을 허용하지 않습니다. */
async function finished(
  conversions: SourceConversionService,
  task: DocumentTask,
): Promise<SourceConversionRun> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const result = await conversions.read({
      ...session(),
      ...task.source,
      taskId: task.taskId,
    });
    assert.ok(result.ok && result.data);
    if (result.data.state !== 'running') return result.data;
    await new Promise<void>((resolve) => setTimeout(resolve, 30));
  }
  throw new Error('conversion did not finish');
}

/** 저장 계속과 중복 조회 모두 기존 보고를 한 번만 확정합니다. */
async function verifyConversionReceipts(
  failure: SourceConversionRun,
): Promise<void> {
  const name = 'receipt-retry';
  const { tasks, conversions, recovery } = services(name);
  const created = await tasks.create({
    ...session(),
    item,
    targetDocument: 'receipt.md',
  });
  assert.ok(created.ok);
  const { taskId, source } = created.data;
  const request = { ...session(), ...source, taskId };
  const requestId = 'e'.repeat(32);
  await tasks.observeConversion(context, taskId, {
    ...failure,
    requestId,
    state: 'report_unconfirmed',
    receiptState: 'unconfirmed',
  });
  const before = await conversions.read(request);
  assert.ok(before.ok && before.data?.receiptState === 'unconfirmed');
  const original = globalThis.fetch;
  legacyReportVisible = true;
  try {
    const result = await conversions.start({
      ...request,
      ocr: 'auto',
      ocrLanguage: 'eng',
    });
    assert.ok(result.ok && result.data?.requestId === requestId);
    assert.equal(result.data.state, 'complete');
    assert.equal(conversions.activeCount, 0);
    const list = await services(name).tasks.list(session());
    assert.ok(list.ok);
    assert.deepEqual(
      list.data.items[0].conversions.map((run) => run.receiptState),
      ['saved'],
    );

    // 재시작 뒤 같은 조회를 겹치고 첫 응답만 늦게 실패시킵니다.
    const restarted = services(name);
    let gets = 0;
    globalThis.fetch = async (input, options): Promise<Response> => {
      if (String(input).includes('/analysis-conversions/') && ++gets === 1) {
        await new Promise<void>((done) => setTimeout(done, 60));
        throw new Error('offline');
      }
      return original(input, options);
    };
    await Promise.all([
      restarted.conversions.read(request),
      restarted.conversions.read(request),
    ]);
    assert.equal(gets, 1);
    const verified = await restarted.conversions.read(request);
    assert.ok(verified.ok && verified.data?.state === 'complete');
    assert.equal(verified.data.receiptState, 'saved');
    assert.equal(gets, 2);

    // 구 버전에서 저장된 모순된 상태도 같은 요청의 GET으로 바로잡습니다.
    const entries = await recovery.readContext(
      context,
      'pending-source-conversion',
    );
    assert.ok(entries.ok);
    const entry = entries.data.entries[0];
    const payload = JSON.parse(entry.payload);
    assert.equal(payload.snapshot.state, 'complete');
    payload.snapshot.state = 'report_unconfirmed';
    await writeProcessJournal(
      recovery,
      context,
      entry.kind,
      entry.key,
      payload,
      entry.revision,
    );
    const repaired = await services(name).conversions.read(request);
    assert.ok(repaired.ok && repaired.data?.state === 'complete');
    assert.equal(gets, 3);
  } finally {
    legacyReportVisible = false;
    globalThis.fetch = original;
    await conversions.stop();
  }
}

/** 같은 연결로 원래 공간에 돌아온 경우 새 세대에서 같은 요청의 영수증을 조회합니다. */
async function verifyConversionRoundTrip(
  failure: SourceConversionRun,
): Promise<void> {
  const { tasks, conversions } = services('round-trip');
  const created = await tasks.create({
    ...session(),
    item,
    targetDocument: 'round-trip.md',
  });
  assert.ok(created.ok);
  const { taskId, source } = created.data;
  const request = { ...session(), ...source, taskId };
  await tasks.observeConversion(context, taskId, {
    ...failure,
    requestId: 'e'.repeat(32),
    state: 'report_unconfirmed',
    receiptState: 'unconfirmed',
  });
  const before = await conversions.read(request);
  assert.ok(before.ok && before.data?.receiptState === 'unconfirmed');
  const originalContext = connection.analysisContext;
  const originalCurrent = connection.isAnalysisCurrent;
  const returned = { ...context, generation: context.generation + 2 };
  connection.analysisContext = async () => returned;
  connection.isAnalysisCurrent = (value: AnalysisContext): boolean =>
    value.generation === returned.generation;
  legacyReportVisible = true;
  try {
    const gets = conversionGets;
    const result = await conversions.read(request);
    assert.ok(result.ok && result.data?.receiptState === 'saved');
    assert.equal(result.data.state, 'complete');
    assert.equal(result.data.requestId, before.data.requestId);
    assert.equal(conversionGets, gets + 1);
  } finally {
    legacyReportVisible = false;
    connection.analysisContext = originalContext;
    connection.isAnalysisCurrent = originalCurrent;
  }
}

/** 응답이 유실된 등록은 같은 공간의 같은 요청만 막고, 확인한 건만 정리합니다. */
async function verifyRegistrationIsolation(): Promise<void> {
  const { tasks, recovery } = services('registration-isolation');
  const created = await tasks.create({
    ...session(),
    item,
    targetDocument: 'second.md',
  });
  assert.ok(created.ok);
  const { taskId, source, registration, targetDocument } = created.data;
  const first: AnalysisStartRequest = {
    connectionId: context.active.connectionId,
    ...source,
    targetDocument: 'first.md',
    registration: { requestId: one, title: item.title },
    outputs: ['wiki', 'ontology'],
  };
  const second = {
    ...first,
    taskId,
    targetDocument,
    registration: { requestId: registration.requestId, title: item.title },
  };
  const other = structuredClone(context);
  other.selection.tenant = 'other';
  other.active.selection = other.selection;
  other.active.workspaces[0].id = other.selection.tenant;
  other.generation += 1;
  const originalContext = connection.analysisContext;
  const analysis = new AnalysisService(connection, recovery, undefined, tasks);
  let posts = postCount;
  const gets = receiptGets;
  receiptVisible = false;
  try {
    const lost = await analysis.start(first);
    assert.ok(!lost.ok && lost.error.code === 'network_error');
    const original = await readProcessJournal(
      recovery,
      context,
      'pending-analysis',
    );
    assert.equal(original.length, 1);
    const next = await analysis.start(second);
    assert.equal(next.ok ? null : next.error.code, 'network_error');
    assert.equal(postCount, posts + 2);
    assert.equal(receiptGets, gets);
    assert.equal(
      (await readProcessJournal(recovery, context, 'pending-analysis')).length,
      2,
    );
    const restored = new AnalysisService(connection, recovery);
    const detail = await restored.read({
      connectionId: first.connectionId,
      jobId: three,
    });
    assert.ok(
      detail.ok && detail.data.job.request_id === registration.requestId,
    );
    assert.deepEqual(
      await readProcessJournal(recovery, context, 'pending-analysis'),
      original,
    );

    // 여러 문서를 함께 등록하면 접수가 겹쳐도 거절하지 않고 모두 보냅니다.
    const together = ['4', '5', '6'].map((digit) => ({
      ...first,
      targetDocument: `together-${digit}.md`,
      registration: { requestId: digit.repeat(32), title: item.title },
    }));
    const sent = postCount;
    const results = await Promise.all([
      ...together.map((request) => analysis.start(request)),
      analysis.start(together[0]!),
    ]);
    assert.deepEqual(
      results.map((result) => (result.ok ? null : result.error.code)),
      ['network_error', 'network_error', 'network_error', 'analysis_busy'],
    );
    assert.equal(postCount, sent + 3);
    posts += 3;

    connection.analysisContext = async () => other;
    const switched = await analysis.start(first);
    assert.ok(!switched.ok && switched.error.code === 'network_error');
    assert.equal(postCount, posts + 3);
    assert.equal(receiptGets, gets);
    connection.analysisContext = originalContext;
    const duplicate = await restored.start(first);
    assert.ok(!duplicate.ok && duplicate.error.code === 'creation_unconfirmed');
    assert.equal(receiptGets, gets + 1);
    assert.equal(postCount, posts + 3);
  } finally {
    connection.analysisContext = originalContext;
    receiptVisible = true;
  }
}

/** 저장된 문자 없음 보고도 재시작 후 직접 입력에 쓸 수 있어야 합니다. */
async function verifyEmptyConversion(
  failure: SourceConversionRun,
): Promise<void> {
  const name = 'no-text';
  const { tasks } = services(name);
  const created = await tasks.create({
    ...session(),
    item,
    targetDocument: 'empty.md',
  });
  assert.ok(created.ok);
  const { taskId, source } = created.data;
  const reference = {
    ...source,
    requestId: emptyRequestId,
    conversionId: conversionId('fixture', 'tester', emptyRequestId),
    conversionRevision: revision,
  };
  await tasks.observeConversion(context, taskId, {
    ...failure,
    requestId: emptyRequestId,
    receiptState: 'saved',
    report: emptyReport,
    reference,
  });
  const gets = conversionGets;
  const restored = await services(name).tasks.read({ ...session(), taskId });
  assert.ok(restored.ok && restored.data.conversion);
  assert.equal(restored.data.conversion.state, 'failed');
  assert.equal(restored.data.conversion.receiptState, 'saved');
  assert.deepEqual(restored.data.conversion.reference, reference);
  assert.deepEqual(restored.data.conversion.report, emptyReport);
  assert.equal(conversionGets, gets + 1);
  assert.ok(!('report' in restored.data.task.conversions[0]));
}

/** 자식 종료 후 마지막 기록이 끝나기 전의 중단 요청은 확정 결과를 바꾸지 않습니다. */
async function verifyLateCancel(): Promise<void> {
  const { tasks, recovery } = services('late-cancel');
  const created = await tasks.create({
    ...session(),
    item,
    targetDocument: 'cancel.md',
  });
  assert.ok(created.ok);
  const { taskId, source } = created.data;
  const request = { ...session(), ...source, taskId };
  let writing = false;
  let release!: () => void;
  const pause = new Promise<void>((resolve) => {
    release = resolve;
  });
  const capture = recovery.capture.bind(recovery);
  recovery.capture = async (...args): Promise<RecoveryResult> => {
    if (
      args[1] === 'pending-source-conversion' &&
      JSON.parse(args[3]).snapshot.state === 'complete'
    ) {
      writing = true;
      await pause;
    }
    return capture(...args);
  };
  const projectRoot = join(root, 'submit-only');
  await mkdir(join(projectRoot, 'tools'), { recursive: true, mode: 0o700 });
  await writeFile(
    join(projectRoot, 'tools/source_conversion_cli.py'),
    `print('{"schema_version":1,"type":"progress","stage":"submit","completed":1}')\n`,
  );
  const conversions = new SourceConversionService(
    connection,
    { projectRoot, python, workRoot: join(root, 'conversions') },
    undefined,
    tasks,
  );
  const started = await conversions.start({
    ...request,
    ocr: 'auto',
    ocrLanguage: 'eng',
  });
  assert.ok(started.ok && started.data);
  const { requestId } = started.data;
  submittedRequestId = requestId;
  try {
    const deadline = Date.now() + 5000;
    while (!writing && Date.now() < deadline)
      await new Promise<void>((resolve) => setTimeout(resolve, 10));
    assert.ok(writing);
    const cancelled = await conversions.cancel({ ...request, requestId });
    assert.ok(cancelled.ok && cancelled.data?.state === 'complete');
    assert.equal(cancelled.data.receiptState, 'saved');
  } finally {
    release();
    await conversions.stop();
    submittedRequestId = null;
  }
  const result = await conversions.read(request);
  assert.ok(result.ok && result.data?.state === 'complete');
}

/** 다운로드 중단은 새 변환으로, 제출 중단은 같은 요청의 확인으로 복원합니다. */
async function verifyInterruptedConversion(): Promise<void> {
  for (const stage of ['download', 'submit', 'prepare'] as const) {
    const name = `interrupted-${stage}`;
    const { tasks, recovery } = services(name);
    const created = await tasks.create({
      ...session(),
      item,
      targetDocument: `${name}.md`,
    });
    assert.ok(created.ok);
    const { taskId, source } = created.data;
    const snapshot: SourceConversionRun = {
      requestId: three,
      source,
      state: 'running',
      receiptState: 'pending',
      progress: stage === 'prepare' ? null : { stage, completed: 0 },
      format: null,
      report: null,
      reference: null,
      message: '변환 중',
      diagnosticCodes: [],
      cleanupWarning: false,
    };
    const resumeWorkDirectory = `exec-${name}/work`;
    const directory = join(
      root,
      'conversions',
      resumeWorkDirectory,
      `conversion-${three}-test`,
    );
    await mkdir(directory, { recursive: true, mode: 0o700 });
    // 구 버전에서 재시도 기록을 먼저 쓰고 작업 이력을 쓰기 전에 종료된 경우입니다.
    await tasks.observeConversion(
      context,
      taskId,
      stage === 'prepare'
        ? {
            ...snapshot,
            requestId: one,
            state: 'failed',
            receiptState: 'not_submitted',
          }
        : snapshot,
    );
    await writeProcessJournal(
      recovery,
      context,
      'pending-source-conversion',
      `task:${taskId}`,
      {
        requestId: three,
        source,
        snapshot,
        resumeWorkDirectory,
      },
    );
    const { conversions, recovery: reopened } = services(name);
    const request = { ...session(), ...source, taskId };
    const restored = await conversions.read(request);
    assert.ok(restored.ok && restored.data);
    assert.equal(restored.data.canResumeUpload, false);
    assert.equal(
      restored.data.receiptState,
      stage === 'submit' ? 'unconfirmed' : 'not_submitted',
    );
    if (stage === 'prepare') {
      // 새 요청을 쓰기 직전 다른 창이 작업 판본만 바꿔도 양쪽 모두 이전 시도를 유지합니다.
      const original = await reopened.readContext(
        context,
        'pending-source-conversion',
      );
      const history = await reopened.readContext(context, 'document-tasks');
      assert.ok(original.ok && history.ok);
      const task = history.data.entries[0];
      const capture = reopened.capture.bind(reopened);
      reopened.capture = async (
        ...args: Parameters<RecoveryService['capture']>
      ): Promise<RecoveryResult> => {
        if (args[1] === 'pending-source-conversion')
          await capture(
            context,
            task.kind,
            task.key,
            task.payload,
            task.revision,
          );
        return capture(...args);
      };
      const conflict = await conversions.start({
        ...request,
        ocr: 'never',
        ocrLanguage: 'eng',
      });
      reopened.capture = capture;
      assert.ok(
        !conflict.ok && conflict.error.code === 'conversion_start_failed',
      );
      assert.equal(conversions.activeCount, 0);
      assert.deepEqual(
        await reopened.readContext(context, 'pending-source-conversion'),
        original,
      );
      const unchanged = await reopened.readContext(context, 'document-tasks');
      assert.ok(unchanged.ok);
      assert.notEqual(unchanged.data.entries[0].revision, task.revision);
      assert.equal(unchanged.data.entries[0].payload, task.payload);
    }
    const retry = await conversions.start({
      ...request,
      ocr: 'never',
      ocrLanguage: 'eng',
    });
    if (stage !== 'submit') {
      assert.equal(restored.data.state, 'failed');
      assert.ok(retry.ok && retry.data);
      assert.notEqual(retry.data.requestId, three);
      await finished(conversions, created.data);
      await conversions.stop();
      if (stage === 'prepare') {
        const list = await tasks.list(session());
        assert.ok(list.ok);
        assert.deepEqual(
          list.data.items[0].conversions.map((run) => run.requestId),
          [one, three, retry.data.requestId],
        );
      }
    } else {
      assert.ok(!retry.ok && retry.error.code === 'report_unconfirmed');
      const source_ref = {
        source_id: one,
        source_version: two,
        source_sha256: revision,
        registration_revision: revision,
      };
      const body = {
        request_id: three,
        profile: actor.profile_id,
        source_ref,
        method: 'pdf_text',
        complete: true,
        warnings: [],
        unread_ranges: [],
        units: [
          {
            unit_id: 'p1',
            location: {
              kind: 'pages',
              start: 1,
              end: 1,
              sheet: null,
              cells: null,
            },
            content: '원문',
          },
        ],
      };
      const report = JSON.stringify(body);
      const report_sha256 = createHash('sha256').update(report).digest('hex');
      await writeFile(join(directory, 'report.json'), report, { mode: 0o600 });
      await writeFile(
        join(directory, 'conversion.json'),
        JSON.stringify({ ...reviewReport, ...body, state: 'complete' }),
        { mode: 0o600 },
      );
      for (const user_id of ['other', actor.user_id]) {
        await writeFile(
          join(directory, 'report-owner.json'),
          JSON.stringify({
            user_id,
            tenant: actor.tenant,
            profile_id: actor.profile_id,
            request_id: three,
            source_ref,
            report_sha256,
          }),
          { mode: 0o600 },
        );
        const checked = await conversions.read(request);
        assert.ok(checked.ok && checked.data);
        assert.equal(checked.data.canResumeUpload, user_id === actor.user_id);
      }
      await writeFile(join(directory, 'report.json'), report + ' ');
      const changed = await conversions.read(request);
      assert.ok(changed.ok && changed.data && !changed.data.canResumeUpload);
    }
  }
}

try {
  const unchangedReview = JSON.stringify(reviewReport);
  assert.equal(conversionNeedsTextReview(reviewReport), true);
  const slidesReview = {
    ...reviewReport,
    unread_ranges: [121, 122, 124, 128, 136].map(
      (slide: number): string =>
        `slide ${slide}: ocr_low_or_missing_confidence_text_retained_manual_review_required`,
    ),
  };
  assert.equal(conversionNeedsTextReview(slidesReview), true);
  assert.match(conversionMessage('partial', slidesReview), /OCR 문자 확인/);
  assert.equal(
    conversionNeedsTextReview({
      ...reviewReport,
      unread_ranges: [
        'frame 1: ocr_low_or_missing_confidence_text_retained_manual_review_required',
      ],
    }),
    true,
  );
  for (const unread of [
    [],
    ['remaining source: conversion_checkpoint_read_failed'],
    [...reviewReport.unread_ranges, 'page 171: pdf_page_failed'],
    [
      'page 0: ocr_low_or_missing_confidence_text_retained_manual_review_required',
    ],
    [
      'slide 0: ocr_low_or_missing_confidence_text_retained_manual_review_required',
    ],
    [...slidesReview.unread_ranges, 'slide 124: picture_content_not_read'],
    [
      'page 1: ocr_low_or_missing_confidence_text_retained_manual_review_required_extra',
    ],
  ])
    assert.equal(
      conversionNeedsTextReview({ ...reviewReport, unread_ranges: unread }),
      false,
    );
  assert.equal(conversionNeedsTextReview(null), false);
  assert.equal(conversionNeedsTextReview(undefined), false);
  assert.equal(
    conversionNeedsTextReview({ ...reviewReport, complete: true }),
    false,
  );
  assert.equal(
    conversionNeedsTextReview({
      ...reviewReport,
      warnings: [
        'remaining scopes: additional diagnostics exceed the report limit | worker: code=conversion_timeout;exit_code=0',
      ],
    }),
    false,
  );
  assert.match(conversionMessage('partial', reviewReport), /OCR 문자 확인/);
  assert.match(conversionMessage('partial'), /일부 구간만 변환/);
  assert.match(
    conversionMessage('failed', reviewReport),
    /완료하지 못했습니다/,
  );
  assert.equal(JSON.stringify(reviewReport), unchangedReview);
  console.log(
    'PASS confidence-only reports need text review while interruption, unknown unread and completion remain distinct',
  );

  let runtime = services();
  const requests = await Promise.all([
    runtime.tasks.create({ ...session(), item, targetDocument: 'first.md' }),
    runtime.tasks.create({ ...session(), item, targetDocument: 'first.md' }),
  ]);
  assert.ok(requests[0].ok && requests[1].ok);
  const first = requests[0].data;
  assert.equal(first.taskId, requests[1].data.taskId);
  assert.equal(postCount, 0);
  console.log(
    'PASS concurrent creation keeps one stable task and registration ID before side effects',
  );

  // 분석을 시작하지 않은 단독 변환도 접수부터 정리까지 한 건으로 셉니다.
  assert.equal(runtime.conversions.activeCount, 0);
  const starting = runtime.conversions.start({
    ...session(),
    ...first.source,
    taskId: first.taskId,
    ocr: 'auto',
    ocrLanguage: 'kor+eng',
  });
  assert.equal(runtime.conversions.activeCount, 1);
  const started = await starting;
  assert.ok(started.ok && started.data);
  assert.equal(runtime.conversions.activeCount, 1);
  const failure = await finished(runtime.conversions, first);
  assert.equal(failure.state, 'failed');
  assert.deepEqual(failure.diagnosticCodes, ['worker_failed']);
  assert.equal(failure.progress?.completed, 4);
  await runtime.conversions.stop();
  assert.equal(runtime.conversions.activeCount, 0);
  context.active.connectionId = 'connection-after-restart';
  runtime = services();
  const restored = await runtime.tasks.read({
    ...session(),
    taskId: first.taskId,
  });
  assert.ok(restored.ok);
  assert.equal(restored.data.task.taskId, first.taskId);
  assert.equal(restored.data.conversion?.state, 'failed');
  assert.equal(restored.data.conversion?.progress?.total, 170);
  assert.deepEqual(restored.data.conversion?.diagnosticCodes, [
    'worker_failed',
  ]);
  assert.equal(
    (await readFile(join(project, 'executions.txt'), 'utf8')).trim().split('\n')
      .length,
    1,
  );
  assert.equal(conversionGets, 0);
  console.log(
    'PASS failed converter progress and diagnostic survive new main/connection without GET or auto execution',
  );

  assert.ok(
    (
      await runtime.conversions.start({
        ...session(),
        ...first.source,
        taskId: first.taskId,
        ocr: 'auto',
        ocrLanguage: 'kor+eng',
      })
    ).ok,
  );
  await finished(runtime.conversions, first);
  await runtime.conversions.stop();
  const attempts = await runtime.tasks.list(session());
  assert.ok(attempts.ok);
  assert.equal(attempts.data.items[0]?.conversions.length, 2);
  assert.equal(
    attempts.data.items[0]?.conversions[0]?.requestId,
    started.data.requestId,
  );
  const other = await runtime.tasks.create({
    ...session(),
    item,
    targetDocument: 'other.md',
  });
  assert.ok(other.ok);
  const isolated = await runtime.conversions.read({
    ...session(),
    ...other.data.source,
    taskId: other.data.taskId,
  });
  assert.ok(isolated.ok);
  assert.equal(isolated.data, null);
  console.log(
    'PASS explicit retry keeps both attempts; same source in another task never adopts the latest conversion',
  );

  const unknown = {
    ...failure,
    requestId: 'f'.repeat(32),
    state: 'running' as const,
    receiptState: 'pending' as const,
  };
  await runtime.tasks.observeConversion(context, other.data.taskId, unknown);
  runtime = services();
  const uncertain = await runtime.tasks.read({
    ...session(),
    taskId: other.data.taskId,
  });
  assert.ok(uncertain.ok);
  assert.equal(uncertain.data.conversion?.state, 'report_unconfirmed');
  const prevented = await runtime.conversions.start({
    ...session(),
    ...other.data.source,
    taskId: other.data.taskId,
    ocr: 'auto',
    ocrLanguage: 'kor+eng',
  });
  assert.equal(prevented.ok, false);
  assert.ok(!prevented.ok && prevented.error.code === 'report_unconfirmed');
  assert.equal(
    (await readFile(join(project, 'executions.txt'), 'utf8')).trim().split('\n')
      .length,
    2,
  );
  console.log(
    'PASS interrupted unknown submission stays unconfirmed and blocks another converter process',
  );

  const registered = await runtime.tasks.create({
    ...session(),
    item,
    targetDocument: 'saved.md',
  });
  assert.ok(registered.ok);
  const registration: AnalysisStartRequest = {
    connectionId: context.active.connectionId,
    ...registered.data.source,
    taskId: registered.data.taskId,
    targetDocument: 'saved.md',
    registration: {
      requestId: registered.data.registration.requestId,
      title: item.title,
    },
    outputs: ['wiki', 'ontology'],
  };
  assert.equal((await runtime.analysis.start(registration)).ok, false);
  assert.equal(postCount, 1);
  runtime = services();
  const reconciled = await runtime.tasks.read({
    ...session(),
    taskId: registered.data.taskId,
  });
  assert.ok(reconciled.ok);
  assert.equal(reconciled.data.task.registration.jobId, three);
  assert.equal(reconciled.data.analysis?.job.result_summary.status, 'partial');
  assert.equal(reconciled.data.analysis?.receipts[0]?.saved, true);
  assert.equal(postCount, 1);
  assert.ok(receiptGets > 0);
  const reread = await runtime.tasks.read({
    ...session(),
    taskId: registered.data.taskId,
  });
  assert.ok(reread.ok);
  assert.equal(postCount, 1);
  assert.equal(reconciled.data.task.analysisSummary?.reportedStatus, 'failed');
  console.log(
    'PASS lost analysis POST response recovers by request GET only; saved Wiki and extraction failure remain distinct',
  );

  const mismatched = await runtime.conversions.start({
    ...session(),
    ...first.source,
    sourceSha256: 'b'.repeat(64),
    taskId: first.taskId,
    ocr: 'auto',
    ocrLanguage: 'kor+eng',
  });
  assert.equal(mismatched.ok, false);
  const oldScope = session();
  context.active.userId = 'another-user';
  assert.equal((await runtime.tasks.list(oldScope)).ok, false);
  const another = await runtime.tasks.list(session());
  assert.ok(another.ok);
  assert.equal(another.data.items.length, 0);
  context.active.userId = 'tester';
  context.active.accessRevision = 'changed-access';
  const inaccessible = await runtime.tasks.list(session());
  assert.ok(inaccessible.ok);
  assert.equal(inaccessible.data.items.length, 0);
  context.active.accessRevision = 'access-one';
  context.selection.profile = 'another-profile';
  context.active.workspaces[0]!.profiles.push({
    id: 'another-profile',
    domain: null,
    viewpoint: null,
  });
  const differentProfile = await runtime.tasks.list(session());
  assert.ok(differentProfile.ok);
  assert.equal(differentProfile.data.items.length, 0);
  context.selection.profile = 'default';
  console.log(
    'PASS exact source hash, user, access revision, and profile isolation',
  );

  const small = services('capacity', 1);
  const kept = await small.tasks.create({
    ...session(),
    item,
    targetDocument: 'capacity-one.md',
  });
  assert.ok(kept.ok);
  const directory = join(
    root,
    'capacity',
    (await readdir(join(root, 'capacity')))[0]!,
  );
  const file = join(
    directory,
    (await readdir(directory)).find((name) => name.endsWith('.bin'))!,
  );
  const before = await readFile(file);
  const denied = await small.tasks.create({
    ...session(),
    item,
    targetDocument: 'capacity-two.md',
  });
  assert.ok(!denied.ok && denied.error.code === 'task_storage_full');
  assert.deepEqual(await readFile(file), before);
  const plain = await cipher.decrypt(before);
  assert.ok(!plain.includes(context.token));
  assert.ok(!plain.includes('content'));
  console.log(
    'PASS capacity failure preserves prior ciphertext and blocks acceptance; task index contains no credentials or source body',
  );

  const bad = {
    ...session(),
    expectedScope: { ...session().expectedScope, tenant: 'wrong' },
  };
  assert.equal(
    (await runtime.tasks.read({ ...bad, taskId: first.taskId })).ok,
    false,
  );
  current = false;
  assert.equal((await runtime.tasks.list(session())).ok, false);
  current = true;
  console.log('PASS stale scope and late response suppression');

  const legacy = new RecoveryService(
    connection,
    new ProtectedRecoveryStore(join(root, 'legacy'), cipher),
  );
  await writeProcessJournal(
    legacy,
    context,
    'pending-source-conversion',
    `source:${one}:${two}`,
    { requestId: 'e'.repeat(32), source: first.source },
  );
  const upgraded = await runtime.tasks.create({
    ...session(),
    item,
    targetDocument: 'upgraded.md',
  });
  assert.ok(upgraded.ok);
  const legacyBlocked = await runtime.conversions.start({
    ...session(),
    ...upgraded.data.source,
    taskId: upgraded.data.taskId,
    ocr: 'auto',
    ocrLanguage: 'kor+eng',
  });
  assert.ok(
    !legacyBlocked.ok && legacyBlocked.error.code === 'report_unconfirmed',
  );
  assert.equal(
    (await readFile(join(project, 'executions.txt'), 'utf8')).trim().split('\n')
      .length,
    2,
  );
  console.log(
    'PASS new task address cannot bypass a pre-upgrade unconfirmed source conversion guard',
  );

  const beforeLegacy = await legacy.readContext(
    context,
    'pending-source-conversion',
  );
  assert.ok(beforeLegacy.ok);
  const notYet = await runtime.tasks.read({
    ...session(),
    taskId: upgraded.data.taskId,
  });
  assert.ok(notYet.ok);
  assert.equal(notYet.data.task.conversions.length, 1);
  assert.equal(notYet.data.conversion?.requestId, 'e'.repeat(32));
  assert.equal(notYet.data.conversion?.state, 'report_unconfirmed');
  const postsBeforeRead = postCount;
  legacyReportVisible = true;
  const nowKnown = await runtime.tasks.read({
    ...session(),
    taskId: upgraded.data.taskId,
  });
  assert.ok(nowKnown.ok);
  assert.equal(nowKnown.data.conversion?.state, 'complete');
  assert.equal(nowKnown.data.conversion?.receiptState, 'saved');
  assert.equal(nowKnown.data.task.conversions.length, 1);
  assert.equal(nowKnown.data.task.conversions[0]?.requestId, 'e'.repeat(32));
  assert.equal(postCount, postsBeforeRead);
  const afterLegacy = await legacy.readContext(
    context,
    'pending-source-conversion',
  );
  assert.deepEqual(afterLegacy, beforeLegacy);
  assert.equal(
    (await readFile(join(project, 'executions.txt'), 'utf8')).trim().split('\n')
      .length,
    2,
  );
  legacyReportVisible = false;
  console.log(
    'PASS task read adopts only the exact legacy request and resolves its report by GET without modifying the old guard or executing',
  );

  const reviewTask = await runtime.tasks.create({
    ...session(),
    item,
    targetDocument: 'ocr-review.md',
  });
  assert.ok(reviewTask.ok);
  await runtime.tasks.observeConversion(context, reviewTask.data.taskId, {
    ...failure,
    requestId: reviewRequestId,
    state: 'partial',
    report: reviewReport,
    receiptState: 'saved',
    reference: {
      ...first.source,
      conversionId: conversionId('fixture', 'tester', reviewRequestId),
      conversionRevision: revision,
      requestId: reviewRequestId,
    },
    message: '일부 구간만 변환했습니다.',
    diagnosticCodes: [],
  });
  const reviewRuntime = services();
  const reviewRestored = await reviewRuntime.tasks.read({
    ...session(),
    taskId: reviewTask.data.taskId,
  });
  assert.ok(reviewRestored.ok && reviewRestored.data.conversion?.report);
  const reviewed = reviewRestored.data.conversion;
  assert.ok(reviewed.report);
  assert.equal(reviewed.state, 'partial');
  assert.equal(reviewed.receiptState, 'saved');
  assert.equal(reviewed.report.complete, false);
  assert.deepEqual(reviewed.report.units, reviewReport.units);
  assert.deepEqual(reviewed.report.unread_ranges, reviewReport.unread_ranges);
  assert.deepEqual(reviewed.report.warnings, reviewReport.warnings);
  assert.equal(reviewed.reference?.requestId, reviewRequestId);
  assert.match(reviewed.message, /OCR 문자 확인/);
  assert.equal(postCount, postsBeforeRead);
  assert.equal(
    (await readFile(join(project, 'executions.txt'), 'utf8')).trim().split('\n')
      .length,
    2,
  );
  console.log(
    'PASS restart restores confidence-only OCR guidance without conversion, writes or completeness promotion',
  );

  // 구 guard는 격리 검사에서만 성공한 정리로 제거하고 진행 저장 실패를 주입합니다.
  const legacyEntries = await legacy.readContext(
    context,
    'pending-source-conversion',
  );
  assert.ok(legacyEntries.ok);
  const legacyEntry = legacyEntries.data.entries[0]!;
  assert.ok(
    (
      await legacy.removeContext(
        context,
        legacyEntry.kind,
        legacyEntry.key,
        legacyEntry.revision,
      )
    ).ok,
  );
  const volatile = services('progress-failure');
  const pending = await volatile.tasks.create({
    ...session(),
    item,
    targetDocument: 'progress-failure.md',
  });
  assert.ok(pending.ok);
  const capture = volatile.recovery.capture.bind(volatile.recovery);
  let failProgress = false;
  volatile.recovery.capture = async (
    ...args: Parameters<RecoveryService['capture']>
  ): Promise<RecoveryResult> =>
    failProgress
      ? {
          ok: false,
          error: { code: 'recovery_too_large', message: 'simulated full' },
        }
      : capture(...args);
  assert.ok(
    (
      await volatile.conversions.start({
        ...session(),
        ...pending.data.source,
        taskId: pending.data.taskId,
        ocr: 'auto',
        ocrLanguage: 'kor+eng',
      })
    ).ok,
  );
  failProgress = true;
  const warned = await finished(volatile.conversions, pending.data);
  await volatile.conversions.stop();
  const warnedAgain = await volatile.conversions.read({
    ...session(),
    ...pending.data.source,
    taskId: pending.data.taskId,
  });
  assert.ok(
    warnedAgain.ok && warnedAgain.data?.historyWarning?.includes('저장 공간'),
  );
  assert.equal(warned.state, 'failed');
  const unconfirmedRestart =
    await services('progress-failure').tasks.list(session());
  assert.ok(unconfirmedRestart.ok);
  assert.equal(
    unconfirmedRestart.data.items[0]?.conversions[0]?.state,
    'report_unconfirmed',
  );
  console.log(
    'PASS late history capacity error is visible and restart does not display a dead process as running',
  );
  assert.ok(reconciled.data.analysis);
  await verifyConversionReceipts(failure);
  await verifyInterruptedConversion();
  await verifyConversionRoundTrip(failure);
  await verifyEmptyConversion(failure);
  await verifyLateCancel();
  await verifyImportProcessing(first, failure, reconciled.data.analysis, {
    connectionId: context.active.connectionId,
    ...session().expectedScope,
  });
  await verifyUpdateReview(first, reconciled.data.analysis, {
    connectionId: context.active.connectionId,
    ...session().expectedScope,
  });
  await verifyNotificationDelivery();
  await verifyPageCorrections(
    context,
    services('page-corrections').recovery,
    root,
  );
  await verifyPageOcr(context, root, python);
  await verifyImageRecovery(context, root, python);
  await verifyImageRecoveryNotifications(
    context,
    services('image-recovery-notifications').recovery,
    root,
  );
  console.log(
    'PASS image recovery fixed refs/IDs/UTF8 limits, private auth cleanup, cancellation and late scope/permission/revision guards; original report remains unchanged',
  );
  await verifyNotifications(
    context,
    connection,
    services('notification-tests').recovery,
    reconciled.data.analysis,
    first,
    failure,
    root,
  );
  await verifyMissingRegistration(
    context,
    connection,
    services('missing-notification-registration').recovery,
    reconciled.data.analysis,
    first,
  );
  await verifyRegistrationIsolation();
  await verifyRegistrationContent(root, python, cipher, fetchOriginal);
  console.log('Backend and processing workflow checks passed');
} finally {
  globalThis.fetch = fetchOriginal;
}
