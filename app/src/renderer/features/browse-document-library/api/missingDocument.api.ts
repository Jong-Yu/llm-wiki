import type { DocumentListItem } from '@contracts/documents.contract';
import { documentDisplayName } from '@renderer/domains/documents';
import { connectionGateway } from '@renderer/platform/connection';
import { documentsGateway } from '@renderer/platform/documents';
import { ReadQueryError } from '@renderer/shared/lib/readQueries';
import type { LibraryScope } from '../model/documentLibrary.types';
import { sameScope, selectedScope } from './documentLibrary.queries';

/** 찾을 수 없는 문서 대신 보여 줄 후보입니다. 목록 일부만 훑었으면 incomplete입니다. */
export type MissingDocumentHints = {
  scope: LibraryScope;
  similar: string[];
  titles: Map<string, string>;
  incomplete: boolean;
};

// 비슷한 이름을 찾으려고 훑는 목록의 최대 쪽 수입니다(한 쪽 50개, 합쳐 200개).
const maxPages = 4;
const threshold = 0.5;

/** 띄어쓰기·구분 기호·대소문자 차이를 없앤 이름입니다. */
export function nameKey(path: string, title?: string): string {
  return documentDisplayName(path, title)
    .toLowerCase()
    .replace(/[\s\-_.·()[\]]+/g, '');
}

function bigrams(value: string): string[] {
  const grams: string[] = [];
  for (let index = 0; index < value.length - 1; index += 1)
    grams.push(value.slice(index, index + 2));
  return grams;
}

/** 0~1 사이 이름 유사도입니다. 같으면 1, 한쪽이 다른 쪽을 품으면 0.8, 나머지는 두 글자 조각 겹침입니다. */
export function nameSimilarity(left: string, right: string): number {
  if (!left || !right) return 0;
  if (left === right) return 1;
  if (left.includes(right) || right.includes(left)) return 0.8;
  const a = bigrams(left);
  const b = bigrams(right);
  if (a.length === 0 || b.length === 0) return 0;
  const pool = new Map<string, number>();
  for (const gram of b) pool.set(gram, (pool.get(gram) ?? 0) + 1);
  let shared = 0;
  for (const gram of a) {
    const left = pool.get(gram) ?? 0;
    if (left === 0) continue;
    shared += 1;
    pool.set(gram, left - 1);
  }
  return (2 * shared) / (a.length + b.length);
}

/** 이름이 비슷한 순서로 고릅니다. 찾던 주소 자체는 뺍니다. */
function similarNames(
  path: string,
  candidates: readonly string[],
  limit: number = 3,
): string[] {
  const target = nameKey(path);
  return candidates
    .filter((candidate: string): boolean => candidate !== path)
    .map((candidate: string): [string, number] => [
      candidate,
      nameSimilarity(target, nameKey(candidate)),
    ])
    .filter(([, score]: [string, number]): boolean => score >= threshold)
    .sort(
      (left: [string, number], right: [string, number]): number =>
        right[1] - left[1],
    )
    .slice(0, limit)
    .map(([candidate]: [string, number]): string => candidate);
}

/** 현재 작업 공간의 Wiki 문서 목록을 몇 쪽만 읽어 이름이 비슷한 문서를 찾습니다. */
export async function findMissingDocumentHints(
  path: string,
): Promise<MissingDocumentHints | null> {
  const scope = selectedScope(await connectionGateway.getState());
  if (!scope) return null;
  const documents: string[] = [];
  const titles = new Map<string, string>();
  let cursor: string | null = null;
  let incomplete = false;
  for (let page = 0; page < maxPages; page += 1) {
    const response = await documentsGateway.list({
      connectionId: scope.connectionId,
      cursor,
      limit: 50,
    });
    if (!response.ok) throw new ReadQueryError(response.error);
    const data = response.data;
    if (
      data.scope.tenant !== scope.tenant ||
      !sameScope(scope, { ...data.access, connectionId: data.connectionId })
    )
      throw new ReadQueryError({
        code: 'scope_changed',
        message: '작업 공간이 변경되었습니다. 다시 확인해 주세요.',
      });
    for (const item of data.items as DocumentListItem[])
      if (item.kind === 'wiki') {
        documents.push(item.document);
        if (typeof item.metadata?.title === 'string')
          titles.set(item.document, item.metadata.title);
      }
    incomplete ||= data.truncated || data.skipped.length > 0;
    cursor = data.nextCursor;
    if (!cursor) break;
  }
  return {
    scope,
    titles,
    similar: similarNames(path, documents),
    incomplete: incomplete || cursor !== null,
  };
}
