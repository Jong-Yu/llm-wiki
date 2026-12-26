import { useCallback, useEffect, useRef, useState } from 'react';
import { useWorkspaceActivity } from '@renderer/shared/lib/workspaceActivity';
import { notifyReadChange } from '@renderer/shared/lib/readQueries';
import {
  readSourceAnalysisIndex,
  sourceAnalysisKey,
} from '../api/sourceAnalysis.api';
import type {
  SourceAnalysisStarter,
  LibrarySourceItem,
  LibraryScope,
} from './documentLibrary.types';
import type {
  SourceAnalysis,
  SourceAnalysisIndex,
  SourceAnalysisKind,
} from '../api/sourceAnalysis.api';

/** 행에 표시할 상태입니다. unknown은 작업 목록을 모두 읽지 못해 "분석 전"을 단정할 수 없는 경우입니다. */
export type SourceAnalysisView = {
  kind: SourceAnalysisKind | 'unknown';
  jobId: string | null;
  label?: string;
  pageCount?: number;
  progressPath: string | null;
};
type SourceAnalysisModel = {
  viewOf: (item: LibrarySourceItem) => SourceAnalysisView;
  start: (item: LibrarySourceItem) => Promise<void>;
  message: string | null;
};

const pollMs = 4000;

/**
 * 원본 판본별 분석 상태를 서버 작업 목록에서 읽고, "분석 시작"으로 변환→접수→AI 추출을 바로 시작합니다.
 * 같은 판본의 작업이 이미 있으면(서버 기준 재확인) 새로 시작하지 않고 그 작업을 보여 줍니다.
 */
