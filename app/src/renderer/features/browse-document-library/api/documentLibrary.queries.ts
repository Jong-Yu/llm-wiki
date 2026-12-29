import {
  pickScope,
  selectedMembership,
  sessionScope,
} from '@contracts/access.contract';
import { sameAccess } from '@contracts/connection.contract';
import { ReadQueryError } from '@renderer/shared/lib/readQueries';
import { z } from 'zod';
import type { ConnectionResult } from '@contracts/connection.contract';
import type {
  DocumentListItem,
  SourcePreviewRequest,
  SourcePreviewResult,
} from '@contracts/documents.contract';
import {
  isDocumentPath,
  graphStatusSchema,
  sourceFormatSchema,
  toSourceItem,
} from '@contracts/documents.contract';
import { connectionGateway } from '@renderer/platform/connection';
import { documentsGateway } from '@renderer/platform/documents';
import { sourcesGateway } from '@renderer/platform/sources';
import type { SourceDownloadResult } from '@contracts/sources.contract';
import { workspaceGateway } from '@renderer/platform/workspace';
import type {
  LibraryOutcome,
  LibraryRequest,
  LibraryRow,
  LibraryScope,
  LibrarySourceItem,
} from '../model/documentLibrary.types';

const searchSchema = z.object({
  matches: z.array(
    z.object({
      document: z.string().min(1).max(4096).refine(isDocumentPath),
      revision: z.string().regex(/^[a-f0-9]{64}$/),
      graph_status: graphStatusSchema,
    }),
  ),
  truncated: z.boolean(),
  skipped: z.array(z.object({ document: z.string(), code: z.string() })),
  scanned: z.number().int().nonnegative(),
  // 아직 위키로 변환되지 않은 등록 원본의 제목 검색 결과입니다(목록의 원본 항목과 같은 모양).
  sources: z
    .object({
      matches: z.array(
        z.object({
          source_id: z.string().min(1),
          title: z.string().min(1),
          source_version: z.string().min(1),
          source_sha256: z.string().min(1),
          size_bytes: z.number().int().nonnegative(),
          format: sourceFormatSchema,
          registration_revision: z.string().min(1),
          documents: z.array(z.record(z.string(), z.unknown())),
        }),
      ),
      truncated: z.boolean(),
    })
    .optional(),
});
type SearchMatch = z.infer<typeof searchSchema>['matches'][number];

/** main이 허용한 사용자·공간·관점을 읽어 응답 대조 기준으로 보존합니다. */
export function selectedScope(result: ConnectionResult): LibraryScope | null {
  if (
    !result.ok ||
    result.data.status !== 'connected' ||
    !result.data.selection
  )
    return null;
  const session = result.data;
  const selection = session.selection;
  if (!selection) return null;
  const selected = selectedMembership(session.workspaces, selection);
  if (!selected?.workspace.permissions.includes('read')) return null;
  return {
    connectionId: session.connectionId,
    ...sessionScope(session, selection),
    domain: selected.profile.domain,
    viewpoint: selected.profile.viewpoint,
  };
}

/** 연결·권한 판본·관점이 바뀌면 이전 페이지와 늦은 응답을 숨깁니다. */
export function sameScope(
  left: LibraryScope,
  right: LibraryScope | null,
): boolean {
  return (
    right !== null &&
    left.connectionId === right.connectionId &&
    sameAccess(left, right) &&
    left.domain === right.domain &&
    left.viewpoint === right.viewpoint
  );
}

/** 서버가 목록과 함께 준 상태만 쓰며 원본은 연결된 문서들의 상태를 모아 표시합니다. */
function toRow(item: DocumentListItem): LibraryRow {
  if (item.kind === 'source') {
    const states = (item.linkedDocuments ?? []).map(
      (wiki: DocumentListItem): LibraryRow['extraction'] =>
        toRow(wiki).extraction,
    );
    const extraction =
      states.length === 0
        ? 'missing'
        : ((['unknown', 'stale', 'missing'] as const).find(
            (state: LibraryRow['extraction']): boolean =>
              states.includes(state),
          ) ?? 'ready');
    return { item, extraction };
  }
  return { item, extraction: item.graphStatus ?? 'unknown' };
}

