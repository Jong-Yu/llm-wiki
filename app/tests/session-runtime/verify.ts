import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { ConnectionService } from '@main/backend/ConnectionService';
import type { AnalysisContext } from '@main/backend/ConnectionService';
import { QuestionRunService } from '@main/backend/QuestionRunService';
import { AnalysisService } from '@main/backend/AnalysisService';
import { AnalysisProposalsApi } from '@main/backend/AnalysisProposalsApi';
import { ProposalExecutionService } from '@main/backend/ProposalExecutionService';
import {
  AccountUsageService,
  projectAccountUsage,
  readAccountProtocol,
} from '@main/backend/AccountUsageService';
import { AiSessionsService } from '@main/backend/AiSessionsService';
import type {
  AnalysisProposalRequest,
  AnalysisProposalResult,
} from '@contracts/analysisProposals.contract';
import type { RecoveryResult } from '@contracts/recovery.contract';
import { RecoveryService } from '@main/backend/RecoveryService';
import { ProtectedRecoveryStore } from '@main/backend/ProtectedRecoveryStore';
import { readProcessJournal } from '@main/backend/processRecovery';
import { aiArguments } from '@main/backend/personalAi';
import type { PersonalAi } from '@main/backend/personalAi';

// 제공자·모델 조합마다 인자 순서를 유지하며 호출별 실행 옵션은 추가하지 않습니다.
for (const provider of ['codex', 'claude'] as const) {
  for (const model of ['default', 'explicit-model']) {
    const ai: PersonalAi = {
      provider,
      cli: '/fixture/path with spaces/ai',
      model,
    };
    assert.deepEqual(aiArguments(ai), [
      '--ai-provider',
      provider,
      '--ai-cli',
      ai.cli,
      ...(model === 'default' ? [] : ['--ai-model', model]),
    ]);
  }
}

const temp = process.env.WIKI_RUNTIME_TEST_ROOT!;
const python = process.env.WIKI_RUNTIME_PYTHON!;
const revision = 'a'.repeat(64),
  one = '1'.repeat(32),
  two = '2'.repeat(32),
  three = '3'.repeat(32),
  conversation = 'c'.repeat(32);
const scope = {
  userId: 'tester',
  tenant: 'fixture',
  profileId: 'default',
  policyRevision: revision,
};
const session = { connectionId: 'fixture', expectedScope: scope };

