import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useWorkspaceActivity } from '@renderer/shared/lib/workspaceActivity';
import {
  invalidatesReadScope,
  ReadQueryError,
  useReadQueries,
} from '@renderer/shared/lib/readQueries';
import {
  changeDocumentTrash,
  readDocumentTrash,
  restoreTrashItems,
} from '../api/documentTrash.api';
import type {
  RestoreManyResult,
  TrashItem,
  TrashPage,
  TrashScope,
  TrashTarget,
} from '../api/documentTrash.api';

/** 복원을 확정한 수와 실패·미확정·미시도 수를 함께 표시합니다. */
type RestoreOutcome = Pick<
  RestoreManyResult,
  'restored' | 'failed' | 'unknown' | 'notAttempted' | 'warnings'
> & { message: string };

/** 중단 사유와 충돌을 최신 휴지통을 확인하는 절차로 안내합니다. */
function restoreMessage(result: RestoreManyResult): string {
  if (result.unknown > 0)
    return '복원 결과를 확인하지 못했습니다. 다시 실행하기 전에 휴지통을 새로 고쳐 확인해 주세요.';
  if (result.interruption) return result.interruption.message;
  if (result.codes.has('access_unavailable'))
    return '권한 설정을 확인할 수 없어 복원을 중단했습니다. 잠시 후 휴지통을 새로 고쳐 다시 시도해 주세요.';
  if (result.codes.has('forbidden'))
    return '권한이 바뀌어 복원을 중단했습니다. 연결 상태를 확인해 주세요.';
  if (result.codes.has('conflict'))
    return '다른 변경이 있어 일부를 복원하지 못했습니다. 휴지통을 새로 고친 뒤 다시 골라 주세요.';
  return result.failed || result.notAttempted
    ? '휴지통을 새로 고쳐 확인해 주세요.'
    : '';
}

export type DocumentTrashModel = {
  page: TrashPage | null;
  loading: boolean;
  error: string;
  message: string;
  pending: { target: TrashTarget; restore: boolean } | null;
  busy: boolean;
  choose: (target: TrashTarget, restore?: boolean) => void;
  cancel: () => void;
  confirm: () => Promise<void>;
  /** 고른 항목을 읽었던 기준 판본으로 복원합니다. */
  restoreMany: (
    targets: readonly TrashItem[],
  ) => Promise<RestoreOutcome | null>;
  refresh: () => void;
};

