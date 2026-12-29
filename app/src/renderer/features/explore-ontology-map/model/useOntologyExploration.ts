import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { useReadQueries } from '@renderer/shared/lib/readQueries';
import type { QueryCacheNotifyEvent } from '@tanstack/react-query';
import type {
  OntologyMapConcept,
  OntologySearchPage,
} from '@contracts/ontologyExploration.contract';
import { searchOntology } from '../api/ontologyExploration.api';
import {
  OntologyQueryError,
  ontologySearchOptions,
  queryOntologyNeighbors,
} from '../api/ontologyExploration.queries';
import {
  invalidatesScope,
  readOntologyScope,
  validateOntologyScope,
} from '../api/ontologyScope.api';
import { graphFromSeeds } from './explorationGraph';
import {
  applyExplorationSeed,
  explorationSeedFromPage,
  explorationSeedIsStale,
  rowKey,
} from './explorationSeeds';
import type {
  ExplorationSeed,
  OntologyCanvasGraph,
  OntologyFailure,
  OntologyScope,
} from './ontologyMap.types';

export type OntologyExplorationModel = {
  scope: OntologyScope | null;
  page: OntologySearchPage | null;
  searching: boolean;
  error: OntologyFailure | null;
  seeds: ExplorationSeed[];
  busy: string[];
  graph: OntologyCanvasGraph;
  searchMore: () => void;
  refreshSearch: () => void;
  reload: () => void;
  add: (concept: OntologyMapConcept) => Promise<boolean>;
  move: (concept: OntologyMapConcept, fromKey: string) => Promise<boolean>;
  more: (seed: ExplorationSeed) => void;
  expand: () => void;
  refresh: (seed: ExplorationSeed) => void;
  remove: (key: string) => void;
  clear: () => void;
};

