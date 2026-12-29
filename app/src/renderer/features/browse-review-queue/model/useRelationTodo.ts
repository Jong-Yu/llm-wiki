import { useEffect, useState } from 'react';
import { readTodo } from '../api/reviewQueue.api';
import { presentTodo } from './reviewQueuePresentation';
import type { ReviewQueueItem, ReviewQueuePage } from './reviewQueue.types';

/** 관계 판단 전체 수와 다음 문서로 확인한 문서의 판단 수입니다. */
export type RelationTodo = {
  total: number;
  documents: { path: string; count: number }[];
};

/** 검색·종류 거르기와 무관하게 관계 판단 수를 확인합니다. */
async function readRelations(
  document: string | null,
): Promise<ReviewQueuePage> {
  return presentTodo(await readTodo({ kind: 'relation', document, text: '' }));
}

/** 다음 쪽이 있어도 종류별 수는 전체 수지만 누락이나 접근 범위 변경이 있으면 쓰지 않습니다. */
function verified(page: ReviewQueuePage, scopeKey?: string): boolean {
  return (
    (!scopeKey || page.scopeKey === scopeKey) &&
    page.scopeComplete &&
    !page.truncated &&
    !page.requiresRefresh &&
    page.skipped.length === 0 &&
    page.kindCounts.relation === page.totalItems
  );
}

/** 저장한 문서의 완료와 다음 문서의 판단 수는 각각 문서 범위로 다시 확인합니다. */
async function readRelationTodo(
  isCurrent: () => boolean,
  document?: string,
  scopeKey?: string,
): Promise<RelationTodo | null> {
  if (document) {
    const current = await readRelations(document);
    if (
      !isCurrent() ||
      !verified(current, scopeKey) ||
      current.kindCounts.relation > 0
    )
      return null;
  }
  const page = await readRelations(null);
  if (
    !isCurrent() ||
    !verified(page, scopeKey) ||
    (document &&
      page.items.some(
        (item: ReviewQueueItem): boolean => item.document === document,
      ))
  )
    return null;
  const total = page.kindCounts.relation;
  // 문서 칩에는 추출 작업도 포함되므로 실제로 열 수 있는 주장 행에서만 고릅니다.
  const path = page.items.find(
    (item: ReviewQueueItem): boolean =>
      item.kind === 'document_claim' && !!item.document,
  )?.document;
  if (!path) return { total, documents: [] };
  const next = await readRelations(path);
  if (
    !verified(next, page.scopeKey) ||
    !next.items.some(
      (item: ReviewQueueItem): boolean =>
        item.kind === 'document_claim' && item.document === path,
    )
  )
    return { total, documents: [] };
  return { total, documents: [{ path, count: next.kindCounts.relation }] };
}

/** 활성 화면에서만 읽고 자료 변경 전의 늦은 응답은 버립니다. */
export function useRelationTodo(
  active: boolean,
  document?: string,
  scopeKey?: string,
): RelationTodo | null {
  const [todo, setTodo] = useState<RelationTodo | null>(null);
  useEffect((): (() => void) | undefined => {
    if (!active) return undefined;
    let generation = 0;
    const read = (): void => {
      const request = ++generation;
      setTodo(null);
      void readRelationTodo(
        (): boolean => request === generation,
        document,
        scopeKey,
      ).then(
        (result: RelationTodo | null): void => {
          if (request === generation) setTodo(result);
        },
        (): void => undefined,
      );
    };
    read();
    window.addEventListener('wiki-data-changed', read);
    return (): void => {
      generation++;
      window.removeEventListener('wiki-data-changed', read);
    };
  }, [active, document, scopeKey]);
  return active ? todo : null;
}