export function useSourceAnalysis(
  scope: LibraryScope | null,
  items: readonly LibrarySourceItem[],
  starter: SourceAnalysisStarter,
): SourceAnalysisModel {
  const connectionId = scope?.connectionId ?? null;
  const accessRevision = scope?.accessRevision ?? scope?.policyRevision;
  const active = useWorkspaceActivity();
  const [index, setIndex] = useState<SourceAnalysisIndex | null>(null);
  const [starting, setStarting] = useState<ReadonlySet<string>>(new Set());
  const [message, setMessage] = useState<string | null>(null);
  const [inFlight, setInFlight] = useState(false);
  const scopeGeneration = useRef(0);
  const pending = useRef<number | null>(null);
  const indexFingerprint = useRef<string | null>(null);
  const itemsRef = useRef(items);
  useEffect((): void => {
    itemsRef.current = items;
  }, [items]);
  const load = useCallback(async (): Promise<void> => {
    // 여러 페이지 조회가 주기보다 오래 걸려도 같은 목록 요청을 겹쳐 보내지 않습니다.
    if (!scope || !connectionId || pending.current !== null) return;
    // 주기 조회는 같은 범위에서 진행 중인 분석 시작을 무효화하지 않습니다.
    const request = scopeGeneration.current;
    pending.current = request;
    try {
      const next = await readSourceAnalysisIndex(connectionId, scope);
      if (request !== scopeGeneration.current) return;
      const fingerprint = JSON.stringify([next.complete, [...next.bySource]]);
      if (
        indexFingerprint.current !== null &&
        indexFingerprint.current !== fingerprint
      )
        notifyReadChange();
      indexFingerprint.current = fingerprint;
      setIndex(next);
      setInFlight(
        itemsRef.current.some((item: LibrarySourceItem): boolean =>
          starter.inFlight(item, scope),
        ),
      );
    } catch {
      // 상태를 읽지 못해도 목록은 그대로 두고 이전에 읽은 상태를 유지합니다.
    } finally {
      if (pending.current === request) pending.current = null;
    }
  }, [connectionId, scope, starter]);
  useEffect((): (() => void) => {
    scopeGeneration.current += 1;
    pending.current = null;
    const reset = (): void => {
      setIndex(null);
      setStarting(new Set());
      setInFlight(false);
      indexFingerprint.current = null;
      setMessage(null);
    };
    const changed = (): void => {
      scopeGeneration.current += 1;
      pending.current = null;
      reset();
    };
    // 연결·공간이 바뀌면 이전 범위의 상태를 먼저 숨깁니다.
    queueMicrotask(reset);
    window.addEventListener('wiki-connection-changed', changed);
    return (): void => {
      scopeGeneration.current += 1;
      pending.current = null;
      window.removeEventListener('wiki-connection-changed', changed);
    };
  }, [
    connectionId,
    scope?.userId,
    scope?.tenant,
    scope?.profileId,
    accessRevision,
    scope?.domain,
    scope?.viewpoint,
  ]);
  const hasItems = items.length > 0;
  useEffect((): void => {
    if (!active || !connectionId || !hasItems) return;
    const request = scopeGeneration.current;
    queueMicrotask((): void => {
      if (request === scopeGeneration.current) void load();
    });
  }, [active, connectionId, hasItems, load]);
  const polling =
    active &&
    !!connectionId &&
    (starting.size > 0 ||
      inFlight ||
      [...(index?.bySource.values() ?? [])].some(
        (entry: SourceAnalysis): boolean =>
          entry.kind === 'running' || entry.kind === 'pending',
      ));
  useEffect((): (() => void) | undefined => {
    if (!polling) return;
    const timer = window.setInterval((): void => {
      void load();
    }, pollMs);
    return (): void => window.clearInterval(timer);
  }, [polling, load]);

  const start = async (item: LibrarySourceItem): Promise<void> => {
    if (!connectionId || !scope) return;
    const key = sourceAnalysisKey(item.sourceId, item.sourceVersion);
    if (starting.has(key) || (!!scope && starter.inFlight(item, scope))) return;
    setMessage(null);
    setStarting((current: ReadonlySet<string>): ReadonlySet<string> =>
      new Set(current).add(key),
    );
    const request = scopeGeneration.current;
    try {
      // 목록이 오래됐을 수 있어 시작 직전에 서버 작업을 다시 읽고 중복 접수를 막습니다.
      const fresh = await readSourceAnalysisIndex(connectionId, scope);
      if (request !== scopeGeneration.current) return;
      if (fresh.bySource.has(key)) {
        setIndex(fresh);
        setMessage(
          '이 버전은 이미 분석 작업이 있어 새로 시작하지 않았습니다. 작업 보기에서 확인해 주세요.',
        );
        return;
      }
      if (!fresh.complete) {
        setMessage(
          '분석 작업 목록을 모두 확인하지 못해 시작하지 않았습니다. 잠시 뒤 다시 시도해 주세요.',
        );
        return;
      }
      const result = await starter.start(item, scope);
      if (request !== scopeGeneration.current) return;
      if (!result.ok) setMessage(result.message);
    } catch {
      if (request !== scopeGeneration.current) return;
      setMessage(
        '분석을 시작한 결과를 확인하지 못했습니다. 작업 보기에서 상태를 확인해 주세요.',
      );
    } finally {
      if (request === scopeGeneration.current) {
        setStarting((current: ReadonlySet<string>): ReadonlySet<string> => {
          const next = new Set(current);
          next.delete(key);
          return next;
        });
        void load();
      }
    }
  };

  const viewOf = (item: LibrarySourceItem): SourceAnalysisView => {
    const key = sourceAnalysisKey(item.sourceId, item.sourceVersion);
    const entry = index?.bySource.get(key);
    const localPath = scope
      ? (starter.progressPath?.(item, scope) ?? null)
      : null;
    const progressPath = entry?.progressPath ?? localPath;
    const local = scope ? starter.status?.(item, scope) : null;
    if (
      local &&
      localPath &&
      (!entry?.progressPath || entry.progressPath === localPath)
    )
      return {
        ...local,
        pageCount: entry?.pageCount,
        jobId: entry?.jobId ?? null,
        progressPath: localPath,
      };
    if (
      starting.has(key) ||
      (!!scope &&
        starter.inFlight(item, scope) &&
        (!entry?.progressPath || entry.progressPath === localPath))
    )
      return { kind: 'running', jobId: entry?.jobId ?? null, progressPath };
    if (entry)
      return {
        kind: entry.kind,
        label: entry.label,
        pageCount: entry.pageCount,
        jobId: entry.jobId || null,
        progressPath,
      };
    return {
      kind: progressPath ? 'attention' : index?.complete ? 'none' : 'unknown',
      jobId: null,
      progressPath,
    };
  };
  return { viewOf, start, message };
}
