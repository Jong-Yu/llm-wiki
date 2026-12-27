import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { AnalysisContext } from '@main/backend/ConnectionService';
import { TopicWikiService } from '@main/backend/TopicWikiService';

// 실제 서버와 AI 대신 받은 인자를 적고 기다리는 실행기로 시작·겹침·중단·정리를 확인합니다.
const root = join(process.env.WIKI_RUNTIME_TEST_ROOT!, 'topic-wiki');
const calls = join(root, 'calls');
const hold = join(root, 'hold');
await mkdir(join(root, 'tools'), { recursive: true });
await mkdir(calls);
await writeFile(join(root, 'tools/__init__.py'), '');
await writeFile(
  join(root, 'tools/topic_wiki_sync_cli.py'),
  `import json,os,sys,time
open(os.path.join(${JSON.stringify(calls)},str(time.time_ns())),'w').write(json.dumps(sys.argv[1:]))
while os.path.exists(${JSON.stringify(hold)}): time.sleep(0.02)
`,
);
const context: AnalysisContext = {
  active: {
    connectionId: 'fixture',
    serverUrl: 'http://127.0.0.1:1/api/v1/',
    userId: 'tester',
    policyRevision: 'a'.repeat(64),
  },
  token: 'secret-token-that-must-not-reach-arguments',
  generation: 1,
  selection: { tenant: 'fixture', profile: 'default' },
} as AnalysisContext;
let registering = false;
let changed: (() => void) | undefined;
const service = new TopicWikiService(
  {
    isAnalysisCurrent: (): boolean => true,
    onScopeChanged: (listener: () => void): (() => void) => {
      changed = listener;
      return (): void => {};
    },
  },
  (): boolean => registering,
  async () => ({
    projectRoot: root,
    python: process.env.WIKI_RUNTIME_PYTHON!,
    ai: { provider: 'codex', cli: 'codex', model: 'default' },
    privateRoot: join(root, 'private'),
  }),
);
const count = async (): Promise<number> => (await readdir(calls)).length;
const until = async (ready: () => Promise<boolean>): Promise<void> => {
  for (let step = 0; step < 500; step += 1) {
    if (await ready()) return;
    await new Promise<void>((done: () => void): void => {
      setTimeout(done, 20);
    });
  }
  throw new Error('timeout');
};
const idle = async (): Promise<boolean> => service.activeCount === 0;

registering = true;
service.refresh(context);
assert.equal(service.activeCount, 0, '다른 등록이 남아 있으면 기다립니다');
registering = false;

// 도는 중에 여러 번 끝나도 뒤이어 한 번만 더 돕니다.
await writeFile(hold, '');
service.refresh(context);
service.refresh(context);
await until(async (): Promise<boolean> => (await count()) === 1);
service.refresh(context);
const [activity] = service.activities();
assert.equal(activity.kind, 'topic_wiki');
assert.ok(!JSON.stringify(activity).includes(context.token));
await import('node:fs/promises').then(({ rm }) => rm(hold));
await until(
  async (): Promise<boolean> => (await count()) === 2 && (await idle()),
);
for (const name of await readdir(calls)) {
  const args = await readFile(join(calls, name), 'utf8');
  assert.ok(!args.includes(context.token));
  assert.ok(args.includes('topic-wiki-cache'));
}

// 사용자가 멈추면 다시 시작하지 않고, 연결이 바뀌면 함께 멈춥니다.
await writeFile(hold, '');
service.refresh(context);
await until(async (): Promise<boolean> => (await count()) === 3);
service.refresh(context);
const id = service.activities()[0].id;
assert.equal(await service.stop('other', id), false);
assert.equal(await service.stop('fixture', id), true);
assert.equal(service.activeCount, 0);
service.refresh(context);
await until(async (): Promise<boolean> => (await count()) === 4);
changed?.();
await until(idle);
assert.equal(await count(), 4);
for (const name of await readdir(join(root, 'private')))
  assert.ok(
    !(await readdir(join(root, 'private', name))).includes('auth'),
    '임시 인증 파일이 남았습니다',
  );
console.log(
  'topic-wiki: wait for registrations, single follow-up, stop, scope change, token cleanup passed',
);
