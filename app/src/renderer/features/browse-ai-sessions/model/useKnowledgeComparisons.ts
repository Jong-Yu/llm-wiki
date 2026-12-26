import {
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from 'react';
import type {
  KnowledgeComparisonItem,
  KnowledgeComparisonDetail,
  KnowledgeComparisonLocal,
} from '@contracts/knowledgeComparisons.contract';
import { useWorkspaceActivity } from '@renderer/shared/lib/workspaceActivity';
import {
  listComparisons,
  readComparison,
  restartComparison,
  stopComparison,
} from '../api/knowledgeComparisons.api';
import { readSessionScope, SessionScopeError } from '../api/aiSessions.api';

type ComparisonState = {
  items: KnowledgeComparisonItem[];
  selectedId: string | null;
  detail: KnowledgeComparisonDetail | null;
  local: KnowledgeComparisonLocal | null;
  incomplete: boolean;
  busy: boolean;
  error: string | null;
  reload: () => void;
  select: (id: string) => void;
  restart: () => Promise<void>;
  stop: () => Promise<void>;
};

/** 이전 실행을 선택한 상태는 유지하며 실제 새 결과를 별도 선택할 수 있게 합니다. */
export function useKnowledgeComparisons(
  jobId: string | null,
  documentPath: string | null,
  initialComparisonId?: string | null,
  watch: boolean = false,
): ComparisonState {
  const active = useWorkspaceActivity();
  const [items, setItems] = useState<KnowledgeComparisonItem[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(
    initialComparisonId ?? null,
  );
  const [detail, setDetail] = useState<KnowledgeComparisonDetail | null>(null);
  const [local, setLocal] = useState<KnowledgeComparisonLocal | null>(null);
  const [incomplete, setIncomplete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [operationError, setOperationError] = useState<string | null>(null);
  const selected = useRef(initialComparisonId ?? null);
  const generation = useRef(0);
  const pending = useRef<'poll' | 'read' | null>(null);
  // 화면 전환은 조회만 무효화합니다. 실행 요청은 대상과 연결이 유지되는 동안 계속 추적합니다.
  const operation = useRef<{ refresh: boolean } | null>(null);
  useEffect((): (() => void) => {
    return (): void => {
      operation.current = null;
    };
  }, [jobId, documentPath]);
  const read = useCallback(
    async (quiet: boolean = false): Promise<void> => {
      // 사용자가 요청한 조회는 진행 중인 자동 조회를 대체합니다.
      if (
        !active ||
        operation.current ||
        pending.current === 'read' ||
        (quiet && pending.current)
      )
        return;
      const serial = ++generation.current;
      pending.current = quiet ? 'poll' : 'read';
      if (!quiet) setBusy(true);
      try {
        const scope = await readSessionScope();
        const page = await listComparisons({
          ...scope,
          jobId,
          document: documentPath,
          cursor: null,
        });
        if (serial !== generation.current) return;
        const id = selected.current ?? page.latestId;
        const result = id
          ? await readComparison({ ...scope, comparisonId: id })
          : null;
        if (serial !== generation.current) return;
        setItems(page.items);
        setIncomplete(page.incomplete);
        selected.current = id;
        setSelectedId(id);
        setDetail(result?.comparison ?? null);
        setLocal(result?.local ?? null);
        setError(null);
      } catch (cause: unknown) {
        if (serial !== generation.current) return;
        if (cause instanceof SessionScopeError) {
          setOperationError(null);
          setItems([]);
          setDetail(null);
          setLocal(null);
        }
        setError(
          cause instanceof Error
            ? cause.message
            : '기존 지식 대조를 읽지 못했습니다.',
        );
      } finally {
        if (serial === generation.current) {
          pending.current = null;
          setBusy(false);
        }
      }
    },
    [active, jobId, documentPath],
  );
  useEffect((): (() => void) => {
    generation.current += 1;
    pending.current = null;
    if (operation.current) operation.current.refresh = active;
    const serial = generation.current;
    queueMicrotask((): void => {
      if (serial === generation.current) void read();
    });
    const changed = (): void => {
      generation.current += 1;
      pending.current = null;
      operation.current = null;
      setOperationError(null);
      selected.current = null;
      setSelectedId(null);
      setItems([]);
      setDetail(null);
      setLocal(null);
      setBusy(false);
      setError('연결이 변경되었습니다. 현재 작업 공간에서 다시 확인해 주세요.');
    };
    window.addEventListener('wiki-connection-changed', changed);
    return (): void => {
      generation.current += 1;
      pending.current = null;
      window.removeEventListener('wiki-connection-changed', changed);
    };
  }, [active, read]);
  const poll = useEffectEvent((): void => {
    void read(true);
  });
  useEffect((): (() => void) | undefined => {
    if (!active) return;
    // 짧은 후속 실행이 두 조회 사이에 끝나도 마지막 보관 결과를 한 번 더 읽습니다.
    let alive = true;
    queueMicrotask((): void => {
      if (alive) poll();
    });
    if (
      !watch &&
      detail?.status !== 'running' &&
      local?.status !== 'running' &&
      local?.status !== 'stopping' &&
      local?.status !== 'unconfirmed'
    )
      return (): void => {
        alive = false;
      };
    const timer = window.setInterval((): void => poll(), 2000);
    return (): void => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [active, detail?.status, local?.status, watch]);
  /** 조회·시작·중단 요청이 선택 전환과 섞이지 않도록 대상과 판본을 고정합니다. */
  async function act(kind: 'restart' | 'stop'): Promise<void> {
    if (!active || !detail || pending.current === 'read' || operation.current)
      return;
    generation.current += 1;
    pending.current = null;
    const owner = { refresh: false };
    operation.current = owner;
    setBusy(true);
    setError(null);
    setOperationError(null);
    try {
      const scope = await readSessionScope();
      if (operation.current !== owner) return;
      const request = { ...scope, comparisonId: detail.record.id };
      const result =
        kind === 'restart'
          ? await restartComparison({
              ...request,
              expectedRevision: detail.revision,
            })
          : await stopComparison(request);
      if (operation.current !== owner) return;
      setDetail(result.comparison);
      setLocal(result.local);
    } catch (cause: unknown) {
      if (operation.current === owner) {
        if (cause instanceof SessionScopeError) {
          owner.refresh = false;
          setItems([]);
          setDetail(null);
          setLocal(null);
        }
        setOperationError(
          cause instanceof Error
            ? cause.message
            : '대조 요청 결과를 확인하지 못했습니다.',
        );
      }
    } finally {
      if (operation.current === owner) {
        operation.current = null;
        setBusy(false);
        // 복귀 시 건너뛴 조회만 다시 하며 실행 오류는 명시적으로 확인할 때까지 유지합니다.
        if (owner.refresh) void read();
      }
    }
  }
  return {
    items,
    selectedId,
    detail,
    local,
    incomplete,
    busy,
    error: error ?? operationError,
    reload: (): void => {
      setOperationError(null);
      void read();
    },
    select: (id: string): void => {
      if (!active || pending.current === 'read' || operation.current) return;
      setOperationError(null);
      selected.current = id;
      setSelectedId(id);
      setDetail(null);
      setLocal(null);
      void read();
    },
    restart: (): Promise<void> => act('restart'),
    stop: (): Promise<void> => act('stop'),
  };
}