/** 후보가 확인된 요청만 원래 판본으로 정리하고 재시작 뒤에도 다른 실행을 보존합니다. */
async function verifyProposalRecovery(): Promise<void> {
  const request = {
    ...session,
    proposalId: one,
    requestId: two,
    expectedStateRevision: revision,
    candidateRevision: null,
    semanticCheck: false,
  };
  const context: AnalysisContext = {
    active: {
      status: 'connected',
      connectionId: 'fixture',
      userId: scope.userId,
      serverUrl: 'https://fixture.invalid/api/v1/',
      policyRevision: revision,
      workspaces: [
        {
          id: 'fixture',
          defaultProfile: 'default',
          permissions: ['read'],
          profiles: [{ id: 'default', domain: null, viewpoint: null }],
        },
      ],
      selection: { tenant: 'fixture', profile: 'default' },
      checkedAt: new Date().toISOString(),
    },
    token: 'fixture',
    generation: 1,
    selection: { tenant: 'fixture', profile: 'default' },
  };
  const connection = {
    analysisContext: async () => context,
    isAnalysisCurrent: () => true,
    onScopeChanged: (): void => {},
  };
  // 1건만 허용해 완료된 제안이 무관한 알림까지 막는 상황을 재현합니다.
  const journal = new RecoveryService(
    { ...connection, getState: () => ({ ok: true, data: context.active }) },
    new ProtectedRecoveryStore(
      join(temp, 'proposal-recovery'),
      {
        availability: async () => ({
          availability: 'protected',
          backend: 'macos_keychain',
        }),
        encrypt: async (plain: string) => Buffer.from(plain),
        decrypt: async (bytes: Buffer) => bytes.toString(),
      },
      1,
    ),
  );
  const pending = () =>
    readProcessJournal(journal, context, 'pending-analysis');
  let state = 'ready';
  const api = {
    execute: async (
      value: AnalysisProposalRequest,
    ): Promise<AnalysisProposalResult> => ({
      ok: true,
      traceId: one,
      data: {
        proposal_id:
          'proposal_id' in value.input ? value.input.proposal_id : one,
        execution_id:
          value.operation === 'execution-read'
            ? value.input.execution_id
            : value.operation === 'execution-create'
              ? value.input.request_id
              : two,
        canonical_changed: false,
        state: value.operation === 'execution-create' ? 'ready' : state,
      },
    }),
  };
  await mkdir(join(temp, 'tools'));
  await writeFile(join(temp, 'tools', 'proposal_cli.py'), 'pass\n');
  const runtime = async () => ({
    projectRoot: temp,
    privateRoot: temp,
    python,
    ai: { provider: 'codex' as const, cli: 'fixture', model: 'default' },
  });
  // 접수 전 판본 거절만 요청을 해제하고, 다른 충돌은 같은 ID로 조회할 수 있어야 합니다.
  const client = Object.assign(new ConnectionService(), connection);
  context.active.workspaces[0].permissions.push(
    'ontology_write',
    'source_write',
  );
  const rejected = new ProposalExecutionService(
    client,
    new AnalysisProposalsApi(client),
    runtime,
    journal,
  );
  const originalFetch = globalThis.fetch;
  try {
    for (const code of [
      'proposal_state_changed',
      'proposal_request_conflict',
    ]) {
      globalThis.fetch = async (): Promise<Response> =>
        Response.json(
          { error: { code }, meta: { trace_id: one } },
          { status: 409 },
        );
      const result = await rejected.start(request);
      assert.ok(!result.ok && result.error.status === 409);
      const definitive = code === 'proposal_state_changed';
      assert.equal(result.error.executionId, definitive ? undefined : two);
      const entries = await pending();
      assert.equal(entries.length, definitive ? 0 : 1);
      for (const entry of entries)
        assert.ok(
          (
            await journal.removeContext(
              context,
              entry.kind,
              entry.key,
              entry.revision,
            )
          ).ok,
        );
    }
  } finally {
    globalThis.fetch = originalFetch;
    context.active.workspaces[0].permissions = ['read'];
  }
  const service = new ProposalExecutionService(
    connection,
    api,
    runtime,
    journal,
  );
  const read = { ...session, proposalId: one, executionId: two };
  assert.ok((await service.start(request)).ok);
  await service.shutdown();
  state = 'pending_reconcile';
  await service.read(read);
  const [entry] = await pending();
  assert.ok(entry);
  state = 'candidate_ready';
  const restarted = new ProposalExecutionService(
    connection,
    api,
    runtime,
    journal,
  );
  await restarted.read({ ...read, proposalId: three });
  assert.deepEqual(await pending(), [entry]);
  const replaced = await journal.capture(
    context,
    entry.kind,
    entry.key,
    entry.payload,
    entry.revision,
  );
  assert.ok(replaced.ok);
  const conflict = await service.read(read);
  assert.ok(conflict.ok && conflict.data.local.cleanupWarning);
  assert.deepEqual(await pending(), replaced.data.entries);
  await restarted.read(read);
  assert.deepEqual(await pending(), []);
  assert.ok(
    (await journal.capture(context, entry.kind, entry.key, entry.payload, null))
      .ok,
  );
  // 이미 가득 찬 저장소도 과거 후보를 대조한 후 새 요청을 보호할 수 있습니다.
  await writeFile(
    join(temp, 'tools', 'proposal_cli.py'),
    'import sys\nsys.stdin.readline()\n',
  );
  const next = await restarted.start({ ...request, requestId: three });
  assert.ok(next.ok && next.data.server?.state === 'candidate_ready');
  // 서버 결과가 먼저 확정되더라도 실행기가 종료될 때까지 현재 요청은 보존합니다.
  assert.deepEqual(
    (await pending()).map((item): string => item.key),
    [`proposal-${three}`],
  );
  await restarted.shutdown();
  assert.deepEqual(await pending(), []);
  assert.ok(
    (
      await journal.capture(
        context,
        'notification-executions',
        'other',
        '{}',
        null,
      )
    ).ok,
  );
}
await verifyProposalRecovery();

