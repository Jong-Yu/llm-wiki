import { useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { QueryFunctionContext } from '@tanstack/react-query';
import { documentDisplayName } from '@renderer/domains/documents';
import { documentsGateway } from '@renderer/platform/documents';
import { connectionGateway } from '@renderer/platform/connection';
import {
  ReadQueryError,
  useReadQueries,
} from '@renderer/shared/lib/readQueries';
import { rememberDocumentTitles } from '@renderer/shared/lib/routeTitle';
import { sameScope, selectedScope } from '../api/documentLibrary.queries';

import type { DocumentListItem } from '@contracts/documents.contract';
import type { DocumentRouteEntry } from '@renderer/shared/lib/routeTitle';

type Titles = DocumentRouteEntry[];

/** 원본으로 묶인 목록도 개별 문서 주소별로 표시 정보를 연결합니다. */
export function documentRouteEntries(item: DocumentListItem): Titles {
  const documents =
    item.kind === 'wiki' ? [item] : (item.linkedDocuments ?? []);
  const entries: Titles = [];
  for (const doc of documents) {
    const title = documentDisplayName(
      doc.document,
      typeof doc.metadata?.title === 'string' ? doc.metadata.title : '',
    );
    const date =
      doc.authorship?.status === 'recorded'
        ? doc.authorship.updated?.recorded_at
        : undefined;
    entries.push([
      doc.document,
      title,
      {
        linked: doc.sourceStatus === 'linked',
        versionCount: doc.versionCount,
        sizeBytes: doc.sizeBytes,
        sourceTitle: item.kind === 'source' ? item.title : undefined,
        graphStatus: doc.graphStatus,
        updatedAt:
          typeof date === 'string' && Number.isFinite(Date.parse(date))
            ? date
            : undefined,
      },
    ]);
  }
  return entries;
}

/** 목록을 거치지 않고 들어온 화면에서는 현재 권한으로 읽은 문서 제목만 묶어 보충합니다. */
async function readTitles(
  context: QueryFunctionContext,
  includeStatus: boolean,
): Promise<Titles> {
  const scope = selectedScope(await connectionGateway.getState());
  if (!scope) return [];
  const result = await documentsGateway.list({
    connectionId: scope.connectionId,
    cursor: null,
    limit: 50,
    groupSources: includeStatus,
    includeStatus,
  });
  context.signal.throwIfAborted();
  if (!result.ok) throw new ReadQueryError(result.error);
  const page = result.data;
  if (
    page.requiresRefresh ||
    page.scope.tenant !== scope.tenant ||
    !sameScope(scope, { ...page.access, connectionId: page.connectionId }) ||
    !sameScope(scope, selectedScope(await connectionGateway.getState()))
  )
    return [];
  context.signal.throwIfAborted();
  const entries = page.items.flatMap(documentRouteEntries);
  // 대화·검토함에서 제목만 다시 읽어도 상세 화면에서 이미 확인한 상태와 크기는 보존합니다.
  return includeStatus
    ? entries
    : entries.map(([path, title]: DocumentRouteEntry): DocumentRouteEntry => [
        path,
        title,
      ]);
}

/** 본문과 쓰기 기준 판본을 복제하지 않고 목록의 제목과 표시 정보만 보완합니다. */
export function useDocumentRouteTitles({
  enabled,
  includeStatus,
}: {
  enabled: boolean;
  /** 문서 상세에서만 제목과 함께 추출 상태·크기까지 읽습니다. */
  includeStatus: boolean;
}): void {
  const { cache, snapshot } = useReadQueries();
  const result = useQuery({
    queryKey: cache.key('document-titles', includeStatus),
    enabled: enabled && !snapshot.failure,
    queryFn: (context: QueryFunctionContext): Promise<Titles> =>
      readTitles(context, includeStatus),
  });
  useEffect((): void => {
    if (enabled && result.data && !snapshot.failure)
      rememberDocumentTitles(result.data);
  }, [enabled, result.data, snapshot.failure]);
}
