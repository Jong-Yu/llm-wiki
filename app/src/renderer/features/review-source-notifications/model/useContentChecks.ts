import { useCallback, useEffect, useRef, useState } from 'react';
import type { NotificationItem } from '@contracts/notifications.contract';
import type { SourceConversionScope } from '@contracts/sourceConversion.contract';
import { useWorkspaceActivity } from '@renderer/shared/lib/workspaceActivity';
import { hasNotificationsBridge } from '@renderer/platform/notifications';
import { notificationsApi } from '../api/notifications.api';
import {
  notificationSession,
  notificationWorkflowPath,
} from './notificationView';

/** 할 일 목록의 ‘내용 확인’ 한 줄입니다. 같은 등록 작업은 가장 최근 알림 하나만 남깁니다. */
export type ContentCheck = {
  key: string;
  title: string;
  createdAt: string;
  href: string;
};
export type ContentChecksModel = {
  items: readonly ContentCheck[];
  /** 서버가 센 전체 건수입니다. 첫 50건만 읽었을 때 목록보다 클 수 있습니다. */
  total: number;
  busy: boolean;
  error: string | null;
  reload: () => void;
};

/** 내용 확인을 기다리는 등록 알림을 읽기만 합니다. 범위가 없으면 아무것도 읽지 않습니다. */
export function useContentChecks(
  scope: SourceConversionScope | null,
): ContentChecksModel {
  const active = useWorkspaceActivity();
  const [items, setItems] = useState<readonly ContentCheck[]>([]);
  const [total, setTotal] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const generation = useRef(0);

  const load = useCallback(async (): Promise<void> => {
    // 알림을 지원하지 않는 실행 환경(웹 시험판 등)에서는 내용 확인 칸을 비워 둡니다.
    if (!scope || !active || !hasNotificationsBridge()) return;
    const request = ++generation.current;
    setBusy(true);
    try {
      const result = await notificationsApi.list({
        ...notificationSession(scope),
        filter: 'approval',
        cursor: null,
        limit: 50,
      });
      if (request !== generation.current) return;
      if (!result.ok) {
        setError(result.error.message);
        return;
      }
      const latest = new Map<string, NotificationItem>();
      for (const item of result.data.items) {
        if (item.kind !== 'approval_required') continue;
        const previous = latest.get(item.workflow_id);
        if (!previous || previous.sequence < item.sequence)
          latest.set(item.workflow_id, item);
      }
      setItems(
        [...latest.values()].map((item: NotificationItem): ContentCheck => ({
          key: `content:${item.workflow_id}`,
          title: item.title,
          createdAt: item.created_at,
          href: notificationWorkflowPath(item.workflow_id),
        })),
      );
      setTotal(Math.max(result.data.approval_count, latest.size));
      setError(null);
    } catch (cause: unknown) {
      if (request === generation.current)
        setError(
          cause instanceof Error
            ? cause.message
            : '내용 확인 목록을 읽지 못했습니다.',
        );
    } finally {
      if (request === generation.current) setBusy(false);
    }
  }, [scope, active]);

  useEffect((): (() => void) => {
    const activation = generation.current;
    // 개발 StrictMode의 폐기된 활성화는 요청하지 않습니다.
    queueMicrotask((): void => {
      if (activation === generation.current) void load();
    });
    return (): void => {
      generation.current += 1;
    };
  }, [load]);

  const reload = useCallback((): void => {
    void load();
  }, [load]);
  return { items, total, busy, error, reload };
}
