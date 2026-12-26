import { z } from 'zod';
import type { DocumentListItem } from '@contracts/documents.contract';
import { RESTORE_TRASH_BATCH_LIMIT } from '@contracts/workspace.contract';
import type { WorkspaceRequest } from '@contracts/workspace.contract';
import { sameAccessRevision } from '@contracts/connection.contract';
import { workspaceGateway } from '@renderer/platform/workspace';
import type { ReadFailure } from '@renderer/shared/lib/readQueries';
import { ReadQueryError } from '@renderer/shared/lib/readQueries';

export type TrashScope = WorkspaceRequest['expectedScope'] & {
  connectionId: string;
};

const revision = z.string().regex(/^[a-f0-9]{64}$/);
// purge_at: 영구 삭제 예정 시각(D-175). 옛 서버는 주지 않습니다.
const common = {
  title: z.string(),
  deleted_at: z.string(),
  purge_at: z.string().optional(),
};
const wikiItem = z.object({
  ...common,
  kind: z.literal('wiki'),
  document: z.string(),
  revision,
});
const sourceItem = z.object({
  ...common,
  kind: z.literal('source'),
  source_id: z.string().regex(/^[a-f0-9]{32}$/),
  registration_revision: revision,
});
const trashItem = z.discriminatedUnion('kind', [wikiItem, sourceItem]);
const page = z.object({
  items: z.array(trashItem),
  complete: z.boolean(),
  truncated: z.boolean(),
  skipped: z.array(z.unknown()),
});
export type TrashItem = z.infer<typeof trashItem>;
export type TrashPage = { items: TrashItem[]; incomplete: boolean };
export type TrashTarget = DocumentListItem | TrashItem;

/** 표시용 대상에서 원래 읽은 식별자와 기준 판본만 가져옵니다. */
export function trashTarget(target: TrashTarget): {
  kind: 'wiki' | 'source';
  id: string;
  revision: string;
} {
  if (target.kind === 'wiki')
    return { kind: 'wiki', id: target.document, revision: target.revision };
  return 'sourceId' in target
    ? {
        kind: 'source',
        id: target.sourceId,
        revision: target.registrationRevision,
      }
    : {
        kind: 'source',
        id: target.source_id,
        revision: target.registration_revision,
      };
}

/** 읽었던 접근 범위를 쓰기와 응답에 고정하며 늦은 다른 공간 응답을 거부합니다. */
async function execute(
  scope: TrashScope,
  request: WorkspaceRequest,
): Promise<unknown> {
  const result = await workspaceGateway.execute(request);
  if (!result.ok) throw new ReadQueryError(result.error);
  const access = result.data.access;
  if (
    result.data.connectionId !== scope.connectionId ||
    result.data.operation !== request.operation ||
    access.userId !== scope.userId ||
    access.tenant !== scope.tenant ||
    access.profileId !== scope.profileId ||
    // D-071. 다른 계정이 바뀌어도 본인 접근 판본은 유효합니다. 옛 서버는 전체 정책을 대조합니다.
    !sameAccessRevision(access, scope)
  )
    throw new ReadQueryError({
      code: 'scope_changed',
      message: '작업 공간이 변경되었습니다. 다시 확인해 주세요.',
    });
  return result.data.data;
}

/** 조회 UI의 필터 등 추가 속성이 쓰기 계약으로 흘러가지 않게 접근 기준만 복사합니다. */
function expectedTrashScope(
  scope: TrashScope,
): NonNullable<WorkspaceRequest['expectedScope']> {
  return {
    userId: scope.userId,
    tenant: scope.tenant,
    profileId: scope.profileId,
    policyRevision: scope.policyRevision,
    ...(scope.accessRevision ? { accessRevision: scope.accessRevision } : {}),
  };
}

/** 원본과 Wiki 휴지통을 함께 읽되 부분 조회를 전체 결과로 표시하지 않습니다. */
export async function readDocumentTrash(scope: TrashScope): Promise<TrashPage> {
  const expectedScope = expectedTrashScope(scope);
  const pages = await Promise.all(
    (['documentTrash', 'sourceTrash'] as const).map(
      async (
        operation: 'documentTrash' | 'sourceTrash',
      ): Promise<z.infer<typeof page>> =>
        page.parse(
          await execute(scope, {
            connectionId: scope.connectionId,
            expectedScope,
            operation,
            input: {},
          }),
        ),
    ),
  );
  return {
    items: pages.flatMap(
      (value: z.infer<typeof page>): TrashItem[] => value.items,
    ),
    incomplete: pages.some(
      (value: z.infer<typeof page>): boolean =>
        !value.complete || value.truncated || value.skipped.length > 0,
    ),
  };
}

