import { useQuery } from '@tanstack/react-query';
import { useReadQueries } from '@renderer/shared/lib/readQueries';
import { useWorkspaceActivity } from '@renderer/shared/lib/workspaceActivity';
import {
  readRecentDocuments,
  type RecentDocument,
} from '@renderer/shared/lib/recentDocuments';
import {
  findMissingDocumentHints,
  nameKey,
  nameSimilarity,
} from '../api/missingDocument.api';
import type { MissingDocumentHints } from '../api/missingDocument.api';
import type { TrashItem } from '../api/documentTrash.api';
import { useDocumentTrash } from './useDocumentTrash';
import type { DocumentTrashModel } from './useDocumentTrash';

export type MissingTrashItem = Extract<TrashItem, { kind: 'wiki' }> & {
  sameAddress: boolean;
};
export type MissingDocumentModel = {
  loading: boolean;
  error: string;
  hints: MissingDocumentHints | null;
  trashed: MissingTrashItem[];
  recent: RecentDocument[];
  trash: DocumentTrashModel;
};

/** 휴지통의 Wiki 문서 중 같은 주소를 먼저, 이름이 비슷한 것을 그 뒤에 둡니다. */
function trashedCandidates(
  path: string,
  items: readonly TrashItem[],
): MissingTrashItem[] {
  const target = nameKey(path);
  return items
    .filter(
      (item: TrashItem): item is Extract<TrashItem, { kind: 'wiki' }> =>
        item.kind === 'wiki',
    )
    .map(
      (
        item: Extract<TrashItem, { kind: 'wiki' }>,
      ): [MissingTrashItem, number] => {
        const sameAddress = item.document === path;
        return [
          { ...item, sameAddress },
          sameAddress
            ? 2
            : nameSimilarity(target, nameKey(item.document, item.title)),
        ];
      },
    )
    .filter(([, score]: [MissingTrashItem, number]): boolean => score >= 0.5)
    .sort(
      (
        left: [MissingTrashItem, number],
        right: [MissingTrashItem, number],
      ): number => right[1] - left[1],
    )
    .slice(0, 2)
    .map(([item]: [MissingTrashItem, number]): MissingTrashItem => item);
}

/** 찾을 수 없는 문서 대신 열 만한 문서(비슷한 이름·휴지통·최근 연 문서)를 모읍니다. */
export function useMissingDocument(
  path: string,
  onRestored: () => void,
): MissingDocumentModel {
  const { cache, snapshot } = useReadQueries();
  const active = useWorkspaceActivity();
  const query = useQuery({
    queryKey: cache.key('missing-document', path),
    enabled: active && !snapshot.failure,
    queryFn: (): Promise<MissingDocumentHints | null> =>
      findMissingDocumentHints(path),
  });
  const hints = snapshot.failure ? null : (query.data ?? null);
  const trash = useDocumentTrash(hints?.scope ?? null, onRestored, true);
  return {
    loading: query.isFetching,
    error:
      snapshot.failure?.message ??
      (query.error instanceof Error ? query.error.message : ''),
    hints,
    trashed: trashedCandidates(path, trash.page?.items ?? []),
    recent: hints
      ? readRecentDocuments(hints.scope.userId, hints.scope.tenant).filter(
          (entry: RecentDocument): boolean => entry.document !== path,
        )
      : [],
    trash,
  };
}
