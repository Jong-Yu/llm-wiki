import { useCallback, useEffect, useRef, useState } from 'react';
import type { AdminChange, AdminOverview } from '@contracts/admin.contract';
import { AdminError, readAdminOverview } from '../api/admin.api';

export type AdminOverviewState = {
  /** 마지막으로 읽은 관리 정보입니다. 다시 읽는 동안에도 남겨 둡니다. */
  overview: AdminOverview | null;
  loading: boolean;
  error: AdminError | null;
  reload: () => void;
};

/** 오류를 화면이 다룰 AdminError로 맞춥니다. */
export function asAdminError(error: unknown): AdminError {
  return error instanceof AdminError
    ? error
    : new AdminError(
        'unknown',
        '관리 정보를 확인하지 못했습니다. 새로 불러와 주세요.',
      );
}

/** 관리 화면 전체가 함께 쓰는 공간·사용자 목록입니다. 늦게 온 이전 응답은 버립니다. */
export function useAdminOverview(): AdminOverviewState {
  const [overview, setOverview] = useState<AdminOverview | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<AdminError | null>(null);
  const sequence = useRef<number>(0);
  /** 화면 상태를 바로 바꾸지 않고 응답이 왔을 때만 반영합니다. */
  const load = useCallback((): void => {
    const current = (sequence.current += 1);
    readAdminOverview().then(
      (next: AdminOverview): void => {
        if (current !== sequence.current) return;
        setOverview(next);
        setError(null);
        setLoading(false);
      },
      (reason: unknown): void => {
        if (current !== sequence.current) return;
        setError(asAdminError(reason));
        setLoading(false);
      },
    );
  }, []);
  const reload = useCallback((): void => {
    setLoading(true);
    load();
  }, [load]);
  useEffect((): (() => void) => {
    load();
    // 다른 계정으로 바뀌면 이전 관리 정보를 다시 읽습니다.
    window.addEventListener('wiki-connection-changed', load);
    return (): void =>
      window.removeEventListener('wiki-connection-changed', load);
  }, [load]);
  return { overview, loading, error, reload };
}

export type AdminChangeState = {
  pending: boolean;
  error: AdminError | null;
  /** 저장했지만 변경 기록을 남기지 못했을 때 true입니다. */
  historyMissing: boolean;
  run: (change: () => Promise<AdminChange>) => Promise<boolean>;
  clear: () => void;
};

/**
 * 관리 변경 하나를 보냅니다. 같은 요청을 자동으로 다시 보내지 않으며,
 * 충돌이면 입력은 화면에 남기고 새로 읽기만 권합니다.
 */
export function useAdminChange(onSaved: () => void): AdminChangeState {
  const [pending, setPending] = useState<boolean>(false);
  const [error, setError] = useState<AdminError | null>(null);
  const [historyMissing, setHistoryMissing] = useState<boolean>(false);
  const run = async (change: () => Promise<AdminChange>): Promise<boolean> => {
    if (pending) return false;
    setPending(true);
    setError(null);
    setHistoryMissing(false);
    try {
      const result = await change();
      setHistoryMissing(!result.history_recorded);
      onSaved();
      return true;
    } catch (reason: unknown) {
      setError(asAdminError(reason));
      return false;
    } finally {
      setPending(false);
    }
  };
  return {
    pending,
    error,
    historyMissing,
    run,
    clear: (): void => {
      setError(null);
      setHistoryMissing(false);
    },
  };
}
