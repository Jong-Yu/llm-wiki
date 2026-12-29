import { useCallback, useEffect, useRef, useState } from 'react';
import { useWorkspaceActivity } from '@renderer/shared/lib/workspaceActivity';
import { readTodo, ReviewQueueError } from '../api/reviewQueue.api';
import type { TodoQuery } from '../api/reviewQueue.api';
import { mergeReviewQueuePages } from './reviewQueuePages';
import { presentTodo } from './reviewQueuePresentation';
import type { ReviewQueuePage } from './reviewQueue.types';

export type ReviewQueueModel = {
  page: ReviewQueuePage | null;
  busy: boolean;
  error: string | null;
  reload: (keepPage?: boolean) => void;
  loadMore: () => void;
};
/** reset은 목록을 비우고, refresh는 둔 채로 첫 쪽을 읽고, append는 다음 쪽을 잇습니다. */
type ReadMode = 'reset' | 'refresh' | 'append';
/** 읽은 목록과 그때의 거르기입니다. 거르기가 바뀌면 화면에서 숨깁니다. */
type LoadedQueue = { page: ReviewQueuePage; filterKey: string };

/** 활성 화면에서만 할 일 목록을 읽고 거르기·접근 범위가 바뀐 응답은 폐기합니다. */
export function useReviewQueue({
  kind,
  document,
  text,
}: TodoQuery): ReviewQueueModel {
  const active = useWorkspaceActivity();
  const [loaded, setLoaded] = useState<LoadedQueue | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const generation = useRef(0);
  const pending = useRef(false);
  // 렌더 전에 들어온 다음 요청도 최신 목록을 기준으로 판단합니다.
  const current = useRef<LoadedQueue | null>(null);
  const filterKey = JSON.stringify([kind, document, text.trim()]);

  const show = useCallback((next: LoadedQueue | null): void => {
    current.current = next;
    setLoaded(next);
  }, []);

  const read = useCallback(
    async (mode: ReadMode): Promise<void> => {
      if (!active) return;
      const previous = mode === 'append' ? current.current?.page : null;
      // 첫 쪽 재조회는 저장 전 시작한 다음 쪽 요청보다 우선합니다.
      if (
        mode === 'append' &&
        (pending.current || !previous?.nextCursor || previous.requiresRefresh)
      )
        return;
      const request = ++generation.current;
      pending.current = true;
      setBusy(true);
      setError(null);
      if (mode === 'reset') show(null);
      try {
        const result = await readTodo(
          { kind, document, text },
          previous?.nextCursor ?? null,
        );
        if (request !== generation.current) return;
        const page = mergeReviewQueuePages(
          previous ?? null,
          presentTodo(result),
        );
        show({ page, filterKey });
      } catch (cause: unknown) {
        if (request !== generation.current) return;
        if (cause instanceof ReviewQueueError) {
          const kept = current.current;
          if (cause.invalidatesScope) show(null);
          else if (cause.requiresRefresh && kept)
            show({ ...kept, page: { ...kept.page, requiresRefresh: true } });
        }
        setError(
          cause instanceof Error
            ? cause.message
            : '검토 목록을 읽지 못했습니다. 새로고침해 주세요.',
        );
      } finally {
        if (request === generation.current) {
          pending.current = false;
          setBusy(false);
        }
      }
    },
    [active, filterKey, kind, document, text, show],
  );

  useEffect((): (() => void) => {
    generation.current += 1;
    pending.current = false;
    const activation = generation.current;
    // 개발 StrictMode의 폐기된 활성화는 요청하지 않고 복귀한 화면은 첫 페이지부터 확인합니다.
    queueMicrotask((): void => {
      if (active && activation === generation.current) void read('refresh');
    });
    const changed = (): void => {
      generation.current += 1;
      pending.current = false;
      show(null);
      setError(null);
      setBusy(false);
      if (active) void read('reset');
    };
    window.addEventListener('wiki-connection-changed', changed);
    return (): void => {
      generation.current += 1;
      pending.current = false;
      window.removeEventListener('wiki-connection-changed', changed);
    };
  }, [active, read, show]);

  return {
    page: loaded?.filterKey === filterKey ? loaded.page : null,
    busy,
    error,
    reload: (keepPage: boolean = false): void => {
      void read(keepPage ? 'refresh' : 'reset');
    },
    loadMore: (): void => {
      void read('append');
    },
  };
}