/** 삭제와 복원은 같은 기준 판본으로 한 번만 요청하며 응답 유실을 자동 재시도하지 않습니다. */
export async function changeDocumentTrash(
  scope: TrashScope,
  target: TrashTarget,
  restore: boolean,
): Promise<number> {
  const item = trashTarget(target);
  const base = {
    connectionId: scope.connectionId,
    expectedScope: expectedTrashScope(scope),
  };
  const request: WorkspaceRequest =
    item.kind === 'wiki'
      ? {
          ...base,
          operation: restore ? 'restoreTrashedDocument' : 'trashDocument',
          input: { document: item.id, expected_revision: item.revision },
        }
      : {
          ...base,
          operation: restore ? 'restoreTrashedSource' : 'trashSource',
          input: {
            source_id: item.id,
            expected_registration_revision: item.revision,
          },
        };
  const result = z
    .object({
      state: z.enum(['trashed', 'restored']),
      cleanup_failures: z.array(z.unknown()),
      document: z.string().optional(),
      source_id: z.string().optional(),
    })
    .parse(await execute(scope, request));
  if (
    result.state !== (restore ? 'restored' : 'trashed') ||
    (item.kind === 'wiki' ? result.document : result.source_id) !== item.id
  )
    throw new Error(
      '처리 결과를 확인할 수 없습니다. 목록과 휴지통을 다시 확인해 주세요.',
    );
  return result.cleanup_failures.length;
}

/** 요청별로 확인된 결과와 응답 유실·권한 변경으로 멈춘 항목 수입니다. */
export type RestoreManyResult = {
  restored: number;
  failed: number;
  unknown: number;
  notAttempted: number;
  warnings: number;
  codes: Set<string>;
  interruption: ReadFailure | null;
};

const batchResponse = z.object({
  items: z.array(
    z.object({
      kind: z.enum(['wiki', 'source']),
      document: z.string().optional(),
      source_id: z.string().optional(),
      ok: z.boolean(),
      code: z.string().optional(),
      cleanup_failures: z.array(z.unknown()).optional(),
    }),
  ),
  restored: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
});

type RestoreRow = z.infer<typeof batchResponse>['items'][number];

/** 서버가 돌려준 항목·집계를 보낸 순서와 대조해 해당 묶음의 결과를 확정합니다. */
async function restoreTrashBatch(
  scope: TrashScope,
  targets: readonly TrashItem[],
): Promise<RestoreRow[]> {
  type RequestItem = Extract<
    WorkspaceRequest,
    { operation: 'restoreTrashMany' }
  >['input']['items'][number];
  const items = targets.map((target: TrashItem): RequestItem =>
    target.kind === 'wiki'
      ? {
          kind: target.kind,
          document: target.document,
          expected_revision: target.revision,
        }
      : {
          kind: target.kind,
          source_id: target.source_id,
          expected_registration_revision: target.registration_revision,
        },
  );
  const value = batchResponse.parse(
    await execute(scope, {
      connectionId: scope.connectionId,
      expectedScope: expectedTrashScope(scope),
      operation: 'restoreTrashMany',
      input: { items },
    }),
  );
  if (
    value.items.length !== targets.length ||
    value.items.some((row: RestoreRow, index: number): boolean => {
      const target = targets[index];
      return (
        row.kind !== target.kind ||
        (target.kind === 'wiki'
          ? row.document !== target.document
          : row.source_id !== target.source_id)
      );
    }) ||
    value.restored !==
      value.items.filter((row: RestoreRow): boolean => row.ok).length ||
    value.failed !== targets.length - value.restored
  )
    throw new Error('복원 결과를 확인하지 못했습니다.');
  return value.items;
}

/** 각 묶음을 원래 판본으로 한 번만 보냅니다. 권한이나 응답을 잃으면 이후 묶음을 보내지 않습니다. */
export async function restoreTrashItems(
  scope: TrashScope,
  targets: readonly TrashItem[],
  isCurrent: () => boolean,
): Promise<RestoreManyResult> {
  const result: RestoreManyResult = {
    restored: 0,
    failed: 0,
    unknown: 0,
    notAttempted: targets.length,
    warnings: 0,
    codes: new Set(),
    interruption: null,
  };
  for (
    let start = 0;
    start < targets.length && isCurrent();
    start += RESTORE_TRASH_BATCH_LIMIT
  ) {
    const batch = targets.slice(start, start + RESTORE_TRASH_BATCH_LIMIT);
    try {
      const rows = await restoreTrashBatch(scope, batch);
      for (const row of rows) {
        if (!row.ok && row.code) result.codes.add(row.code);
        if (!row.ok && row.code === 'not_attempted') continue;
        result.notAttempted -= 1;
        result.warnings += row.cleanup_failures?.length ?? 0;
        if (row.ok) result.restored += 1;
        else result.failed += 1;
      }
      if (
        result.codes.has('forbidden') ||
        result.codes.has('access_unavailable') ||
        result.codes.has('not_attempted')
      )
        break;
    } catch (error) {
      const failure =
        error instanceof ReadQueryError
          ? error.failure
          : {
              code: 'outcome_unknown',
              message: '복원 응답을 확인하지 못했습니다.',
            };
      result.interruption = failure;
      result.notAttempted -= batch.length;
      if (
        failure.code === 'outcome_unknown' ||
        failure.code === 'scope_changed'
      )
        result.unknown += batch.length;
      else result.failed += batch.length;
      break;
    }
  }
  return result;
}
