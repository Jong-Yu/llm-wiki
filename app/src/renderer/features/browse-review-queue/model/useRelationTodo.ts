import { useEffect, useState } from 'react';
import { readTodoPage } from '../api/reviewQueue.api';

/** 관계 판단 할 일 — 전체 수와 문서별 수입니다(시안 OD-07 ‘할 일 전체 (9)’ · 다음 문서). */
export type RelationTodo = {
  total: number;
  documents: { path: string; count: number }[];
};

/**
 * 관계 판단 할 일을 한 번 읽습니다. `active`가 참일 때만 읽고 자료가 바뀌면 다시 읽습니다.
 * 셀 수 없으면(연결 전 · 권한 없음 · 실패) null입니다.
 */
export function useRelationTodo(active: boolean): RelationTodo | null {
  const [todo, setTodo] = useState<RelationTodo | null>(null);
  useEffect((): (() => void) | undefined => {
    if (!active) return undefined;
    let current = true;
    const read = (): void => {
      readTodoPage(
        ['unreviewed', 'defer', 'pending'],
        { kind: 'relation', document: null, text: '' },
        null,
      )
        .then(
          (page: Awaited<ReturnType<typeof readTodoPage>>): void => {
            if (current)
              setTodo({
                total: page.kindCounts.relation,
                documents: page.documents,
              });
          },
          (): void => {
            if (current) setTodo(null);
          },
        )
        .catch((): void => undefined);
    };
    read();
    window.addEventListener('wiki-data-changed', read);
    return (): void => {
      current = false;
      window.removeEventListener('wiki-data-changed', read);
    };
  }, [active]);
  return todo;
}
