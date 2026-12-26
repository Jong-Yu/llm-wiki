import { useCallback, useEffect, useRef, useState } from 'react';
import type { SourceConversionScope } from '@contracts/sourceConversion.contract';
import { useWorkspaceActivity } from '@renderer/shared/lib/workspaceActivity';
import { notificationsApi } from '../api/notifications.api';
import { notificationSession } from './notificationView';
import {
  NewsError,
  dismissNews,
  markNewsSeen,
  readNews,
} from '../api/news.api';
import type { NewsItem, NewsPage } from '../api/news.api';

/** 파일 이름만 보입니다(폴더는 뺍니다). */
function fileName(path: string): string {
  return (path.split('/').at(-1) ?? path).replace(/\.md$/, '');
}

/** 소식 한 줄의 제목과 설명입니다. */
export function newsText(item: NewsItem): { title: string; meta: string } {
  if (item.kind === 'relations_ready')
    return {
      title: `관계 ${item.count}개를 할 일에 올림`,
      meta: `${fileName(item.document)} · 관계 추출 결과`,
    };
  const who =
    item.origin === 'ai'
      ? `${item.actor_name ?? '누군가'}(AI)`
      : (item.actor_name ?? '누군가');
  return {
    title: item.actor_name
      ? `${who}님이 새 버전 저장`
      : '새 버전 저장(저장한 사람 모름)',
    meta: [
      fileName(item.document),
      item.count > 1 ? `7일 동안 ${item.count}번 저장` : '',
      item.reason ?? '',
    ]
      .filter(Boolean)
      .join(' · '),
  };
}

/** 현재 공간에서 등록 알림이나 문서 소식이 실제로 안 읽힌 경우에만 점을 켭니다. */
export function useUnreadNews(scope: SourceConversionScope | null): boolean {
  const active = useWorkspaceActivity();
  const [unreadScope, setUnreadScope] = useState<SourceConversionScope | null>(
    null,
  );
  useEffect((): (() => void) | undefined => {
    if (!scope || !active) return;
    let disposed = false;
    let pending = false;
    async function refresh(current: SourceConversionScope): Promise<void> {
      if (pending) return;
      pending = true;
      const [notifications, news] = await Promise.allSettled([
        Promise.resolve().then((): ReturnType<typeof notificationsApi.list> =>
          notificationsApi.list({
            ...notificationSession(current),
            filter: 'unread',
            limit: 1,
          }),
        ),
        readNews(current),
      ]);
      pending = false;
      if (disposed) return;
      const unread =
        (notifications.status === 'fulfilled' &&
          notifications.value.ok &&
          notifications.value.data.unread_count > 0) ||
        (news.status === 'fulfilled' && news.value.unread_count > 0);
      setUnreadScope(unread ? current : null);
    }
    void refresh(scope);
    const timer = window.setInterval((): void => {
      void refresh(scope);
    }, 60000);
    return (): void => {
      disposed = true;
      window.clearInterval(timer);
    };
  }, [scope, active]);
  return scope !== null && unreadScope === scope;
}

export type NewsModel = {
  /** 소식 조회가 없는 옛 서버면 null로 두고 줄을 섞지 않습니다. */
  page: NewsPage | null;
  error: string | null;
  busy: boolean;
  needsRefresh: boolean;
  reload: () => Promise<void>;
  markSeen: () => Promise<void>;
  dismiss: (key: string) => Promise<void>;
};

/** 소식: 최근 7일 안에 다른 사람이 저장한 문서와 관계 추출 요약. 7일이 지나면 저절로 빠집니다. */
export function useNews(scope: SourceConversionScope): NewsModel {
  const active = useWorkspaceActivity();
  const [page, setPage] = useState<NewsPage | null>(null);
  const [busy, setBusy] = useState(false);
  const [needsRefresh, setNeedsRefresh] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [unsupported, setUnsupported] = useState(false);
  const live = useRef(true);
  const generation = useRef(0);
  const changing = useRef(false);
  const load = useCallback(async (): Promise<void> => {
    if (changing.current) return;
    const request = ++generation.current;
    try {
      const value = await readNews(scope);
      if (!live.current || request !== generation.current) return;
      setPage(value);
      setNeedsRefresh(false);
      setError(null);
    } catch (cause: unknown) {
      if (!live.current || request !== generation.current) return;
      if (cause instanceof NewsError && cause.unsupported) {
        setUnsupported(true);
        return;
      }
      setError(
        cause instanceof Error ? cause.message : '소식을 읽지 못했습니다.',
      );
    }
  }, [scope]);
  useEffect((): (() => void) => {
    live.current = true;
    queueMicrotask((): void => {
      if (live.current) void load();
    });
    return (): void => {
      live.current = false;
      generation.current += 1;
    };
  }, [load]);
  useEffect((): (() => void) | undefined => {
    if (!active) return;
    const timer = window.setInterval((): void => {
      void load();
    }, 60000);
    return (): void => window.clearInterval(timer);
  }, [active, load]);

  /** 읽음 범위가 달라질 수 있어 응답이 유실되면 새 목록을 받기 전까지 재전송을 막습니다. */
  async function act(run: () => Promise<void>): Promise<void> {
    if (changing.current || needsRefresh) return;
    changing.current = true;
    generation.current += 1;
    setBusy(true);
    try {
      await run();
    } catch (cause: unknown) {
      if (!(cause instanceof NewsError && cause.code === 'outcome_unknown')) {
        if (live.current)
          setError(
            cause instanceof Error
              ? cause.message
              : '소식을 바꾸지 못했습니다.',
          );
        return;
      }
    } finally {
      changing.current = false;
      if (live.current) setBusy(false);
    }
    if (!live.current) return;
    setNeedsRefresh(true);
    await load();
  }

  return {
    page: unsupported ? null : page,
    error: unsupported
      ? null
      : needsRefresh && error
        ? '소식 변경 결과를 확인하려면 새로고침해 주세요.'
        : error,
    busy,
    needsRefresh: !unsupported && needsRefresh,
    reload: load,
    markSeen: (): Promise<void> =>
      act((): Promise<void> => markNewsSeen(scope)),
    dismiss: (key: string): Promise<void> =>
      act((): Promise<void> => dismissNews(scope, key)),
  };
}