let current = true;
const listeners: Array<() => void> = [];
const access = {
  user_id: 'tester',
  tenant: 'fixture',
  profile_id: 'default',
  policy_revision: revision,
};
const actor = { ...access, domain: null, viewpoint: null };
let serverRequests = 0;
let questionStatus = 'queued';
let questionLease = 'none';
const server = createServer((req, res) => {
  serverRequests += 1;
  if (req.url?.includes('/answers/')) {
    res.statusCode = 404;
    res.end(JSON.stringify({ error: { code: 'not_found' } }));
    return;
  }
  const id =
    req.url?.match(/(?:question-runs|analysis-jobs)\/([a-f0-9]{32})/)?.[1] ||
    one;
  const question = {
    record: {
      id,
      kind: 'question-runs',
      tenant: 'fixture',
      user_id: 'tester',
      actor,
      data: {
        conversation_id: conversation,
        question_turn_id: id,
        question: 'fixture',
        basis: { snapshot_revision: revision, documents: [] },
      },
    },
    state_revision: revision,
    runtime: { status: questionStatus, progress: '' },
    lease_status: questionLease,
    answer_requests: [],
    human_approval: false,
    server_ai_executed: false,
  };
  const job = {
    actor,
    job_id: id,
    tenant: 'fixture',
    user_id: 'tester',
    request_id: id,
    created_at: new Date().toISOString(),
    source_ref: {
      source_id: one,
      source_version: one,
      source_sha256: revision,
      size_bytes: 10,
      registration_revision: revision,
    },
    targets: [
      {
        document: `${id}.md`,
        source_revision: revision,
        state_revision: revision,
      },
    ],
    outputs: ['ontology'],
    state: 'awaiting_cli',
    run_id: null,
    reported_status: null,
    job_revision: revision,
    lease_status: 'none',
    lease_expires_at: null,
    basis_status: 'current',
    blockers: [],
    input_readiness: 'ready',
    result_summary: {
      status: 'not_started',
      saved_count: 0,
      required_count: 1,
      results: [],
    },
  };
  res.setHeader('Content-Type', 'application/json');
  res.end(
    JSON.stringify({
      data: {
        access,
        ...(req.url?.includes('analysis-jobs') ? job : question),
      },
      meta: { trace_id: one },
    }),
  );
});
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
const address = server.address();
if (!address || typeof address === 'string') throw Error('server address');
const context: AnalysisContext = {
  active: {
    status: 'connected',
    connectionId: 'fixture',
    serverUrl: `http://127.0.0.1:${address.port}/api/v1/`,
    userId: 'tester',
    policyRevision: revision,
    workspaces: [],
    selection: { tenant: 'fixture', profile: 'default' },
    checkedAt: new Date().toISOString(),
  },
  token: 'isolated-token',
  generation: 1,
  selection: { tenant: 'fixture', profile: 'default' },
};
const connection = new ConnectionService();
let contextReads = 0;
connection.analysisContext = async () => {
  contextReads += 1;
  return context;
};
connection.isAnalysisCurrent = () => current;
connection.onScopeChanged = (listener: () => void): void => {
  listeners.push(listener);
};
connection.analysisAccessFailure = (): void => {};
// 추출 실행 중단은 작업 취소 본문만 보내고 실행 재조회에는 관점을 유지합니다.
const savedFetch = globalThis.fetch;
const api = new AnalysisProposalsApi(connection);
const reason = '재추출 중단';
let jobState = 'claimed';
globalThis.fetch = async (
  input: string | URL | Request,
  options?: RequestInit,
): Promise<Response> => {
  const url = new URL(String(input));
  if (options?.method === 'POST') {
    assert.equal(
      url.pathname,
      `/api/v1/tenants/fixture/analysis-jobs/${two}/cancel`,
    );
    assert.equal(url.search, '');
    assert.deepEqual(JSON.parse(String(options.body)), {
      expected_job_revision: revision,
      reason,
    });
    jobState = 'cancelled';
  } else {
    assert.equal(
      url.pathname,
      `/api/v1/tenants/fixture/analysis-proposals/${one}/executions/${three}`,
    );
    assert.equal(url.searchParams.get('profile'), scope.profileId);
  }
  return Response.json({
    data: { access: actor, job_id: two, state: jobState },
    meta: { trace_id: one },
  });
};
try {
  context.active.workspaces.push({
    id: scope.tenant,
    permissions: ['read', 'source_write'],
    defaultProfile: scope.profileId,
    profiles: [{ id: scope.profileId, domain: null, viewpoint: null }],
  });
  const cancelled = await api.execute({
    ...session,
    operation: 'execution-cancel',
    input: {
      proposal_id: one,
      job_id: two,
      expected_job_revision: revision,
      reason,
    },
  });
  assert.ok(cancelled.ok && cancelled.data.state === 'cancelled');
  const observed = await api.execute({
    ...session,
    operation: 'execution-read',
    input: { proposal_id: one, execution_id: three },
  });
  assert.ok(observed.ok && observed.data.state === 'cancelled');
} finally {
  context.active.workspaces.pop();
  globalThis.fetch = savedFetch;
}
const project = join(temp, 'runtime');
await mkdir(join(project, 'tools'), { recursive: true, mode: 0o700 });
const script =
  'import sys\nfor line in sys.stdin:\n if "cancel" in line: break\n';
