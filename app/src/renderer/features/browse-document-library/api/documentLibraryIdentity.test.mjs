import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../../..', import.meta.url));
/** 문서 목록과 휴지통의 실제 조회 모듈을 같은 조건에서 검사한다. */
async function loadReader(file) {
  const result = await build({
    configFile: false,
    logLevel: 'silent',
    root,
    plugins: [react()],
    resolve: {
      alias: {
        '@contracts': resolve(root, 'src/shared/contracts'),
        '@renderer': resolve(root, 'src/renderer'),
      },
    },
    ssr: { noExternal: true },
    build: {
      write: false,
      ssr: fileURLToPath(new URL(file, import.meta.url)),
      rolldownOptions: { output: { format: 'es' } },
    },
  });
  const output = Array.isArray(result) ? result[0].output : result.output;
  const chunk = output.find((entry) => entry.type === 'chunk' && entry.isEntry);
  assert.ok(chunk);
  return import(
    `data:text/javascript;base64,${Buffer.from(chunk.code).toString('base64')}`
  );
}
const { queryDocumentLibrary } = await loadReader(
  './documentLibrary.queries.ts',
);
const { readDocumentTrash } = await loadReader('./documentTrash.api.ts');
const access = {
  userId: 'reader',
  tenant: 'workspace',
  profileId: 'default',
  policyRevision: 'p1',
  accessRevision: 'a1',
  domain: null,
  viewpoint: null,
};
const scope = { connectionId: 'connection', ...access };
const item = {
  kind: 'wiki',
  document: 'B07S03-p001.md',
  revision: 'b'.repeat(64),
  sourceStatus: 'unknown',
};
const metadata = {
  title: '배출량 측정 관계',
  source: { id: 'c'.repeat(32), version: 'd'.repeat(32) },
};
const connected = {
  ok: true,
  data: {
    status: 'connected',
    connectionId: scope.connectionId,
    userId: access.userId,
    policyRevision: access.policyRevision,
    accessRevision: access.accessRevision,
    selection: { tenant: access.tenant, profile: access.profileId },
    workspaces: [
      {
        id: access.tenant,
        permissions: ['read'],
        profiles: [{ id: access.profileId, domain: null, viewpoint: null }],
      },
    ],
  },
};

await test('묶인 목록과 검색은 서버 계보를 유지하고 현재 Wiki의 지식 상태를 읽는다', async () => {
  const linked = { ...item, metadata };
  const source = {
    kind: 'source',
    sourceId: 'c'.repeat(32),
    sourceVersion: 'd'.repeat(32),
    sourceSha256: 'a'.repeat(64),
    title: '원본 문서',
    sizeBytes: 120,
    format: 'pdf',
    registrationRevision: 'b'.repeat(64),
    linkedDocumentCount: 1,
    linkedDocuments: [linked],
    analysisStatus: 'not_started',
  };
  const calls = [];
  globalThis.window = {
    wiki: {
      connection: { getState: async () => connected },
      documents: {
        list: async (request) => {
          calls.push(request);
          return {
            ok: true,
            data: {
              connectionId: scope.connectionId,
              access,
              scope: { tenant: access.tenant, kind: 'wiki_documents' },
              items: [source],
              nextCursor: 'next',
              truncated: false,
              skipped: [],
              requiresRefresh: false,
            },
          };
        },
      },
      knowledge: {
        read: async (request) => ({
          ok: true,
          data: {
            connectionId: scope.connectionId,
            access,
            document: request.document,
            sourceRevision: item.revision,
            machineGraph: { status: 'ready' },
            effectiveGraph: { relations: [] },
          },
        }),
      },
      workspace: {
        execute: async (request) => {
          calls.push(request);
          return {
            ok: true,
            data: {
              operation: 'search',
              connectionId: scope.connectionId,
              access,
              data: {
                matches: [],
                truncated: false,
                skipped: [],
                scanned: 1,
                sources: {
                  matches: [
                    {
                      source_id: source.sourceId,
                      source_version: source.sourceVersion,
                      source_sha256: source.sourceSha256,
                      title: source.title,
                      size_bytes: 120,
                      format: 'pdf',
                      registration_revision: source.registrationRevision,
                      documents: [
                        {
                          document: item.document,
                          revision: item.revision,
                          metadata,
                          source_status: 'linked',
                          snippet: '찾은 내용',
                        },
                      ],
                    },
                  ],
                  truncated: false,
                },
              },
            },
          };
        },
      },
    },
  };
  const listed = await queryDocumentLibrary({
    query: '',
    cursor: null,
    previousCursors: [],
  });
  assert.equal(listed.status, 'ready');
  assert.equal(calls[0].groupSources, true);
  assert.equal(listed.result.rows.length, 1);
  assert.equal(listed.result.rows[0].extraction, 'ready');
  assert.equal(
    listed.result.rows[0].item.linkedDocuments[0].document,
    item.document,
  );
  assert.equal(listed.result.nextCursor, 'next');
  const searched = await queryDocumentLibrary({
    query: '찾은 내용',
    cursor: null,
    previousCursors: [],
  });
  assert.equal(calls[1].input.group_sources, true);
  assert.equal(searched.status, 'ready');
  assert.equal(searched.result.rows.length, 1);
  assert.deepEqual(
    searched.result.rows[0].item.linkedDocuments[0].metadata.source,
    metadata.source,
  );
  assert.equal(searched.result.rows[0].extraction, 'ready');
  delete globalThis.window;
});

