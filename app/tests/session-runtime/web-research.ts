import assert from 'node:assert/strict';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { join } from 'node:path';
import { researchPublicWeb } from '@main/backend/webResearch';
import { runPersonalCommand } from '@main/backend/personalProcess';
import { QuestionRunService } from '@main/backend/QuestionRunService';
import type { QuestionRuntime } from '@main/backend/QuestionRunService';
import type { AnalysisContext } from '@main/backend/ConnectionService';
import { isPublicWebUrl } from '@contracts/webEvidence.contract';
import { questionWebSearchSchema } from '@contracts/questionRuns.contract';

const root = process.env.WIKI_RUNTIME_TEST_ROOT!;
const project = join(root, 'web-client');
await mkdir(join(project, 'tools'), { recursive: true });
await writeFile(join(project, 'tools/__init__.py'), '');
// 실제 개인 하위 프로세스 경계를 통과시키되 네트워크·모델 호출 없이 결과/손상/중단을 재현합니다.
await writeFile(
  join(project, 'tools/web_search_cli.py'),
  `
import argparse, hashlib, json, os, sys, time
from pathlib import Path
p=argparse.ArgumentParser()
p.add_argument('--query-file'); p.add_argument('--question-file'); args, _=p.parse_known_args()
if bool(args.query_file)==bool(args.question_file): raise ValueError('one input required')
if (Path(args.question_file or args.query_file).parent.parent / 'auth').exists():
 raise ValueError('로컬 검색에 인증 폴더가 생성되었습니다')
text=Path(args.question_file or args.query_file).read_text(encoding='utf-8')
if args.question_file and text=='question-fail': sys.exit(1)
if args.question_file and text.startswith('long-question:') and not text.endswith(':last-condition'):
 raise ValueError('question truncated')
query='질문에서 뽑은 검색어' if args.question_file else text
if query=='waiting': time.sleep(30)
content='공개 문서에서 실제 읽은 한글과 이모지 😀입니다.'
if query=='unicode-limit': content='😀'*12000
source={'url':'https://docs.python.org/3/library/asyncio-task.html','title':'Python 공개 문서','content':content,'content_sha256':hashlib.sha256(content.encode()).hexdigest(),'retrieved_at':'2026-11-05T00:00:00Z'}
if query=='unicode-limit': source['title']='😀'*300
if query=='corrupt': source['content_sha256']='0'*64
if query=='private': source['url']='http://127.0.0.1/private'
web={'query':'different' if query=='mismatch' else query,'status':'complete','sources':[source,source] if query=='duplicate' else [source],'warnings':[]}
raw=json.dumps({'protocol':'web-search-cli-v1','ok':True,'web':web},ensure_ascii=False).encode()
os.write(1, raw[:73]); os.write(1,raw[73:]); os.write(1,b'\\n')
`,
);
const runtime: QuestionRuntime = {
  projectRoot: project,
  python: process.env.WIKI_RUNTIME_PYTHON!,
  privateRoot: join(root, 'web-private'),
  sessionRoot: join(root, 'web-sessions'),
  ai: { provider: 'codex', cli: 'unused', model: 'default' },
};
// 모형 질문 작업자가 실제로 받은 생각 깊이만 출력합니다.
await writeFile(
  join(project, 'tools/question_cli.py'),
  "import os, sys\nsys.stdout.write(os.environ.get('WIKI_AI_EFFORT', 'default'))\n",
);
const previousEffort = process.env.WIKI_AI_EFFORT;
try {
  for (const effort of ['high', 'medium', 'low', 'invalid', undefined]) {
    if (effort) process.env.WIKI_AI_EFFORT = effort;
    else delete process.env.WIKI_AI_EFFORT;
    const worker = await runPersonalCommand(
      runtime,
      ['-B', '-m', 'tools.question_cli'],
      { maxBytes: 100, timeoutMs: 2000 },
    );
    assert.equal(worker.exitCode, 0);
    assert.equal(
      worker.output,
      !effort || effort === 'invalid' ? 'default' : effort,
    );
  }
} finally {
  if (previousEffort === undefined) delete process.env.WIKI_AI_EFFORT;
  else process.env.WIKI_AI_EFFORT = previousEffort;
}
const result = await researchPublicWeb(
  runtime,
  { query: 'public topic' },
  new AbortController().signal,
);
assert.equal(result.web.status, 'complete');
assert.match(result.web.sources[0]?.content ?? '', /한글과 이모지 😀/u);
const unicode = await researchPublicWeb(
  runtime,
  { query: 'unicode-limit' },
  new AbortController().signal,
);
assert.equal(unicode.web.status, 'complete');
assert.equal(Array.from(unicode.web.sources[0]?.content ?? '').length, 12000);
const questionResult = await researchPublicWeb(
  runtime,
  { question: `long-question:${'조건'.repeat(3000)}:last-condition` },
  new AbortController().signal,
);
assert.equal(questionResult.web.status, 'complete');
assert.equal(questionResult.web.query, '질문에서 뽑은 검색어');
const failedQuestion = await researchPublicWeb(
  runtime,
  { question: 'question-fail' },
  new AbortController().signal,
);
assert.equal(failedQuestion.web.status, 'unavailable');
assert.equal(failedQuestion.web.query, '질문 기반 웹 검색 (검색어 미확인)');
assert.deepEqual(failedQuestion.web.warnings, [
  'web_search_failed',
  'search_query_unavailable',
]);
for (const query of ['corrupt', 'private', 'mismatch', 'duplicate']) {
  const rejected = await researchPublicWeb(
    runtime,
    { query },
    new AbortController().signal,
  );
  assert.equal(rejected.web.status, 'unavailable', query);
  assert.deepEqual(rejected.web.sources, []);
}
const abort = new AbortController();
const interrupted = researchPublicWeb(runtime, { query: 'waiting' }, abort.signal);
const timer = setTimeout((): void => abort.abort(), 200);
try {
  await assert.rejects(interrupted, /scope_changed/u);
} finally {
  clearTimeout(timer);
}
assert.deepEqual(await readdir(runtime.privateRoot), []);
await writeFile(
  join(project, 'tools/once.py'),
  `
import os, sys, time
mode=sys.argv[1]
if mode=='unicode':
 raw='한글 😀'.encode(); os.write(1,raw[:2]); os.write(1,raw[2:])
elif mode=='large': os.write(1,b'x'*1024); time.sleep(30)
elif mode=='slow': time.sleep(30)
elif mode=='exit': sys.exit(3)
`,
);
const unicodeOutput = await runPersonalCommand(
  runtime,
  ['-B', '-m', 'tools.once', 'unicode'],
  { maxBytes: 100, timeoutMs: 2000 },
);
assert.equal(unicodeOutput.output, '한글 😀');
assert.equal(unicodeOutput.exitCode, 0);
const largeOutput = await runPersonalCommand(
  runtime,
  ['-B', '-m', 'tools.once', 'large'],
  { maxBytes: 32, timeoutMs: 5000 },
);
assert.equal(largeOutput.tooLarge, true);
assert.equal(largeOutput.output, '');
const expiredOutput = await runPersonalCommand(
  runtime,
  ['-B', '-m', 'tools.once', 'slow'],
  { maxBytes: 100, timeoutMs: 50 },
);
assert.equal(expiredOutput.timedOut, true);
const failedOutput = await runPersonalCommand(
  runtime,
  ['-B', '-m', 'tools.once', 'exit'],
  { maxBytes: 100, timeoutMs: 2000 },
);
assert.equal(failedOutput.exitCode, 3);
const cancelled = new AbortController();
cancelled.abort();
await assert.rejects(
  runPersonalCommand(runtime, ['-B', '-m', 'tools.once', 'slow'], {
    maxBytes: 100,
    timeoutMs: 2000,
    signal: cancelled.signal,
  }),
  /aborted/u,
);
for (const url of [
  'file:///etc/passwd',
  'https://user:password@python.org/',
  'http://127.1/',
  'https://2130706433/',
  'https://[::1]/',
  'https://a.local/',
  'https://a.lan/',
  'https://python.org:444/',
  'javascript:alert(1)',
])
  assert.equal(isPublicWebUrl(url), false, url);
