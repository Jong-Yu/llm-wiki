import assert from 'node:assert/strict';
import { ImportProcessingSession } from '@renderer/features/import-document-content/model/ImportProcessingSession';
import type { ImportProcessingApi } from '@renderer/features/import-document-content/model/importProcessing.types';
import type { DocumentTask } from '@contracts/documentTasks.contract';
import type { SourceConversionScope } from '@contracts/sourceConversion.contract';
import {
  analysisDetailSchema,
  registrationPreviewSchema,
} from '@contracts/analysis.contract';
import type {
  AnalysisDetail,
  RegistrationPreview,
} from '@contracts/analysis.contract';

type Failure = { code: string; message: string; status?: number };

/** 같은 문서를 이어 쓰는 등록은 화면에 보인 비교의 판본을 확인했을 때만 접수되는지 검사합니다. */
export async function verifyUpdateReview(
  template: DocumentTask,
  detail: AnalysisDetail,
  scope: SourceConversionScope,
): Promise<void> {
  const task: DocumentTask = {
    ...template,
    item: { ...template.item, format: 'md' },
  };
  const first = 'a'.repeat(64);
  const second = 'c'.repeat(64);
  const update = (base: string): RegistrationPreview =>
    registrationPreviewSchema.parse({
      status: 'update',
      document: task.targetDocument,
      base_revision: base,
      changed: 1,
    });
  const fixture = (
    previews: Array<RegistrationPreview | Failure>,
    failures: Failure[] = [],
  ) => {
    const calls = {
      preview: 0,
      execute: 0,
      bases: [] as Array<string | undefined>,
      requests: [] as string[],
    };
    let registered = detail;
    const api: ImportProcessingApi = {
      conversionRead: async () => ({ ok: true, data: null }),
      conversionStart: async () => {
        throw new Error('MD must not convert');
      },
      conversionCancel: async () => {
        throw new Error('MD must not convert');
      },
      createTask: async () => ({ ok: true, data: task }),
      readTask: async () => ({
        ok: true,
        data: { task, conversion: null, analysis: null, errors: [] },
      }),
      previewRegistration: async () => {
        const value = previews[Math.min(calls.preview++, previews.length - 1)];
        assert.ok(value);
        return 'code' in value
          ? { ok: false, error: value }
          : { ok: true, data: value };
      },
      register: async (_scope, request) => {
        assert.ok(request.registration);
        calls.bases.push(request.registration.baseRevision);
        calls.requests.push(request.registration.requestId);
        const failure = failures.shift();
        if (failure) return { ok: false, error: failure };
        const base = request.registration.baseRevision;
        const { source } = task;
        // 정본 스키마를 다시 통과시켜 이어 쓰는 판본이 응답 검사에서 사라지지 않는지도 확인합니다.
        registered = analysisDetailSchema.parse({
          ...detail,
          receipts: [],
          job: {
            ...detail.job,
            request_id: request.registration.requestId,
            source_ref: {
              ...detail.job.source_ref,
              source_id: source.sourceId,
              source_version: source.sourceVersion,
              source_sha256: source.sourceSha256,
              registration_revision: source.registrationRevision,
            },
            registration: {
              mode: 'preserve',
              title: request.registration.title,
              conversion_ref: null,
              ...(base ? { base: { revision: base } } : {}),
            },
            targets: [
              {
                ...detail.job.targets[0],
                document: task.targetDocument,
                source_revision: base ?? null,
                state_revision: null,
              },
            ],
          },
        });
        return { ok: true, data: registered };
      },
      inspectJob: async () => ({
        ok: true,
        data: {
          detail: registered,
          mode: 'start',
          blockers: [],
          checkedAt: new Date().toISOString(),
        },
      }),
      executeJob: async () => {
        calls.execute += 1;
        return { ok: true, data: registered };
      },
    };
    const session = new ImportProcessingSession(
      scope,
      { item: task.item, cleanupWarningCount: 0 },
      task.targetDocument,
      true,
      api,
    );
    return { session, calls };
  };

  // 비교를 보이는 동안에는 접수도 실행도 하지 않고, 확인한 판본으로 한 번만 접수합니다.
  const shown = fixture([update(first)]);
  await shown.session.begin();
  assert.equal(shown.session.getSnapshot().phase, 'update_review');
  assert.equal(shown.session.getSnapshot().update?.changed, 1);
  assert.equal(shown.session.getSnapshot().canPrepare, false);
  await shown.session.execute();
  assert.deepEqual(shown.calls.bases, []);
  assert.equal(shown.calls.execute, 0);
  await shown.session.confirmUpdate();
  assert.deepEqual(shown.calls.bases, [first]);
  assert.equal(shown.calls.execute, 1);
  assert.equal(shown.session.getSnapshot().update, null);
  assert.notEqual(shown.session.getSnapshot().phase, 'error');
  await shown.session.confirmUpdate();
  assert.deepEqual(shown.calls.bases, [first]);

  // 새 문서는 확인 단계 없이 지금까지처럼 등록합니다.
  const fresh = fixture([
    registrationPreviewSchema.parse({
      status: 'new',
      document: task.targetDocument,
    }),
  ]);
  await fresh.session.begin();
  assert.deepEqual(fresh.calls.bases, [undefined]);
  assert.equal(fresh.calls.execute, 1);

  // 확인하는 사이에 문서가 바뀌면 저장하지 않고 지금 문서와 다시 비교합니다.
  const stale = fixture(
    [update(first), update(first), update(second)],
    [{ code: 'document_changed', message: '바뀜', status: 409 }],
  );
  await stale.session.begin();
  await stale.session.confirmUpdate();
  assert.equal(stale.session.getSnapshot().phase, 'update_review');
  assert.equal(stale.session.getSnapshot().update?.base_revision, second);
  assert.match(stale.session.getSnapshot().message, /다시 비교했습니다/);
  assert.equal(stale.calls.execute, 0);
  await stale.session.confirmUpdate();
  assert.deepEqual(stale.calls.bases, [first, second]);

  // 비교를 열어 둔 사이에 관계를 판단했으면 접수하지 않고 새 개수를 다시 보입니다.
  const judged = fixture([
    update(first),
    { ...update(first), reviewed_count: 2 },
  ]);
  await judged.session.begin();
  await judged.session.confirmUpdate();
  assert.deepEqual(judged.calls.bases, []);
  assert.equal(judged.session.getSnapshot().update?.reviewed_count, 2);
  await judged.session.confirmUpdate();
  assert.deepEqual(judged.calls.bases, [first]);

  // 확인하는 사이에 이어 쓸 문서가 없어졌으면 확인 화면에 갇히지 않고 다시 시작할 수 있습니다.
  const gone = fixture([
    update(first),
    registrationPreviewSchema.parse({
      status: 'new',
      document: task.targetDocument,
    }),
  ]);
  await gone.session.begin();
  await gone.session.confirmUpdate();
  assert.deepEqual(gone.calls.bases, []);
  assert.equal(gone.session.getSnapshot().phase, 'error');
  assert.equal(gone.session.getSnapshot().canPrepare, true);
  assert.match(gone.session.getSnapshot().error ?? '', /지워졌거나/);

  // 접수 응답을 잃으면 다시 비교하지 않고 같은 요청과 같은 판본으로만 확인합니다.
  const lost = fixture(
    [update(first)],
    [{ code: 'network_error', message: '끊김' }],
  );
  await lost.session.begin();
  await lost.session.confirmUpdate();
  assert.equal(lost.calls.execute, 0);
  await lost.session.begin();
  assert.equal(lost.calls.preview, 2);
  assert.deepEqual(lost.calls.bases, [first, first]);
  assert.equal(new Set(lost.calls.requests).size, 1);

  // 비교를 읽지 못하면 등록하지 않고 다시 시도할 수 있게 둡니다.
  const failed = fixture([
    { code: 'timeout', message: '시간 초과' },
    update(first),
  ]);
  await failed.session.begin();
  assert.deepEqual(failed.calls.bases, []);
  assert.equal(failed.session.getSnapshot().canPrepare, true);
  await failed.session.begin();
  assert.equal(failed.session.getSnapshot().phase, 'update_review');
  console.log(
    'PASS same-document update: compare first, register only the confirmed revision once, re-compare after a change, replay a lost response unchanged',
  );
}