/** 검색은 개념과 문서를 함께 읽습니다(시안 OE-06). 검색·관계 요청 수명을 나누고 권한 변경에는 보관된 지도까지 즉시 지웁니다. */
export function useOntologyExploration(
  text: string,
  active: boolean,
  documentFilter: string | null,
): OntologyExplorationModel {
  const client = useQueryClient();
  const { cache: workspaceCache } = useReadQueries();
  const [scope, setScope] = useState<OntologyScope | null>(null);
  const [currentIndex, setCurrentIndex] = useState<string | null>(null);
  const [seeds, setSeeds] = useState<ExplorationSeed[]>([]);
  const [error, setError] = useState<OntologyFailure | null>(null);
  const criteria = JSON.stringify([text, documentFilter]);
  const [errorCriteria, setErrorCriteria] = useState(criteria);
  // 새 검색의 첫 렌더에 이전 검색·관계 오류를 섞지 않습니다.
  if (errorCriteria !== criteria) {
    setErrorCriteria(criteria);
    setError(null);
  }
  const [busy, setBusy] = useState<string[]>([]);
  const alive = useRef(true);
  const epoch = useRef(0);
  const loading = useRef(new Set<string>());
  const documentBasis = useRef(new Map<string, string>());
  const movementGeneration = useRef(0);
  const seedGeneration = useRef(new Map<string, number>());
  const wasActive = useRef(active);
  const search = useInfiniteQuery({
    ...ontologySearchOptions(
      scope,
      {
        text,
        kind: documentFilter ? 'concept' : text ? 'all' : 'document',
        ...(documentFilter ? { document: documentFilter } : {}),
        limit: !text && !documentFilter ? 5 : 20,
      },
      setCurrentIndex,
    ),
    enabled: Boolean(scope && active),
  });
  const pages = search.data?.pages;
  // 최신 서버 관측을 별도로 유지해 과거 검색 캐시가 시작점의 stale 표시를 되돌리지 않습니다.
  const visibleSeeds = useMemo(
    (): ExplorationSeed[] =>
      seeds.map((seed: ExplorationSeed): ExplorationSeed =>
        explorationSeedIsStale(seed, currentIndex)
          ? { ...seed, stale: true }
          : seed,
      ),
    [seeds, currentIndex],
  );
  const page = useMemo((): OntologySearchPage | null => {
    const last = pages?.at(-1);
    return last && pages
      ? {
          ...last,
          items: pages.flatMap(
            (item: OntologySearchPage): OntologySearchPage['items'] =>
              item.items,
          ),
        }
      : null;
  }, [pages]);
  const graph = useMemo(
    (): OntologyCanvasGraph => graphFromSeeds(seeds),
    [seeds],
  );

  /** 진행 중인 개념을 바꾼 직후 같은 목록을 화면에 알립니다. */
  const changeLoading = useCallback(
    (change: (keys: Set<string>) => void): void => {
      change(loading.current);
      setBusy([...loading.current]);
    },
    [],
  );
  /** 이전 범위의 응답·지도·검색을 모두 버리고 새 요청 번호를 돌려줍니다. */
  const clearScope = useCallback(
    (failure: OntologyFailure | null): number => {
      const request = ++epoch.current;
      client.clear();
      documentBasis.current.clear();
      seedGeneration.current.clear();
      changeLoading((keys: Set<string>): void => keys.clear());
      setScope(null);
      setCurrentIndex(null);
      setSeeds([]);
      setError(failure);
      return request;
    },
    [client, changeLoading],
  );
  /** 오류가 권한 경계를 바꾸지 않으면 이미 읽은 지도는 보존합니다. */
  const fail = useCallback(
    (failure: OntologyFailure): void => {
      if (invalidatesScope(failure)) clearScope(failure);
      else setError(failure);
    },
    [clearScope],
  );
  /** 현재 연결을 다시 읽는 동작은 저장이나 자동 재분석을 실행하지 않습니다. */
  function reload(): void {
    readScope(clearScope(null));
  }
  function readScope(request: number): void {
    void readOntologyScope().then(
      (result: Awaited<ReturnType<typeof readOntologyScope>>): void => {
        if (!alive.current || request !== epoch.current) return;
        if (result.ok) setScope(result.data);
        else setError(result.error);
      },
    );
  }
  const start = useEffectEvent((): void => {
    epoch.current += 1;
    readScope(epoch.current);
  });
  useEffect((): (() => void) => {
    alive.current = true;
    start();
    return (): void => {
      alive.current = false;
      epoch.current += 1;
    };
  }, []);

  /** 검색·관계 중 어느 쪽이든 권한 오류가 나면 외부 조회 저장소의 알림에서 함께 폐기합니다. */
  useEffect(
    (): (() => void) =>
      client.getQueryCache().subscribe((event: QueryCacheNotifyEvent): void => {
        const failure = event.query.state.error;
        if (
          event.type === 'updated' &&
          event.action.type === 'error' &&
          failure instanceof OntologyQueryError &&
          invalidatesScope(failure.failure)
        )
          workspaceCache.deny(failure.failure);
      }),
    [client, workspaceCache],
  );
  useEffect(
    (): (() => void) =>
      workspaceCache.subscribe((): void => {
        const failure = workspaceCache.getSnapshot().failure;
        if (failure) clearScope(failure);
      }),
    [workspaceCache, clearScope],
  );

  // 연결 전환은 즉시, 보관 화면의 재진입은 서버 범위를 재확인합니다.
  const checkScope = useEffectEvent((): void => {
    if (!scope) return;
    const basis = epoch.current;
    void validateOntologyScope(scope).then(
      (result: Awaited<ReturnType<typeof validateOntologyScope>>): void => {
        if (!alive.current || basis !== epoch.current) return;
        if (!result.ok) {
          if (invalidatesScope(result.error)) clearScope(result.error);
          return;
        }
        if (active) {
          // 복귀·포커스에서는 짧은 TTL 안이라도 서버 상태를 다시 확인합니다.
          void client.invalidateQueries({ refetchType: 'none' });
          void search.refetch({ cancelRefetch: false });
        }
      },
    );
  });
  useEffect((): (() => void) => {
    const check = (): void => checkScope();
    const changed = (): void => {
      clearScope({
        code: 'scope_changed',
        message: '연결 범위가 변경되었습니다. 다시 불러와 주세요.',
      });
    };
    window.addEventListener('wiki-connection-changed', changed);
    window.addEventListener('focus', check);
    return (): void => {
      window.removeEventListener('wiki-connection-changed', changed);
      window.removeEventListener('focus', check);
    };
  }, [clearScope]);
  useEffect((): void => {
    if (active && !wasActive.current) checkScope();
    wasActive.current = active;
  }, [active]);

  /** 한 시작점의 다음 페이지는 판본·cursor를 고정하고 중복 요청을 차단합니다. */
  async function readSeed(
    concept: OntologyMapConcept,
    previous: ExplorationSeed | null,
    movement: { fromKey: string; request: number } | null = null,
    searchIndex: string | null = currentIndex,
    widen: boolean = false,
  ): Promise<boolean> {
    if (!scope || !concept.ref.state_revision) return false;
    const key = rowKey(concept);
    if (loading.current.has(key)) return false;
    const basis = epoch.current;
    const revision = concept.ref.state_revision;
    documentBasis.current.set(concept.document, revision);
    const seedRequest = (seedGeneration.current.get(key) ?? 0) + 1;
    seedGeneration.current.set(key, seedRequest);
    changeLoading((keys: Set<string>): void => void keys.add(key));
    setError(null);
    const result = await queryOntologyNeighbors(client, scope, {
      document: concept.document,
      entity_id: concept.entity_id,
      expected_state_revision: concept.ref.state_revision,
      ...(widen
        ? { depth: 2, limit: 50 }
        : { cursor: previous?.cursor ?? null, limit: 20 }),
    });
    if (
      !alive.current ||
      basis !== epoch.current ||
      seedGeneration.current.get(key) !== seedRequest
    )
      return false;
    changeLoading((keys: Set<string>): void => void keys.delete(key));
    if (
      documentBasis.current.get(concept.document) !== revision ||
      (movement && movement.request !== movementGeneration.current)
    )
      return false;
    if (!result.ok) {
      fail(result.error);
      if (result.error.code === 'catalog_changed')
        setSeeds((items: ExplorationSeed[]): ExplorationSeed[] =>
          items.map((seed: ExplorationSeed): ExplorationSeed =>
            seed.concept.document === concept.document
              ? { ...seed, stale: true }
              : seed,
          ),
        );
      return false;
    }
    const page = result.data;
    if (
      page.document.document !== concept.document ||
      page.document.state_revision !== revision ||
      page.entity_id !== concept.entity_id ||
      (page.depth ?? 1) !== (widen ? 2 : 1) ||
      page.concepts.some(
        (row: OntologyMapConcept): boolean =>
          row.document !== concept.document ||
          row.ref.state_revision !== revision,
      )
    ) {
      setError({
        code: 'response_invalid',
        message: '개념과 같은 판본의 연결을 확인하지 못했습니다.',
      });
      return false;
    }
    const next = explorationSeedFromPage(
      concept,
      result.data,
      previous,
      searchIndex,
    );
    if (!next) {
      setError({
        code: 'concept_missing',
        message: '선택한 개념을 현재 판본에서 확인할 수 없습니다.',
      });
      return false;
    }
    setSeeds((items: ExplorationSeed[]): ExplorationSeed[] =>
      applyExplorationSeed(
        items,
        next,
        movement?.fromKey ?? (previous ? key : null),
      ),
    );
    return true;
  }
  async function add(concept: OntologyMapConcept): Promise<boolean> {
    movementGeneration.current += 1;
    const key = rowKey(concept);
    const previous = visibleSeeds.find(
      (seed: ExplorationSeed): boolean => rowKey(seed.concept) === key,
    );
    if (
      previous &&
      previous.concept.ref.state_revision === concept.ref.state_revision &&
      !previous.stale
    )
      return true;
    return readSeed(concept, null);
  }
  /** 더블클릭은 주제를 늘리지 않고 현재 주제의 직접 관계로 중심을 옮깁니다. */
  async function move(
    concept: OntologyMapConcept,
    fromKey: string,
  ): Promise<boolean> {
    const request = ++movementGeneration.current;
    const key = rowKey(concept);
    const existing = visibleSeeds.find(
      (seed: ExplorationSeed): boolean => rowKey(seed.concept) === key,
    );
    if (existing) return !existing.stale ? true : readSeed(concept, null);
    if (
      !visibleSeeds.some(
        (seed: ExplorationSeed): boolean => rowKey(seed.concept) === fromKey,
      )
    )
      return false;
    return readSeed(concept, null, { fromKey, request });
  }
  /** 사용자가 범위를 넓힐 때만 같은 판본의 두 단계 연결을 읽습니다. */
  function expand(): void {
    for (const seed of visibleSeeds) {
      if (seed.stale || seed.expansion || !active) continue;
      void readSeed(seed.concept, seed, null, seed.indexRevision, true);
    }
  }
  function more(seed: ExplorationSeed): void {
    if (seed.cursor && !seed.stale) void readSeed(seed.concept, seed);
  }
  /** 최신 문서 참조를 명시적으로 다시 읽으며 사라진 ID를 이름으로 대체하지 않습니다. */
  function refresh(seed: ExplorationSeed): void {
    movementGeneration.current += 1;
    if (!scope) return;
    const basis = epoch.current;
    const key = rowKey(seed.concept);
    const refreshGeneration = seedGeneration.current.get(key) ?? 0;
    void searchOntology(scope, {
      document: seed.concept.document,
      kind: 'document',
      limit: 1,
    }).then((result: Awaited<ReturnType<typeof searchOntology>>): void => {
      if (
        !alive.current ||
        basis !== epoch.current ||
        (seedGeneration.current.get(key) ?? 0) !== refreshGeneration
      )
        return;
      if (!result.ok) {
        fail(result.error);
        return;
      }
      const item = result.data.items.find(
        (row: (typeof result.data.items)[number]): boolean =>
          row.kind === 'document' && row.ref.document === seed.concept.document,
      );
      if (!item || item.kind !== 'document' || !item.ref.state_revision) {
        setError({
          code: 'concept_missing',
          message: '현재 문서의 탐색 기준을 확인하지 못했습니다.',
        });
        return;
      }
      // 같은 문서의 과거 판본 페이지를 새 판본과 섞지 않습니다.
      setCurrentIndex(result.data.index_revision);
      void readSeed(
        { ...seed.concept, ref: item.ref },
        null,
        null,
        result.data.index_revision,
      );
    });
  }
  /** 아직 지도에 나타나지 않은 추가 요청도 무효화해 늦은 응답이 지도를 다시 열지 않게 합니다. */
  function clear(): void {
    movementGeneration.current += 1;
    for (const [key, generation] of seedGeneration.current)
      seedGeneration.current.set(key, generation + 1);
    changeLoading((keys: Set<string>): void => keys.clear());
    setSeeds([]);
  }
  function remove(key: string): void {
    movementGeneration.current += 1;
    seedGeneration.current.set(key, (seedGeneration.current.get(key) ?? 0) + 1);
    changeLoading((keys: Set<string>): void => void keys.delete(key));
    setSeeds((items: ExplorationSeed[]): ExplorationSeed[] =>
      items.filter(
        (seed: ExplorationSeed): boolean => rowKey(seed.concept) !== key,
      ),
    );
  }
  return {
    scope,
    page,
    searching: search.isFetching || Boolean(!scope && !error),
    error:
      search.error instanceof OntologyQueryError ? search.error.failure : error,
    seeds: visibleSeeds,
    busy,
    graph,
    searchMore: (): void => {
      if (active && scope && search.hasNextPage && !search.isFetching)
        void search.fetchNextPage({ cancelRefetch: false });
    },
    refreshSearch: (): void => {
      if (active && scope) {
        void client.invalidateQueries({ refetchType: 'none' });
        void search.refetch({ cancelRefetch: false });
      }
    },
    reload,
    add,
    move,
    expand,
    more,
    refresh,
    remove,
    clear,
  };
}