await test('목록은 Wiki 판본이 바뀌면 지식 상태를 미확인으로 표시하고 접근 범위가 바뀌면 결과를 숨긴다', async (t) => {
  const knowledge = {
    connectionId: scope.connectionId,
    access,
    document: item.document,
    sourceRevision: item.revision,
    machineGraph: { status: 'ready' },
    effectiveGraph: { relations: [] },
  };
  t.after(() => {
    delete globalThis.window;
  });
  globalThis.window = {
    wiki: {
      connection: { getState: async () => connected },
      documents: {
        list: async () => ({
          ok: true,
          data: {
            connectionId: scope.connectionId,
            access,
            scope: { tenant: access.tenant, kind: 'wiki_documents' },
            items: [item],
            nextCursor: null,
            truncated: false,
            skipped: [],
            requiresRefresh: false,
          },
        }),
      },
      knowledge: { read: async () => ({ ok: true, data: knowledge }) },
    },
  };
  const request = { query: '', cursor: null, previousCursors: [] };
  const current = await queryDocumentLibrary(request);
  assert.equal(current.status, 'ready');
  assert.equal(current.result.rows[0].extraction, 'ready');
  assert.equal(current.result.rows[0].relationCount, 0);

  knowledge.sourceRevision = 'f'.repeat(64);
  const stale = await queryDocumentLibrary(request);
  assert.equal(stale.status, 'ready');
  assert.equal(stale.result.rows[0].extraction, 'unknown');
  assert.match(stale.result.rows[0].extractionMessage, /버전이 바뀌었습니다/);
  assert.equal(stale.result.rows[0].relationCount, null);

  knowledge.sourceRevision = item.revision;
  knowledge.access = { ...access, accessRevision: 'a2' };
  const denied = await queryDocumentLibrary(request);
  assert.equal(denied.status, 'error');
  assert.equal(denied.failure.code, 'scope_changed');
  assert.equal(denied.result, undefined);
});

await test('다른 사용자의 정책 변경은 휴지통을 보존하고 본인 권한이나 범위 변경은 차단한다', async (t) => {
  const original = globalThis.window;
  t.after(() => {
    if (original === undefined) delete globalThis.window;
    else globalThis.window = original;
  });
  let actual = { ...access, policyRevision: 'p2' };
  const calls = [];
  globalThis.window = {
    wiki: {
      workspace: {
        execute: async ({ operation, connectionId, expectedScope }) => {
          calls.push({ operation, expectedScope });
          return {
            ok: true,
            data: {
              operation,
              connectionId,
              access: actual,
              data: {
                items: [],
                complete: true,
                truncated: false,
                skipped: [],
              },
            },
          };
        },
      },
    },
  };
  assert.deepEqual(await readDocumentTrash(scope), {
    items: [],
    incomplete: false,
  });
  assert.deepEqual(
    calls
      .map((item) => item.operation)
      .sort((left, right) => left.localeCompare(right)),
    ['documentTrash', 'sourceTrash'],
  );
  for (const call of calls) {
    assert.equal(call.expectedScope.accessRevision, scope.accessRevision);
    assert.equal(call.expectedScope.policyRevision, scope.policyRevision);
  }
  for (const changed of [
    { accessRevision: 'a2' },
    { userId: 'other' },
    { tenant: 'other' },
    { profileId: 'other' },
    { accessRevision: undefined, policyRevision: 'p2' },
  ]) {
    actual = { ...access, ...changed };
    await assert.rejects(
      readDocumentTrash(scope),
      (error) => error.failure.code === 'scope_changed',
    );
  }
  actual = { ...access, accessRevision: undefined };
  assert.deepEqual(await readDocumentTrash(scope), {
    items: [],
    incomplete: false,
  });
});