/** 휴지통 조회와 명시 변경을 관리하고 연결 변경 이후의 늦은 결과는 버립니다. */
export function useDocumentTrash(
  scope: TrashScope | null,
  onChanged?: () => void,
  showItems: boolean = false,
): DocumentTrashModel {
  const { cache, snapshot } = useReadQueries();
  const active = useWorkspaceActivity();
  const queryScope = JSON.stringify([
    scope,
    cache.identity,
    snapshot.generation,
  ]);
  // 같은 공간으로 돌아와도 떠나기 전 쓰기의 다음 묶음을 다시 시작하지 않습니다.
  const scopeKey = useMemo((): symbol => Symbol(queryScope), [queryScope]);
  const current = useRef(scopeKey);
  const mounted = useRef(true);
  const running = useRef<symbol | null>(null);
  const shown = useRef(active);
  const [busyScope, setBusyScope] = useState<symbol | null>(null);
  const [feedback, setFeedback] = useState<{
    scopeKey: symbol;
    text: string;
  } | null>(null);
  const busy = busyScope === scopeKey;
  const [pending, setPending] = useState<{
    target: TrashTarget;
    restore: boolean;
    scopeKey: symbol;
  } | null>(null);
  useLayoutEffect((): (() => void) => {
    current.current = scopeKey;
    mounted.current = true;
    return (): void => {
      mounted.current = false;
    };
  }, [scopeKey]);
  useLayoutEffect((): void => {
    shown.current = active;
  }, [active]);
  const query = useQuery({
    queryKey: cache.key('document-trash', queryScope),
    enabled: showItems && active && scope !== null && !snapshot.failure,
    queryFn: async (): Promise<TrashPage> => {
      if (!scope) throw new Error('작업 공간을 선택해 주세요.');
      return readDocumentTrash(scope);
    },
  });
  const shownPending =
    pending?.scopeKey === scopeKey && !snapshot.failure ? pending : null;
  /** 기존 확인 대상의 기준을 바꾸지 않고 한 번만 처리합니다. */
  async function confirm(): Promise<void> {
    if (!scope || !shownPending || running.current === scopeKey) return;
    running.current = scopeKey;
    setBusyScope(scopeKey);
    setFeedback(null);
    const startedScope = scopeKey;
    try {
      const warnings = await changeDocumentTrash(
        scope,
        shownPending.target,
        shownPending.restore,
      );
      if (!mounted.current || current.current !== startedScope) return;
      setPending(null);
      setFeedback({
        scopeKey,
        text: warnings
          ? '처리는 완료됐지만 임시 파일 정리 문제가 있습니다.'
          : shownPending.restore
            ? '복원했습니다.'
            : '',
      });
      // 기존 읽기 무효화 경로를 사용하며 다른 화면의 편집 초안은 유지합니다.
      cache.invalidate();
      onChanged?.();
      // 보이는 화면은 위 무효화가 다시 읽기 시작한 결과를 함께 쓰고, 떠난 화면은 변경 전에 시작한 조회를 버리고 다시 읽습니다.
      if (showItems) void query.refetch({ cancelRefetch: !shown.current });
    } catch (error) {
      if (!mounted.current || current.current !== startedScope) return;
      if (
        error instanceof ReadQueryError &&
        invalidatesReadScope(error.failure)
      )
        cache.deny(error.failure);
      const code = error instanceof ReadQueryError ? error.failure.code : '';
      setFeedback({
        scopeKey,
        text:
          code === 'conflict'
            ? '다른 변경이 있습니다. 목록을 새로 고친 뒤 삭제 또는 복원을 다시 선택해 주세요.'
            : code === 'outcome_unknown'
              ? '처리 결과를 확인하지 못했습니다. 다시 실행하기 전에 목록과 휴지통을 새로 고쳐 확인해 주세요.'
              : error instanceof Error
                ? error.message
                : '처리하지 못했습니다. 목록을 다시 확인해 주세요.',
      });
      setPending(null);
    } finally {
      if (running.current === startedScope) running.current = null;
      if (mounted.current)
        setBusyScope((value: symbol | null): symbol | null =>
          value === startedScope ? null : value,
        );
    }
  }
  /** 한 번의 선택을 요청 한도에 맞게 나누고, 이전 공간의 결과는 표시하지 않습니다. */
  async function restoreMany(
    targets: readonly TrashItem[],
  ): Promise<RestoreOutcome | null> {
    if (
      !scope ||
      snapshot.failure ||
      running.current === scopeKey ||
      targets.length === 0
    )
      return null;
    running.current = scopeKey;
    setBusyScope(scopeKey);
    setFeedback(null);
    const startedScope = scopeKey;
    const isCurrent = (): boolean =>
      mounted.current &&
      current.current === startedScope &&
      cache.getSnapshot().generation === snapshot.generation;
    try {
      const result = await restoreTrashItems(scope, targets, isCurrent);
      if (!isCurrent()) {
        if (
          cache.getSnapshot().generation === snapshot.generation &&
          (result.restored || result.unknown)
        )
          cache.invalidate();
        return null;
      }
      if (result.interruption && invalidatesReadScope(result.interruption)) {
        cache.deny(result.interruption);
      } else if (result.restored || result.unknown) {
        cache.invalidate();
        if (result.restored) onChanged?.();
      }
      return {
        restored: result.restored,
        failed: result.failed,
        unknown: result.unknown,
        notAttempted: result.notAttempted,
        warnings: result.warnings,
        message: restoreMessage(result),
      };
    } finally {
      if (running.current === startedScope) running.current = null;
      if (mounted.current)
        setBusyScope((value: symbol | null): symbol | null =>
          value === startedScope ? null : value,
        );
    }
  }
  return {
    page: snapshot.failure ? null : (query.data ?? null),
    loading: query.isFetching,
    error:
      snapshot.failure?.message ??
      (query.error instanceof Error ? query.error.message : ''),
    message:
      snapshot.failure || feedback?.scopeKey !== scopeKey ? '' : feedback.text,
    pending: shownPending,
    busy,
    choose: (target: TrashTarget, restore: boolean = false): void => {
      if (scope && !busy && !snapshot.failure) {
        setFeedback(null);
        setPending({ target, restore, scopeKey });
      }
    },
    cancel: (): void => {
      if (running.current !== scopeKey) setPending(null);
    },
    confirm,
    restoreMany,
    refresh: (): void => {
      if (snapshot.failure) cache.clear();
      else void query.refetch();
      onChanged?.();
    },
  };
}