/** 조회 범위가 달라진 결과는 화면에 보이지 않고 다시 읽도록 안내합니다. */
function scopeChanged(reason: string, guide: string): LibraryOutcome {
  return {
    status: 'error',
    message: `${reason} ${guide}`,
    failure: { code: 'scope_changed', message: reason },
  };
}

/** 본문 검색 결과와 아직 위키로 바뀌지 않은 원본의 제목 검색 결과를 함께 읽습니다. */
async function searchLibrary(
  scope: LibraryScope,
  query: string,
): Promise<LibraryOutcome> {
  const response = await workspaceGateway.execute({
    connectionId: scope.connectionId,
    expectedScope: pickScope(scope),
    operation: 'search',
    input: { query, limit: 50, group_sources: true, include_status: true },
  });
  if (!response.ok)
    return {
      status: 'error',
      message: response.error.message,
      failure: response.error,
    };
  if (
    response.data.operation !== 'search' ||
    !sameScope(scope, {
      ...response.data.access,
      connectionId: response.data.connectionId,
    })
  )
    return scopeChanged(
      '검색 결과의 조회 범위가 변경되었습니다.',
      '다시 불러와 주세요.',
    );
  const data = searchSchema.parse(response.data.data);
  const documents = data.matches.map(
    (match: SearchMatch): DocumentListItem => ({
      kind: 'wiki',
      document: match.document,
      revision: match.revision,
      sourceStatus: 'unknown',
      graphStatus: match.graph_status,
    }),
  );
  const sources = (data.sources?.matches ?? []).map(toSourceItem);
  return {
    status: 'ready',
    result: {
      scope,
      rows: [...documents, ...sources].map(toRow),
      nextCursor: null,
      incomplete:
        data.truncated ||
        data.skipped.length > 0 ||
        data.sources?.truncated === true,
      skipped: data.skipped,
    },
  };
}

/** 원본별로 묶은 문서 목록 한 쪽을 상태와 함께 읽습니다. */
async function listLibrary(
  scope: LibraryScope,
  cursor: string | null,
): Promise<LibraryOutcome> {
  const response = await documentsGateway.list({
    connectionId: scope.connectionId,
    cursor,
    limit: 20,
    groupSources: true,
    includeStatus: true,
  });
  if (!response.ok)
    return {
      status: 'error',
      message: response.error.message,
      failure: response.error,
    };
  const data = response.data;
  if (
    data.scope.tenant !== scope.tenant ||
    !sameScope(scope, { ...data.access, connectionId: data.connectionId })
  )
    return scopeChanged(
      '목록의 조회 범위가 변경되었습니다.',
      '다시 불러와 주세요.',
    );
  if (data.requiresRefresh)
    return {
      status: 'error',
      message: '문서 목록이 변경되었습니다. 처음부터 다시 불러와 주세요.',
    };
  return {
    status: 'ready',
    result: {
      scope,
      rows: data.items.map(toRow),
      nextCursor: data.nextCursor,
      incomplete: data.truncated || data.skipped.length > 0,
      skipped: data.skipped,
    },
  };
}

/** 목록과 본문 검색은 기존 bridge만 사용하고 마지막에 현재 인증 범위를 다시 대조합니다. */
export async function queryDocumentLibrary(
  request: LibraryRequest,
): Promise<LibraryOutcome> {
  try {
    const connection = await connectionGateway.getState();
    if (!connection.ok)
      return {
        status: 'error',
        message: connection.error.message,
        failure: connection.error,
      };
    const scope = selectedScope(connection);
    if (!scope) return { status: 'unselected' };
    if (request.expectedScope && !sameScope(request.expectedScope, scope))
      return scopeChanged(
        '연결이나 작업 공간이 변경되었습니다.',
        '처음부터 다시 불러와 주세요.',
      );
    const outcome = request.query
      ? await searchLibrary(scope, request.query)
      : await listLibrary(scope, request.cursor);
    if (outcome.status !== 'ready') return outcome;
    if (!sameScope(scope, selectedScope(await connectionGateway.getState())))
      return {
        status: 'error',
        message:
          '조회 중 연결이나 권한이 변경되어 결과를 숨겼습니다. 다시 불러와 주세요.',
        failure: {
          code: 'scope_changed',
          message: '조회 중 연결이나 권한이 변경되었습니다.',
        },
      };
    return outcome;
  } catch (error) {
    if (error instanceof ReadQueryError)
      return {
        status: 'error',
        message: error.message,
        failure: error.failure,
      };
    return {
      status: 'error',
      message:
        '문서 목록을 확인할 수 없습니다. 연결 상태를 확인한 뒤 다시 불러와 주세요.',
    };
  }
}