for (const name of ['question_cli', 'analysis_cli', 'proposal_cli'])
  await writeFile(join(project, 'tools', `${name}.py`), script);
// 문장 실행에는 지문만 전달한다. 다른 모듈의 인자와 인증 파일 내용은 보지 않는다.
const scopeProof = join(project, 'sentence-scope.json');
await writeFile(
  join(project, 'tools', 'proposal_cli.py'),
  `import sys, json
from pathlib import Path
if '--sentence-sha256' in sys.argv:
    proof = [sys.argv[sys.argv.index('--sentence-sha256')+1], '--semantic-check' in sys.argv,
             '한 문장 시험' in sys.argv]
    Path(__file__).parent.parent.joinpath('sentence-scope.json').write_text(json.dumps(proof))
${script}`,
);
process.env.WIKI_CLIENT_ROOT = project;
process.env.WIKI_CLIENT_PYTHON = python;
process.env.WIKI_AI_PROVIDER = 'codex';
const runtime = {
  projectRoot: project,
  python,
  ai: { provider: 'codex' as const, cli: 'fixture-cli', model: 'default' },
  privateRoot: join(temp, 'questions'),
  sessionRoot: join(temp, 'question-sessions'),
};
const questions = new QuestionRunService(connection, async () => runtime);

/** 답변 요청 전 취소·재시작과 개별 기록 실패를 실제 보호 저장소에서 확인합니다. */
async function verifyQuestionRecovery(): Promise<void> {
  context.active.workspaces.push({
    id: scope.tenant,
    permissions: ['read'],
    defaultProfile: scope.profileId,
    profiles: [{ id: scope.profileId, domain: null, viewpoint: null }],
  });
  const recovery = new RecoveryService(
    connection,
    new ProtectedRecoveryStore(join(temp, 'question-recovery'), {
      availability: async () => ({
        availability: 'protected',
        backend: 'macos_keychain',
      }),
      encrypt: async (plain: string): Promise<Buffer> => Buffer.from(plain),
      decrypt: async (bytes: Buffer): Promise<string> => bytes.toString(),
    }),
  );
  const pending = () =>
    readProcessJournal(recovery, context, 'pending-question-run');
  const start = {
    ...session,
    questionRunId: one,
    expectedStateRevision: revision,
    reclaim: false,
  };
  const first = new QuestionRunService(
    connection,
    async () => runtime,
    recovery,
  );
  const reopened = new QuestionRunService(
    connection,
    async () => runtime,
    recovery,
  );
  const worker = join(project, 'tools', 'question_cli.py');
  try {
    assert.ok((await first.start(start)).ok);
    assert.equal((await pending()).length, 1);
    questionStatus = 'cancelled';
    assert.ok((await first.cancel({ ...start, requestId: three })).ok);
    assert.deepEqual(await pending(), []);

    // 사용권이 살아 있거나 회수를 선택하지 않았다면 기존 기록을 교체하지 않습니다.
    questionStatus = 'queued';
    const interrupted = { ...start, questionRunId: two };
    assert.ok((await first.start(interrupted)).ok);
    await first.stop();
    const [before] = await pending();
    questionStatus = 'running';
    questionLease = 'active';
    const reclaim = { ...interrupted, reclaim: true };
    assert.equal((await reopened.start(reclaim)).ok, false);
    questionLease = 'expired';
    assert.equal((await reopened.start(interrupted)).ok, false);
    assert.deepEqual(await pending(), [before]);
    await writeFile(
      worker,
      `import sys
if '${one}' in sys.argv:
    print('{"protocol":"question-cli-v1","type":"answer_request","request_id":"${three}"}',flush=True)
${script}`,
    );
    const retried = await reopened.start(reclaim);
    assert.ok(retried.ok && retried.data.local.status === 'running');
    assert.notEqual((await pending())[0]?.revision, before.revision);

    // 다른 질문이 실행 중일 때 이번 답변 ID의 쓰기만 실패시킵니다.
    questionStatus = 'queued';
    questionLease = 'none';
    const capture = recovery.capture.bind(recovery);
    recovery.capture = async (
      ...args: Parameters<RecoveryService['capture']>
    ): Promise<RecoveryResult> =>
      JSON.parse(args[3]).requestId === three
        ? { ok: false, error: { code: 'recovery_busy', message: '저장 중' } }
        : capture(...args);
    assert.ok((await reopened.start(start)).ok);
    const deadline = Date.now() + 5000;
    while (reopened.activeCount === 2 && Date.now() < deadline)
      await new Promise<void>((resolve) => setTimeout(resolve, 10));
    const failed = await reopened.read(start);
    assert.ok(failed.ok && failed.data.local.cleanupWarning);
    assert.deepEqual(
      reopened.activities().map((item) => [item.id, item.status]),
      [[two, 'running']],
    );
    questionStatus = 'cancelled';
    await reopened.read(start);
    assert.equal((await pending()).length, 2);
  } finally {
    await Promise.all([first.stop(), reopened.stop()]);
    await writeFile(worker, script);
    questionStatus = 'queued';
    questionLease = 'none';
    context.active.workspaces.pop();
  }
}
const analysis = new AnalysisService(
  connection,
  undefined,
  join(temp, 'analysis'),
);
const sentence = {
  target: { old_claim_id: revision, start: 4, end: 23 },
  reason: '한 문장 시험',
};
const sentenceRequests: AnalysisProposalRequest[] = [];
const proposalApi = {
  execute: async (
    request: AnalysisProposalRequest,
  ): Promise<AnalysisProposalResult> => {
    const input = request.input;
    if (
      request.operation === 'execution-create' &&
      request.input.sentence_target
    )
      sentenceRequests.push(request);
    return {
      ok: true,
      data: {
        proposal_id: 'proposal_id' in input ? input.proposal_id : one,
        execution_id:
          'execution_id' in input
            ? input.execution_id
            : 'request_id' in input
              ? input.request_id
              : one,
        canonical_changed: false,
        state: 'ready',
        job_id: one,
        job_revision: revision,
        ...('proposal_id' in input && input.proposal_id === three
          ? { sentence_target: sentence.target, sentence_sha256: revision }
          : {}),
      },
      traceId: one,
    };
  },
};
const recovery = {
  capture: async (): Promise<RecoveryResult> => ({
    ok: true,
    data: { entries: [], cleanupWarningCount: 0 },
  }),
};
const proposals = new ProposalExecutionService(
  connection,
  proposalApi,
  async () => ({ ...runtime, privateRoot: join(temp, 'proposals') }),
  recovery,
);
try {
  await verifyQuestionRecovery();
  const [q1, q2] = await Promise.all(
    [one, two].map((questionRunId) =>
      questions.start({
        ...session,
        questionRunId,
        expectedStateRevision: revision,
        reclaim: false,
      }),
    ),
  );
  assert.equal(q1.ok, true, JSON.stringify(q1));
  assert.equal(q2.ok, true, JSON.stringify(q2));
  assert.equal(questions.activities().length, 2);
  assert.equal(questions.activities()[0].conversationId, conversation);
  const beforeLocalRequests = serverRequests;
  const beforeLocalContexts = contextReads;
  for (let index = 0; index < 10; index += 1) {
    const local = questions.readLocal({ ...session, questionRunId: one });
    assert.equal(local.ok, true);
    assert.ok(local.ok && local.data);
    if (local.ok && local.data) {
      assert.equal(local.data.runId, one);
      assert.equal(local.data.local.status, 'running');
      assert.ok((local.data.local.sequence ?? 0) > 0);
    }
  }
  assert.equal(serverRequests, beforeLocalRequests);
  assert.equal(contextReads, beforeLocalContexts);
  assert.deepEqual(questions.readLocal({ ...session, questionRunId: three }), {
    ok: true,
    data: null,
  });
  assert.deepEqual(
    questions.readLocal({
      ...session,
      connectionId: 'another-connection',
      questionRunId: one,
    }),
    { ok: true, data: null },
  );
  assert.deepEqual(
    questions.readLocal({
      ...session,
      expectedScope: { ...scope, userId: 'another-user' },
      questionRunId: one,
    }),
    { ok: true, data: null },
  );
  current = false;
  assert.equal(
    questions.readLocal({ ...session, questionRunId: one }).ok,
    false,
  );
  current = true;
  const duplicate = await questions.start({
    ...session,
    questionRunId: one,
    expectedStateRevision: revision,
    reclaim: false,
  });
  assert.equal(duplicate.ok, false);
  await questions.cancel({
    ...session,
    questionRunId: one,
    expectedStateRevision: revision,
    requestId: three,
  });
  assert.deepEqual(
    questions.activities().map((item) => item.id),
    [two],
  );
  assert.deepEqual(questions.readLocal({ ...session, questionRunId: one }), {
    ok: true,
    data: null,
  });
  console.log(
    'PASS question local stream scope/run isolation, closed run, zero server/context requests',
  );
  const [a1, a2] = await Promise.all(
    [one, two].map((jobId) =>
      analysis.execute({
        connectionId: 'fixture',
        jobId,
        expectedJobRevision: revision,
        mode: 'start',
      }),
    ),
  );
  assert.equal(a1.ok, true, JSON.stringify(a1));
  assert.equal(a2.ok, true, JSON.stringify(a2));
  assert.equal(analysis.activities().length, 2);
  const aduplicate = await analysis.execute({
    connectionId: 'fixture',
    jobId: one,
    expectedJobRevision: revision,
    mode: 'start',
  });
  assert.equal(aduplicate.ok, false);
  await analysis.stopLocal({ connectionId: 'fixture', jobId: one });
  assert.deepEqual(
    analysis.activities().map((item) => item.id),
    [two],
  );
  const [p1, p2] = await Promise.all(
    [one, two].map((requestId) =>
      proposals.start({
        ...session,
        proposalId: requestId,
        requestId,
        expectedStateRevision: revision,
        candidateRevision: null,
        semanticCheck: false,
      }),
    ),
  );
  assert.equal(p1.ok, true, JSON.stringify(p1));
  assert.equal(p2.ok, true, JSON.stringify(p2));
  assert.equal(proposals.activities().length, 2);
  await proposals.cancel({ ...session, proposalId: one, executionId: one });
  assert.deepEqual(
    proposals.activities().map((item) => item.id),
    [two],
  );
  const focused = {
    ...session,
    proposalId: three,
    requestId: three,
    expectedStateRevision: revision,
    candidateRevision: revision,
    semanticCheck: false,
    sentence,
  };
  assert.equal(
    (await proposals.start({ ...focused, semanticCheck: true })).ok,
    false,
  );
  assert.equal(
    (await proposals.start({ ...focused, candidateRevision: null })).ok,
    false,
  );
  assert.equal(sentenceRequests.length, 0);
  // 구버전 서버가 문장 범위를 돌려주지 않으면 전체 실행으로 바뀌지 않는다.
  assert.equal(
    (await proposals.start({ ...focused, proposalId: one })).ok,
    false,
  );
  assert.equal(proposals.activities().length, 1);
  const scoped = await proposals.start(focused);
  assert.equal(scoped.ok, true, JSON.stringify(scoped));
  assert.deepEqual(sentenceRequests.at(-1)?.input, {
    proposal_id: three,
    request_id: three,
    expected_state_revision: revision,
    candidate_revision: revision,
    reason: sentence.reason,
    sentence_target: sentence.target,
  });
  for (
    let index = 0;
    index < 120 && !(await stat(scopeProof).catch((): null => null));
    index++
  )
    await new Promise<void>(
      (resolve: () => void): ReturnType<typeof setTimeout> =>
        setTimeout(resolve, 25),
    );
  assert.deepEqual(JSON.parse(await readFile(scopeProof, 'utf8')), [
    revision,
    false,
    false,
  ]);
  await proposals.cancel({ ...session, proposalId: three, executionId: three });
  console.log(
    'PASS sentence scope survives IPC and CLI without the reason, full check, or a fallback on mismatched receipts',
  );
  current = false;
  listeners.forEach((listener) => listener());
  assert.equal(questions.activities().length, 0);
  assert.equal(analysis.activities().length, 0);
  assert.equal(proposals.activities().length, 0);
  await Promise.all([questions.stop(), analysis.stop(), proposals.shutdown()]);
  assert.equal(
    questions.activeCount + analysis.activeCount + proposals.activeCount,
    0,
  );
  for (const folder of ['questions', 'analysis', 'proposals'])
    for (const execution of await readdir(join(temp, folder))) {
      await assert.rejects(stat(join(temp, folder, execution, 'auth')));
      await stat(join(temp, folder, execution, 'work'));
    }
  current = true;
  // 시작 중 종료 요청이 들어오면 늦은 인증 확인 뒤에도 프로세스를 시작하지 않습니다.
  for (const [start, stop, count] of [
    [
      (): Promise<unknown> =>
        questions.start({
          ...session,
          questionRunId: three,
          expectedStateRevision: revision,
          reclaim: false,
        }),
      (): Promise<void> => questions.stop(),
      (): number => questions.activeCount,
    ],
    [
      (): Promise<unknown> =>
        analysis.execute({
          connectionId: 'fixture',
          jobId: three,
          expectedJobRevision: revision,
          mode: 'start',
        }),
      (): Promise<void> => analysis.stop(),
      (): number => analysis.activeCount,
    ],
    [
      (): Promise<unknown> =>
        proposals.start({
          ...session,
          proposalId: three,
          requestId: three,
          expectedStateRevision: revision,
          candidateRevision: null,
          semanticCheck: false,
        }),
      (): Promise<void> => proposals.shutdown(),
      (): number => proposals.activeCount,
    ],
  ] as const) {
    let release: (() => void) | undefined;
    let entered: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const ready = new Promise<void>((resolve) => {
      entered = resolve;
    });
    let first = true;
    connection.analysisContext = async () => {
      if (first) {
        first = false;
        entered?.();
        await gate;
      }
      return context;
    };
    const pending = start();
    await ready;
    const stopping = stop();
    release?.();
    await pending;
    await stopping;
    assert.equal(count(), 0);
  }
  connection.analysisContext = async () => context;
  const projected = projectAccountUsage(
    { account: { type: 'chatgpt', email: 'fixture@example.invalid' } },
    {
      rateLimits: { primary: { usedPercent: 0 } },
      rateLimitsByLimitId: {
        codex: {
          primary: {
            usedPercent: 25,
            windowDurationMins: 300,
            resetsAt: 1800000000,
          },
          secondary: null,
        },
      },
    },
    '2026-10-29T00:00:00Z',
  );
  assert.equal(projected.windows.length, 1);
  assert.equal(projected.windows[0].remainingPercent, 75);
  assert.equal(
    projectAccountUsage({ account: null }, { rateLimits: null }, 'now').status,
    'unavailable',
  );
  assert.throws(() =>
    projectAccountUsage(
      { account: null },
      { rateLimits: { primary: { usedPercent: null } } },
      'now',
    ),
  );
  let calls = 0;
  let provider: 'codex' | 'claude' = 'codex';
  const usage = new AccountUsageService(
    async () => ({ provider, cli: python, model: 'default' }),
    async () => {
      calls++;
      return projected;
    },
  );
  await Promise.all([usage.read(), usage.read()]);
  await usage.read();
  assert.equal(calls, 1);
  usage.clear();
  await usage.read();
  assert.equal(calls, 2);
  let releaseUsage: (() => void) | undefined;
  let enteredUsage: (() => void) | undefined;
  const gateUsage = new Promise<void>((resolve) => {
    releaseUsage = resolve;
  });
  const readyUsage = new Promise<void>((resolve) => {
    enteredUsage = resolve;
  });
  const switching = new AccountUsageService(
    async () => ({ provider, cli: python, model: 'default' }),
    async () => {
      enteredUsage?.();
      await gateUsage;
      return projected;
    },
  );
  const oldUsage = switching.read();
  await readyUsage;
  provider = 'claude';
  releaseUsage?.();
  const switched = await oldUsage;
  assert.equal(switched.windows.length, 0);
  assert.equal(switched.accountLabel, null);
  provider = 'claude';
  const missing = await usage.read();
  assert.equal(missing.status, 'unavailable');
  assert.equal(missing.windows.length, 0);
  const aggregate = new AiSessionsService(
    connection,
    [questions, analysis, proposals],
    usage,
  );
  assert.equal((await aggregate.read({ connectionId: 'fixture' })).ok, true);
  current = false;
  assert.equal((await aggregate.read({ connectionId: 'fixture' })).ok, false);
  current = true;
  const rpcScript = join(temp, 'rpc.mjs');
  await writeFile(
    rpcScript,
    `import readline from 'node:readline';const r=readline.createInterface({input:process.stdin});r.on('line',line=>{const m=JSON.parse(line);if(m.id===1)console.log(JSON.stringify({id:1,result:{}}));if(m.id===2)console.log(JSON.stringify({id:2,result:{account:{type:'chatgpt',email:'fixture@example.invalid'}}}));if(m.id===3)console.log(JSON.stringify({id:3,result:{rateLimits:{primary:{usedPercent:40}}}}));});`,
  );
  const rpc = await readAccountProtocol(
    spawn(process.execPath, [rpcScript], { stdio: ['pipe', 'pipe', 'pipe'] }),
  );
  assert.equal(rpc.windows[0].remainingPercent, 60);
  console.log(
    'session-runtime: concurrent question/analysis/proposal, duplicate, isolated cancel, scope stop/privacy, token cleanup, account projection/cache/provider/RPC passed',
  );
} finally {
  await Promise.all([questions.stop(), analysis.stop(), proposals.shutdown()]);
  server.close();
}