assert.equal(isPublicWebUrl('https://docs.python.org/3/'), true);
const searchRequest = {
  connectionId: 'fixture',
  expectedScope: {
    userId: 'tester',
    tenant: 'fixture',
    profileId: 'default',
    policyRevision: 'a'.repeat(64),
  },
  query: 'public',
};
assert.equal(questionWebSearchSchema.safeParse(searchRequest).success, true);
assert.equal(
  questionWebSearchSchema.safeParse({ ...searchRequest, question: 'private' })
    .success,
  false,
);
const { query: _query, ...session } = searchRequest;
assert.equal(
  questionWebSearchSchema.safeParse({
    ...session,
    question: '질문'.repeat(8000),
  }).success,
  true,
);
for (const extra of [
  {},
  { question: '' },
  { question: 'x'.repeat(16001) },
  { question: 'question', documents: ['private.md'] },
  { question: 'question', attachments: [] },
])
  assert.equal(
    questionWebSearchSchema.safeParse({ ...session, ...extra }).success,
    false,
  );
console.log(
  'PASS web research: real child boundary, Unicode, tampering, public URLs, cancellation and private cleanup',
);

// 두 검색 모두 질문 파일을 열고 대기하는 동안 종료하면 임시 폴더까지 정리해야 합니다.
const selection = { tenant: 'fixture', profile: 'default' };
const context: AnalysisContext = {
  active: {
    status: 'connected',
    connectionId: session.connectionId,
    serverUrl: 'https://fixture.invalid/',
    userId: session.expectedScope.userId,
    policyRevision: session.expectedScope.policyRevision,
    selection,
    workspaces: [],
    checkedAt: new Date().toISOString(),
  },
  selection,
  generation: 1,
  token: 'fixture',
};
const questions = new QuestionRunService(
  {
    analysisContext: async (): Promise<AnalysisContext> => context,
    isAnalysisCurrent: (): boolean => true,
    onScopeChanged: (): void => {},
    analysisAccessFailure: (): void => {},
  },
  async (): Promise<QuestionRuntime> => runtime,
);
for (const name of ['search_terms_cli', 'web_search_cli'])
  await writeFile(
    join(project, 'tools', name + '.py'),
    `import json, sys, time
from pathlib import Path
question = Path(sys.argv[sys.argv.index('--question-file') + 1])
assert question.read_text() == 'waiting'
Path('${name}.ready').touch()
assert json.loads(sys.stdin.readline()) == {'type': 'cancel'}
# 별도 그룹을 회수하는 동안 작업 폴더가 유지돼야 한다.
time.sleep(1.3)
assert question.read_text() == 'waiting'
Path('${name}.stopped').touch()
# 협력 취소 뒤에도 종료하지 않는 작업자에 대한 강제 종료 검사를 유지한다.
time.sleep(30)
`,
  );
const terms = questions.searchTerms({ ...session, question: 'waiting' });
const web = assert.rejects(
  questions.webSearch({ ...session, question: 'waiting' }),
  /scope_changed/u,
);
try {
  assert.equal(questions.activeCount, 2);
  for (let attempt = 0; attempt < 200; attempt++) {
    const files = await readdir(project);
    if (
      files.includes('search_terms_cli.ready') &&
      files.includes('web_search_cli.ready')
    )
      break;
    await delay(10);
  }
  assert.ok((await readdir(project)).includes('search_terms_cli.ready'));
  assert.ok((await readdir(project)).includes('web_search_cli.ready'));
} finally {
  await questions.stop();
}
assert.equal(questions.activeCount, 0);
assert.ok((await readdir(project)).includes('search_terms_cli.stopped'));
assert.ok((await readdir(project)).includes('web_search_cli.stopped'));
assert.deepEqual(await readdir(runtime.privateRoot), []);
assert.deepEqual(await terms, { terms: [] });
await web;
