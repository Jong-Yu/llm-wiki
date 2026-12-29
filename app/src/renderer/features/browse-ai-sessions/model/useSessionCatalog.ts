import { useEffect, useEffectEvent, useMemo, useRef } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import type { InfiniteData, QueryFunctionContext } from '@tanstack/react-query';
import {
  ReadQueryError,
  useReadQueries,
} from '@renderer/shared/lib/readQueries';
import { useWorkspaceActivity } from '@renderer/shared/lib/workspaceActivity';
import { activityKey } from './finishedActivities';
import {
  readSessionPage,
  readSessionScope,
  SessionScopeError,
} from '../api/aiSessions.api';
import type {
  SessionFilter,
  SessionItem,
  SessionPage,
  SessionCursors,
} from '../api/aiSessions.api';

type SessionCatalog = {
  page: SessionPage | null;
  /** 이어 읽을 기록이 남아 있으면 ‘더 불러오기’를 보입니다. */
  hasMore: boolean;
  error: string | null;
  busy: boolean;
  reload: () => void;
  loadMore: () => void;
};

/** 다음 커서는 마지막 페이지를 따르고 실제 누락은 모든 페이지에서 보존합니다. */
export function mergeSessionPages(pages: SessionPage[]): SessionPage | null {
  const last = pages.at(-1);
  if (!last) return null;
  const items = new Map<string, SessionItem>();
  const messages = new Set<string>();
  for (const page of pages) {
    for (const item of page.items) items.set(activityKey(item), item);
    for (const message of page.messages) messages.add(message);
  }
  return {
    items: [...items.values()],
    cursors: last.cursors,
    hasGaps: pages.some((page: SessionPage): boolean => page.hasGaps),
    messages: [...messages],
  };
}

/** 서버 cursor별 페이지를 공유하며 복귀에는 기존 자료를 보존한 채 다시 확인합니다. */
export function useSessionCatalog(filter: SessionFilter): SessionCatalog {
  const active = useWorkspaceActivity();
  const { cache, snapshot } = useReadQueries();
  const wasActive = useRef(active);
  const { sourceId, sourceVersion, document } = filter;
  const query = useInfiniteQuery({
    queryKey: cache.key('session-catalog', sourceId, sourceVersion, document),
    enabled: active && !snapshot.failure,
    initialPageParam: null,
    queryFn: async (
      context: QueryFunctionContext<readonly unknown[], SessionCursors | null>,
    ): Promise<SessionPage> => {
      try {
        const scope = await readSessionScope();
        const result = await readSessionPage(
          scope,
          { sourceId, sourceVersion, document },
          context.pageParam,
        );
        context.signal.throwIfAborted();
        return result;
      } catch (cause) {
        throw new ReadQueryError({
          code:
            cause instanceof SessionScopeError
              ? 'scope_changed'
              : 'sessions_failed',
          message:
            cause instanceof Error
              ? cause.message
              : 'AI 세션을 읽지 못했습니다.',
        });
      }
    },
    getNextPageParam: (last: SessionPage): SessionCursors | null =>
      Object.values(last.cursors).some(
        (cursor: string | null): boolean => cursor !== null,
      )
        ? last.cursors
        : null,
  });
  const pages = query.data?.pages;
  const merged = useMemo(
    (): SessionPage | null => (pages ? mergeSessionPages(pages) : null),
    [pages],
  );
  const page = snapshot.failure ? null : merged;
  const revalidate = useEffectEvent((): void => {
    if (!snapshot.failure) void query.refetch({ cancelRefetch: false });
  });
  useEffect((): void => {
    if (active && !wasActive.current) revalidate();
    wasActive.current = active;
  }, [active]);
  return {
    page,
    hasMore: !!page && Object.values(page.cursors).some(Boolean),
    error:
      snapshot.failure?.message ??
      (query.error instanceof Error ? query.error.message : null),
    busy: query.isFetching,
    reload: (): void => {
      if (snapshot.failure) cache.clear();
      else {
        // 명시 새로고침은 기존 계약처럼 첫 페이지에서 다시 시작합니다.
        cache.client.setQueryData<
          InfiniteData<SessionPage, SessionCursors | null>
        >(
          cache.key('session-catalog', sourceId, sourceVersion, document),
          (
            previous:
              | InfiniteData<SessionPage, SessionCursors | null>
              | undefined,
          ): InfiniteData<SessionPage, SessionCursors | null> | undefined =>
            previous
              ? {
                  pages: previous.pages.slice(0, 1),
                  pageParams: previous.pageParams.slice(0, 1),
                }
              : previous,
        );
        void query.refetch({ cancelRefetch: false });
      }
    },
    loadMore: (): void => {
      if (active && !snapshot.failure && query.hasNextPage && !query.isFetching)
        void query.fetchNextPage({ cancelRefetch: false });
    },
  };
}
