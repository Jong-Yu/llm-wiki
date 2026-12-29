import {
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from 'react';
import type {
  NotificationItem,
  NotificationListResult,
} from '@contracts/notifications.contract';
import type { SourceConversionScope } from '@contracts/sourceConversion.contract';
import { useWorkspaceActivity } from '@renderer/shared/lib/workspaceActivity';
import { notificationsApi } from '../api/notifications.api';
import {
  notificationAccessLost,
  notificationSession,
} from './notificationView';

type ListData = Extract<NotificationListResult, { ok: true }>['data'];
type ReadFailure = { ids: string[]; saved: number; message: string };

/** 저장 또는 재조회로 확인한 알림만 실패 목록에서 뺍니다. */
function reconcileReads(
  failure: ReadFailure | null,
  resolved: (id: string) => boolean,
): ReadFailure | null {
  if (!failure) return null;
  const ids = failure.ids.filter((id: string): boolean => !resolved(id));
  return ids.length ? { ...failure, ids } : null;
}

type NotificationFeed = {
  /** 아직 읽지 못했거나 접근이 회수되면 null입니다. */
  data: ListData | null;
  busy: boolean;
  error: string | null;
  readFailure: ReadFailure | null;
  receivedAt: string | null;
  /** cursor를 주면 그 다음 쪽을 덧붙이고, 없으면 열어 둔 쪽까지 다시 읽습니다. */
  load: (cursor?: string | null) => Promise<void>;
  markRead: (ids: string[]) => Promise<void>;
  dismiss: (item: NotificationItem) => Promise<void>;
};

/** 등록 알림을 읽고 읽음·삭제를 한 번에 하나씩 저장합니다. */
export function useNotificationFeed(
  scope: SourceConversionScope,
): NotificationFeed {
  const active = useWorkspaceActivity();
  const [data, setData] = useState<ListData | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [readFailure, setReadFailure] = useState<ReadFailure | null>(null);
  const [receivedAt, setReceivedAt] = useState<string | null>(null);
  const generation = useRef(0);
  const pending = useRef(false);
  const queuedReads = useRef(new Set<string>());
  const loadedPages = useRef(1);
  const live = useRef(true);
  // 접근이 회수되면 이전 범위에서 대기 중이던 변경도 폐기합니다.
  const clearList = useCallback((): void => {
    loadedPages.current = 1;
    queuedReads.current.clear();
    setReadFailure(null);
    setData(null);
  }, []);
  const load = useCallback(
    async (cursor: string | null = null): Promise<void> => {
      if (pending.current) return;
      pending.current = true;
      setBusy(true);
      const request = ++generation.current;
      try {
        // 새로고침은 처음부터 열어 둔 쪽까지 다시 읽고, 모두 성공한 뒤 한 번에 교체합니다.
        const pages = cursor ? 1 : loadedPages.current;
        let next = cursor;
        let page: ListData;
        const items: NotificationItem[] = [];
        let count = 0;
        do {
          const result = await notificationsApi.list({
            ...notificationSession(scope),
            filter: 'all',
            cursor: next,
            limit: 50,
          });
          if (!live.current || request !== generation.current) return;
          if (!result.ok) {
            if (notificationAccessLost(result.error)) clearList();
            throw new Error(result.error.message);
          }
          page = result.data;
          items.push(...page.items);
          next = page.next_cursor;
          count += 1;
        } while (next && count < pages);
        loadedPages.current = cursor ? loadedPages.current + 1 : count;
        setReadFailure((failure: ReadFailure | null): ReadFailure | null => {
          if (!failure) return null;
          const read = new Map<string, boolean>();
          for (const item of items)
            read.set(item.notification_id, !!item.read_at);
          // 일부 쪽만 받았다면 보이지 않는 알림의 처리 여부는 아직 모릅니다.
          return reconcileReads(
            failure,
            (id: string): boolean => read.get(id) ?? (!cursor && !next),
          );
        });
        setData((previous: ListData | null): ListData => {
          const combined =
            cursor && previous ? [...previous.items, ...items] : items;
          const unique = new Map(
            combined.map(
              (item: NotificationItem): [string, NotificationItem] => [
                item.notification_id,
                item,
              ],
            ),
          );
          return { ...page, items: [...unique.values()] };
        });
        setReceivedAt(new Date().toISOString());
        setError(null);
      } catch (cause: unknown) {
        if (live.current && request === generation.current)
          setError(
            cause instanceof Error
              ? cause.message
              : '알림을 가져오지 못했습니다. 다시 확인해 주세요.',
          );
      } finally {
        pending.current = false;
        if (live.current && request === generation.current) setBusy(false);
      }
    },
    [clearList, scope],
  );

  useEffect((): (() => void) => {
    live.current = true;
    return (): void => {
      live.current = false;
    };
  }, []);
  useEffect((): void => {
    queueMicrotask((): void => {
      if (live.current) void load();
    });
  }, [load]);
  useEffect((): (() => void) | undefined => {
    if (!active) return;
    const refresh = (): void => {
      void load();
    };
    const timer = window.setInterval(refresh, 15000);
    window.addEventListener('focus', refresh);
    return (): void => {
      window.clearInterval(timer);
      window.removeEventListener('focus', refresh);
    };
  }, [active, load]);

  /** 화면에 받은 미독 사건만 읽음으로 저장하며 페이지 확인은 바꾸지 않습니다. */
  async function markRead(ids: string[]): Promise<void> {
    if (!ids.length) return;
    if (pending.current) {
      for (const id of ids) queuedReads.current.add(id);
      return;
    }
    pending.current = true;
    setBusy(true);
    let offset = 0;
    let saved = 0;
    try {
      for (; offset < ids.length; offset += 100) {
        const chunk = ids.slice(offset, offset + 100);
        const result = await notificationsApi.markRead({
          ...notificationSession(scope),
          notificationIds: chunk,
          read: true,
        });
        if (!live.current) return;
        if (!result.ok) {
          if (notificationAccessLost(result.error)) {
            clearList();
            setError(result.error.message);
            return;
          }
          throw new Error(result.error.message);
        }
        saved += result.data.updated;
        setReadFailure((failure: ReadFailure | null): ReadFailure | null =>
          reconcileReads(failure, (id: string): boolean => chunk.includes(id)),
        );
      }
    } catch (cause: unknown) {
      if (live.current)
        setReadFailure((failure: ReadFailure | null): ReadFailure => ({
          ids: [...new Set([...(failure?.ids ?? []), ...ids.slice(offset)])],
          saved: (failure?.saved ?? 0) + saved,
          message:
            cause instanceof Error
              ? cause.message
              : '읽음 상태를 저장하지 못했습니다.',
        }));
    } finally {
      pending.current = false;
      if (live.current) {
        setBusy(false);
        void load();
      }
    }
  }

  // 갱신 중 열어 둔 알림은 이동 후에도 같은 접근 범위의 목록에서 한 번만 처리합니다.
  const flushReads = useEffectEvent((): void => {
    if (!queuedReads.current.size || pending.current || !data) return;
    for (const item of data.items) {
      if (item.read_at) queuedReads.current.delete(item.notification_id);
    }
    const ids = [...queuedReads.current];
    queuedReads.current.clear();
    void markRead(ids);
  });
  useEffect((): void => {
    if (!busy) flushReads();
  }, [busy]);

  /** 서버 확인을 받은 뒤 개인 목록에서만 제거하며 문서 작업은 유지합니다. */
  async function dismiss(item: NotificationItem): Promise<void> {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    let saved = false;
    try {
      const result = await notificationsApi.dismiss({
        ...notificationSession(scope),
        notificationIds: [item.notification_id],
      });
      if (!live.current) return;
      if (!result.ok) {
        if (notificationAccessLost(result.error)) clearList();
        throw new Error(result.error.message);
      }
      setReadFailure((failure: ReadFailure | null): ReadFailure | null =>
        reconcileReads(
          failure,
          (id: string): boolean => id === item.notification_id,
        ),
      );
      setData((previous: ListData | null): ListData | null =>
        previous
          ? {
              ...previous,
              items: previous.items.filter(
                (entry: NotificationItem): boolean =>
                  entry.notification_id !== item.notification_id,
              ),
            }
          : null,
      );
      setError(null);
      saved = true;
    } catch (cause: unknown) {
      if (live.current)
        setError(
          cause instanceof Error
            ? cause.message
            : '알림 삭제를 확인하지 못했습니다. 새로고침해 확인해 주세요.',
        );
    } finally {
      pending.current = false;
      if (live.current) {
        setBusy(false);
        if (saved) void load();
      }
    }
  }

  return {
    data,
    busy,
    error,
    readFailure,
    receivedAt,
    load,
    markRead,
    dismiss,
  };
}