/** 미리보기와 내려받기가 함께 쓰는 원본 한 판본의 불변 참조입니다. */
function sourceRequest(
  item: LibrarySourceItem,
  scope: LibraryScope,
): SourcePreviewRequest {
  return {
    connectionId: scope.connectionId,
    sourceId: item.sourceId,
    sourceVersion: item.sourceVersion,
    sourceSha256: item.sourceSha256,
    sizeBytes: item.sizeBytes,
    format: item.format,
  };
}

/** 목록의 불변 원본 참조와 현재 범위를 그대로 사용해 보관 원본을 조회합니다. */
export async function queryLibrarySourcePreview(
  item: LibrarySourceItem,
  scope: LibraryScope,
): Promise<SourcePreviewResult> {
  try {
    if (!sameScope(scope, selectedScope(await connectionGateway.getState())))
      return {
        ok: false,
        error: {
          code: 'scope_changed',
          message: '조회 범위가 바뀌었습니다. 문서 목록을 새로고침해 주세요.',
        },
      };
    const result = await documentsGateway.sourcePreview(
      sourceRequest(item, scope),
    );
    if (
      result.ok &&
      (result.data.sourceId !== item.sourceId ||
        result.data.sourceVersion !== item.sourceVersion ||
        result.data.sourceSha256 !== item.sourceSha256 ||
        result.data.sizeBytes !== item.sizeBytes ||
        result.data.format !== item.format)
    )
      return {
        ok: false,
        error: {
          code: 'source_changed',
          message:
            '원본 참조가 일치하지 않아 내용을 숨겼습니다. 목록을 새로고침해 주세요.',
        },
      };
    if (
      !sameScope(scope, selectedScope(await connectionGateway.getState())) ||
      (result.ok &&
        !sameScope(scope, {
          ...result.data.access,
          connectionId: result.data.connectionId,
        }))
    )
      return {
        ok: false,
        error: {
          code: 'scope_changed',
          message:
            '조회 범위가 바뀌어 원본을 숨겼습니다. 목록을 새로고침해 주세요.',
        },
      };
    return result;
  } catch {
    return {
      ok: false,
      error: {
        code: 'bridge_unavailable',
        message: '원본을 불러오지 못했습니다. 다시 시도해 주세요.',
      },
    };
  }
}

/** 내려받기 직전과 완료 뒤의 범위를 대조하고 불변 원본 참조만 전달합니다. */
export async function downloadLibrarySource(
  item: LibrarySourceItem,
  scope: LibraryScope,
): Promise<SourceDownloadResult> {
  const changed: SourceDownloadResult = {
    ok: false,
    error: {
      code: 'scope_changed',
      message: '연결 범위가 바뀌었습니다. 문서 목록을 새로고침해 주세요.',
    },
  };
  try {
    if (!sameScope(scope, selectedScope(await connectionGateway.getState())))
      return changed;
    const result = await sourcesGateway.download(sourceRequest(item, scope));
    if (!sameScope(scope, selectedScope(await connectionGateway.getState())))
      return changed;
    return result;
  } catch {
    return {
      ok: false,
      error: {
        code: 'download_failed',
        message: '원본을 내려받지 못했습니다. 연결 상태를 확인해 주세요.',
      },
    };
  }
}
