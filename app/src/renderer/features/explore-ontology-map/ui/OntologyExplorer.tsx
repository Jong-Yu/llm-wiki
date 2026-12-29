import { useEffect, useMemo, useRef, useState } from 'react';
import type { JSX } from 'react';
import { Link, useLocation } from 'react-router';
import type {
  OntologyMapConcept,
  OntologyMapEdge,
  OntologyMapSourceAnchor,
} from '@contracts/ontologyExploration.contract';
import { documentDisplayName } from '@renderer/domains/documents';
import { useWorkspaceActivity } from '@renderer/shared/lib/workspaceActivity';
import { Icon } from '@renderer/shared/ui/Icon';
import { HeaderActions } from '@renderer/shared/lib/headerActions';
import {
  ontologyViewTitleKey,
  useRouteTitle,
} from '@renderer/shared/lib/routeTitle';
import { documentEvidenceLink } from '@renderer/shared/lib/documentEvidence';
import { useExplorationDetail } from '../model/useExplorationDetail';
import { buildOntologyGraph } from '../model/buildOntologyGraph';
import {
  explorationEndpointKey,
  matchesExplorationProjection as matchesProjection,
  resolveExplorationAnchor,
  useOntologyExploration,
} from '../model/useOntologyExploration';
import type { ExplorationSeed } from '../model/useOntologyExploration';
import type {
  MapAssertion,
  MapConcept,
  MapEdge,
  OntologyGraph,
} from '../model/ontologyMap.types';
import { OntologyGraphCanvas } from './OntologyGraphCanvas';
import type { OntologyGraphView } from './OntologyGraphCanvas';
import { OntologySearchPanel } from './OntologySearchPanel';
import { OntologyCoverageNotice } from './OntologyCoverageNotice';
import { OntologySelectionBar } from './OntologySelectionBar';
import { OntologyStructure } from './OntologyStructure';
import { Plus, X } from 'lucide-react';
import {
  Alert,
  AlertActions,
  AlertDescription,
  AlertTitle,
  Button,
  ToggleGroup,
  ToggleGroupItem,
} from '@renderer/shared/ui/kit';
import { explorationTopicKey, rowKey } from '../model/explorationSeeds';
import { OntologyExplorerDetails } from './OntologyExplorerDetails';
import type { Selection } from './OntologyExplorerDetails';

type RemovedConcept = {
  concept: OntologyMapConcept;
  remainsConnected: boolean;
};

type SelectionDescription = {
  document: string;
  revision: string | null;
  key: string;
  title: string;
};

/** 고른 항목이 가리키는 문서·판본·지도 키와 상세 제목입니다. */
function describeSelection(selection: Selection): SelectionDescription {
  const from = (
    item: OntologyMapConcept | OntologyMapSourceAnchor | OntologyMapEdge,
    key: string,
    title: string,
  ): SelectionDescription => ({
    document: item.document,
    revision: item.ref.state_revision,
    key,
    title,
  });
  switch (selection.kind) {
    case 'concept':
      return from(selection.concept, rowKey(selection.concept), '개념 정보');
    case 'anchor':
      return from(
        selection.anchor,
        explorationEndpointKey(selection.anchor),
        '원문 근거',
      );
    case 'assertion':
      return from(
        selection.owner,
        selection.assertionKey,
        selection.attribute ? '속성 상세' : '관계 상세',
      );
    case 'edge':
      return from(selection.edge, selection.edge.key, '관계 상세');
  }
}

/** 시작점을 뺀 뒤에도 남은 자료에 고른 항목이 있는지 봅니다. */
function selectionRemains(
  selection: Selection,
  remaining: ExplorationSeed[],
): boolean {
  return remaining.some((seed: ExplorationSeed): boolean => {
    if (selection.kind === 'edge')
      return seed.edges.some(
        (row: OntologyMapEdge): boolean => row.key === selection.edge.key,
      );
    if (selection.kind === 'anchor') {
      const key = explorationEndpointKey(selection.anchor);
      return seed.anchors.some(
        (row: OntologyMapSourceAnchor): boolean =>
          explorationEndpointKey(row) === key,
      );
    }
    return seedHasConcept(
      seed,
      rowKey(
        selection.kind === 'concept' ? selection.concept : selection.owner,
      ),
    );
  });
}

function seedHasConcept(seed: ExplorationSeed, key: string): boolean {
  return seed.concepts.some(
    (row: OntologyMapConcept): boolean => rowKey(row) === key,
  );
}

/** 실제 검색과 개체별 부분 조회를 지도에 연결하고 전체 문서 상세는 선택한 뒤 읽습니다. */
export function OntologyExplorer(): JSX.Element {
  const active = useWorkspaceActivity();
  const location = useLocation();
  const [input, setInput] = useState('');
  const [query, setQuery] = useState('');
  const [documentFilter, setDocumentFilter] = useState<string | null>(null);
  const model = useOntologyExploration(
    documentFilter ? '' : query,
    // 시안 OE-06: 검색은 개념과 문서를 함께 보여 주며 따로 거르는 단추가 없습니다.
    'all',
    active,
    documentFilter,
  );
  // ‘지도 | 구조’: 구조는 유형 트리와 개념 표입니다. 표에서 고른 개념은 지도로 엽니다.
  const [view, setView] = useState<'map' | 'structure'>(
    (): 'map' | 'structure' =>
      new URLSearchParams(location.search).get('view') === 'structure'
        ? 'structure'
        : 'map',
  );
  const [searchOpen, setSearchOpen] = useState(false);
  // 문서 지도에서 넘어온 주소를 따릅니다: ‘구조’(?view=structure)는 구조 화면, 빈 문서 지도의 찾기(?q=)는 그 검색.
  const [routeKey, setRouteKey] = useState<string | null>(null);
  if (routeKey !== location.key) {
    setRouteKey(location.key);
    const params = new URLSearchParams(location.search);
    if (params.get('view') === 'structure') setView('structure');
    const asked = params.get('q')?.trim();
    if (asked) {
      setView('map');
      setDocumentFilter(null);
      setSearchOpen(true);
      setInput(asked);
      setQuery(asked);
    }
  }
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [removed, setRemoved] = useState<RemovedConcept | null>(null);
  const interactionTopic = useRef<string | null>(null);
  useEffect((): void => {
    interactionTopic.current = null;
  }, [model.scope]);
  const [camera, setCamera] = useState<{
    scope: typeof model.scope;
    memory: Map<string, OntologyGraphView>;
  }>(
    (): {
      scope: typeof model.scope;
      memory: Map<string, OntologyGraphView>;
    } => ({ scope: model.scope, memory: new Map() }),
  );
  if (camera.scope !== model.scope) {
    setCamera({ scope: model.scope, memory: new Map() });
    setSelection(null);
    setFocusKey(null);
    setRemoved(null);
  }
  const memory = camera.memory;
  const focusRequest = useRef(0);
  const searchReturn = useRef<HTMLElement | null>(null);
  const detailReturn = useRef<HTMLElement | null>(null);
  const conceptAt = (key: string | null): MapConcept | undefined =>
    model.graph.concepts.find(
      (concept: MapConcept): boolean => concept.key === key,
    );
  const focus =
    conceptAt(focusKey) ??
    conceptAt(model.seeds[0] ? rowKey(model.seeds[0].concept) : null) ??
    model.graph.concepts[0];
  const described = selection && describeSelection(selection);
  const selectionDocument = described?.document;
  const selectionRevision = described?.revision;
  const selectionKey = described?.key ?? '';
  // 같은 개체를 새 판본에서 다시 열어도 이전 관계와 원문 링크를 노출하지 않습니다.
  const detailKey = JSON.stringify([
    selectionDocument,
    selection?.kind,
    selectionKey,
    selectionRevision,
  ]);
  const seedKeys = useMemo(
    (): string[] =>
      model.seeds.map((seed: ExplorationSeed): string => rowKey(seed.concept)),
    [model.seeds],
  );
  const selectedSeed =
    selection?.kind === 'concept'
      ? model.seeds[seedKeys.indexOf(selectionKey)]
      : undefined;

  /** 추가가 성공해야 검색 패널을 닫고 기존 시작점과 같은 지도에 합칩니다. */
  function add(concept: OntologyMapConcept): void {
    const keepSearching = Boolean(focus) && searchOpen;
    const request = ++focusRequest.current;
    void model.add(concept).then((added: boolean): void => {
      if (!added || request !== focusRequest.current) return;
      setFocusKey(rowKey(concept));
      setSearchOpen(keepSearching);
      setSelection(null);
      setRemoved(null);
      interactionTopic.current = rowKey(concept);
    });
  }
  /** 고른 개념을 차례로 지도에 합치고 첫 개념을 중심으로 둡니다(시안 OE-06). */
  function addMany(concepts: OntologyMapConcept[]): void {
    const [first, ...rest] = concepts;
    if (!first) return;
    const request = ++focusRequest.current;
    void (async (): Promise<void> => {
      let shown: OntologyMapConcept | null = null;
      for (const concept of [first, ...rest]) {
        if (request !== focusRequest.current) return;
        if (await model.add(concept)) shown ??= concept;
      }
      if (!shown || request !== focusRequest.current) return;
      setFocusKey(rowKey(shown));
      setSearchOpen(false);
      setSelection(null);
      setRemoved(null);
      interactionTopic.current = rowKey(shown);
    })();
  }
  /** 읽은 이웃 개념도 실제 문서·개체 참조로만 다음 시작점이 됩니다. */
  function projection(concept: MapConcept): OntologyMapConcept | undefined {
    return model.seeds
      .flatMap((seed: ExplorationSeed): OntologyMapConcept[] => seed.concepts)
      .find(
        (row: OntologyMapConcept): boolean =>
          row.document === concept.document &&
          row.entity_id === concept.entity.id,
      );
  }
  function inspectConcept(concept: MapConcept): void {
    detailReturn.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    if (concept.sourceAnchor) {
      setSelection({ kind: 'anchor', anchor: concept.sourceAnchor });
      setSearchOpen(false);
      return;
    }
    const row = projection(concept);
    if (row) {
      interactionTopic.current = explorationTopicKey(
        model.seeds,
        concept.key,
        interactionTopic.current ?? focus?.key ?? null,
      );
      setSelection({ kind: 'concept', concept: row });
      setSearchOpen(false);
    }
  }
  function inspectEdge(edge: MapEdge): void {
    detailReturn.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    const owners = model.seeds.filter((seed: ExplorationSeed): boolean =>
      seed.edges.some(
        (item: OntologyMapEdge): boolean => item.key === edge.key,
      ),
    );
    const owner =
      owners.find(
        (seed: ExplorationSeed): boolean =>
          rowKey(seed.concept) === interactionTopic.current,
      ) ?? owners[0];
    const row = owners[0]?.edges.find(
      (item: OntologyMapEdge): boolean => item.key === edge.key,
    );
    if (!owner || !row) return;
    interactionTopic.current = rowKey(owner.concept);
    setSelection({ kind: 'edge', edge: row });
    setSearchOpen(false);
  }
  function move(concept: MapConcept): void {
    const row = projection(concept);
    if (!row || !focus) return;
    const sourceKey = explorationTopicKey(
      model.seeds,
      concept.key,
      interactionTopic.current ?? focus.key,
    );
    if (!sourceKey) return;
    recenter(row, sourceKey, (): void => {});
  }
  /** 띠에 보이는 개념은 추가하지 않고 현재 위치만 옮깁니다. */
  function focusConcept(key: string): void {
    const row = model.seeds[seedKeys.indexOf(key)]?.concept;
    if (row) recenter(row, key, (): void => setSearchOpen(false));
  }
  /** 옮기는 데 성공하고 그사이 다른 이동이 없을 때만 새 중심을 보입니다. */
  function recenter(
    row: OntologyMapConcept,
    fromKey: string,
    moved: () => void,
  ): void {
    const request = ++focusRequest.current;
    void model.move(row, fromKey).then((done: boolean): void => {
      if (!done || request !== focusRequest.current) return;
      const key = rowKey(row);
      setFocusKey(key);
      setSelection(null);
      interactionTopic.current = key;
      moved();
    });
  }
  /** 닫힌 패널의 초점을 원래 지도 조작으로 돌려 키보드 탐색을 이어갑니다. */
  function closeSearch(): void {
    setSearchOpen(false);
    requestAnimationFrame((): void =>
      searchReturn.current?.focus({ preventScroll: true }),
    );
  }
  function closeDetail(): void {
    setSelection(null);
    requestAnimationFrame((): void =>
      detailReturn.current?.focus({ preventScroll: true }),
    );
  }
  /** 시안 OE-02의 끝 ×(중심 풀기): 함께 보던 개념을 모두 빼고 처음 찾기 화면으로 돌아갑니다. */
  function clearFocus(): void {
    focusRequest.current += 1;
    model.clear();
    setRemoved(null);
    setSelection(null);
    setSearchOpen(false);
  }
  function remove(key: string): void {
    const index = seedKeys.indexOf(key);
    const seed = model.seeds[index];
    if (!seed) return;
    focusRequest.current += 1;
    const remaining = model.seeds.filter(
      (item: ExplorationSeed): boolean => item !== seed,
    );
    setRemoved({
      concept: seed.concept,
      remainsConnected: remaining.some((item: ExplorationSeed): boolean =>
        seedHasConcept(item, key),
      ),
    });
    model.remove(key);
    if (selection && !selectionRemains(selection, remaining))
      setSelection(null);
    if (focus?.key === key) {
      const adjacent = remaining[Math.min(index, remaining.length - 1)];
      setFocusKey(adjacent ? rowKey(adjacent.concept) : null);
    }
    if (interactionTopic.current === key) interactionTopic.current = null;
  }
  /** 함께 보기에서 뺀 개념은 원문을 바꾸지 않고 다시 읽어 되돌립니다. */
  function restoreConcept(): void {
    if (!removed) return;
    const request = ++focusRequest.current;
    void model.add(removed.concept).then((added: boolean): void => {
      if (!added || request !== focusRequest.current) return;
      setRemoved(null);
    });
  }
  const shownDetail = useExplorationDetail({
    scope: model.scope,
    document: selectionDocument,
    revision: selectionRevision,
    detailKey,
    onScopeLost: leaveScope,
  });
  /** 범위가 바뀌면 고른 상세를 닫고 새 범위에서 다시 읽습니다. */
  function leaveScope(): void {
    setSelection(null);
    model.reload();
  }
  const knowledge = shownDetail?.knowledge;
  const full = useMemo(
    (): OntologyGraph | null =>
      knowledge ? buildOntologyGraph([knowledge]) : null,
    [knowledge],
  );
  const loadedEdges = model.seeds.flatMap(
    (seed: ExplorationSeed): OntologyMapEdge[] => seed.edges,
  );
  const fullConcept =
    selection?.kind === 'concept'
      ? full?.concepts.find(
          (concept: MapConcept): boolean => concept.key === selectionKey,
        )
      : selection?.kind === 'anchor' && full
        ? resolveExplorationAnchor(selection.anchor, loadedEdges, full)
        : undefined;
  // 현재 선택의 판본이 일치한 상세에는 지도 첫 페이지 밖의 후보도 포함됩니다.
  const loadedAssertions = full?.assertions ?? [];
  const fullAssertion =
    selection?.kind === 'edge'
      ? full?.assertions.find((assertion: MapAssertion): boolean =>
          matchesProjection(selection.edge, assertion),
        )
      : selection?.kind === 'assertion'
        ? full?.assertions.find(
            (assertion: MapAssertion): boolean =>
              assertion.key === selection.assertionKey &&
              [assertion.subject, assertion.object].includes(
                rowKey(selection.owner),
              ),
          )
        : undefined;
  const evidenceLink =
    selectionDocument && knowledge
      ? documentEvidenceLink(
          selectionDocument,
          knowledge.sourceRevision,
          fullAssertion?.value.evidence ??
            fullConcept?.entity.anchor ??
            fullConcept?.entity.evidence,
          location.pathname + location.search,
        )
      : { to: `/document?path=${encodeURIComponent(selectionDocument ?? '')}` };
  const catalogChanged = model.error?.code === 'catalog_changed';
  const failure = model.error && {
    title: catalogChanged
      ? '조회 기준이 바뀌었습니다'
      : '개념 지도를 불러오지 못했습니다',
    description: catalogChanged
      ? '연결을 새로 불러오거나 검색을 다시 해주세요.'
      : model.error.message,
  };
  const resultPanel = (
    <OntologySearchPanel
      query={query}
      input={input}
      page={model.page}
      searching={model.searching}
      busy={model.busy}
      seeds={model.seeds}
      onInput={setInput}
      onClear={(): void => {
        setInput('');
        setQuery('');
      }}
      onSubmit={(): void => {
        const next = input.trim();
        if (documentFilter) {
          setDocumentFilter(null);
          setQuery(next);
        } else if (next === query) model.refreshSearch();
        else setQuery(next);
      }}
      onAdd={add}
      onAddMany={addMany}
      onMore={model.searchMore}
      onClose={focus ? closeSearch : undefined}
      documentFilter={documentFilter}
      error={!focus && failure ? { ...failure, onRetry: model.reload } : null}
      onDocument={setDocumentFilter}
    />
  );

  const reviewer =
    model.scope?.permissions.includes('ontology_review') ?? false;
  // 시안 OE-07·08·09: 결과 없음 · 빈 공간 · 오류 화면은 찾기 칸과 안내만 두고 지도/구조 단추와 위치의 검색어를 감춥니다.
  const bare =
    !focus &&
    view === 'map' &&
    (!!model.error || model.page?.items.length === 0);
  useRouteTitle(
    ontologyViewTitleKey,
    !active
      ? null
      : view === 'structure'
        ? '구조'
        : focus
          ? `${focus.entity.label} 중심`
          : query && !bare
            ? `‘${query}’ 검색`
            : null,
  );
  const selectionKicker =
    selection?.kind === 'concept' ? selection.concept.type : null;
  const conceptRelations =
    selection?.kind === 'concept'
      ? loadedAssertions.filter(
          (assertion: MapAssertion): boolean =>
            assertion.collection !== 'attributes' &&
            (assertion.subject === selectionKey ||
              assertion.object === selectionKey),
        )
      : [];
  /** 시안 OE-04 머리 아래 줄: 관계 · 문서 · 판단 대기(후보) 수입니다. 고른 문서 하나만 읽으므로 문서는 늘 1입니다. */
  const conceptSummary =
    selection?.kind === 'concept'
      ? `관계 ${(selectedSeed?.total ?? conceptRelations.length).toLocaleString()} · 문서 1 · 판단 대기 ${conceptRelations
          .filter(
            (assertion: MapAssertion): boolean =>
              assertion.origin === 'candidate',
          )
          .length.toLocaleString()}`
      : null;
  const relationActions =
    selection?.kind === 'concept' ? (
      <div className="grid gap-2">
        {selectedSeed ? (
          <>
            {selectedSeed.stale ||
            shownDetail?.error?.code === 'catalog_changed' ? (
              <Button
                variant="outline"
                size="sm"
                className="justify-self-start"
                onClick={(): void => {
                  setSelection(null);
                  model.refresh(selectedSeed);
                }}
              >
                이 개념의 연결 새로 불러오기
              </Button>
            ) : (
              selectedSeed.cursor && (
                <Button
                  variant="outline"
                  size="sm"
                  className="justify-self-start"
                  disabled={model.busy.includes(selectionKey)}
                  onClick={(): void => model.more(selectedSeed)}
                >
                  {model.busy.includes(selectionKey)
                    ? '불러오는 중'
                    : `연결 ${Math.min(20, selectedSeed.total - (selectedSeed.expansion?.directRead ?? selectedSeed.edges.length))}개 더 보기`}
                </Button>
              )
            )}
            {selectedSeed.coverage && (
              <OntologyCoverageNotice
                coverage={selectedSeed.coverage}
                scope="이 문서의 지도 조회"
              />
            )}
          </>
        ) : null}
      </div>
    ) : null;
  const documentLinks = selectionDocument ? (
    <div className="grid gap-1 border-t pt-3 [&_a]:text-primary [&_a]:hover:underline [&_a]:inline-flex [&_a]:items-center [&_a]:gap-1">
      <Link {...evidenceLink}>
        <Icon name="file-text" size={14} />
        {documentDisplayName(selectionDocument)}
      </Link>
      <Link
        to={`/ontology?path=${encodeURIComponent(selectionDocument)}&from=map`}
      >
        문서의 전체 온톨로지 보기
      </Link>
      {model.scope?.permissions.includes('ontology_review') && (
        <Link
          to={`/ontology?path=${encodeURIComponent(selectionDocument)}&document=${encodeURIComponent(selectionDocument)}&view=relation-new`}
        >
          관계 추가
        </Link>
      )}
    </div>
  ) : null;
  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col">
      <HeaderActions>
        {!bare && (view === 'structure' || focus || !query) && (
          <ToggleGroup
            type="single"
            variant="segmented"
            className="text-sm"
            aria-label="보기 바꾸기"
            value={view}
            onValueChange={(value: string): void => {
              if (value === 'map' || value === 'structure') setView(value);
            }}
          >
            <ToggleGroupItem value="map">지도</ToggleGroupItem>
            <ToggleGroupItem value="structure">구조</ToggleGroupItem>
          </ToggleGroup>
        )}
        {reviewer && focus && view === 'map' && (
          <Button variant="outline" asChild>
            <Link
              to={`/ontology?path=${encodeURIComponent(focus.document)}&document=${encodeURIComponent(focus.document)}&view=relation-new`}
            >
              <Plus />
              새 관계
            </Link>
          </Button>
        )}
      </HeaderActions>
      {view === 'structure' && (
        <OntologyStructure
          scope={model.scope}
          onOpen={(concept: OntologyMapConcept): void => {
            setView('map');
            add(concept);
          }}
        />
      )}
      {view === 'map' && removed && (
        <div
          className="flex items-center gap-2 border-b bg-muted/40 px-4 py-2 text-sm"
          role="status"
        >
          <span className="flex-1">
            {removed.concept.name}을 함께 보기에서 뺐습니다.
            {removed.remainsConnected
              ? ' 다른 개념과 연결되어 지도에는 남아 있습니다.'
              : ''}
          </span>
          <Button variant="ghost" size="sm" onClick={restoreConcept}>
            되돌리기
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="제외 안내 닫기"
            onClick={(): void => setRemoved(null)}
          >
            <X />
          </Button>
        </div>
      )}
      {view === 'map' && focus && failure && (
        <Alert variant="destructive" className="m-4 mb-0 w-auto">
          <AlertTitle>{failure.title}</AlertTitle>
          <AlertDescription>{failure.description}</AlertDescription>
          <AlertActions>
            <Button variant="outline" size="sm" onClick={model.reload}>
              다시 불러오기
            </Button>
          </AlertActions>
        </Alert>
      )}
      {view === 'structure' ? null : focus ? (
        <div className="flex min-h-0 flex-1" data-search-open={searchOpen}>
          {searchOpen && (
            <aside className="flex w-96 shrink-0 flex-col border-r bg-card">
              {resultPanel}
            </aside>
          )}
          <div className="flex min-h-0 min-w-0 flex-1">
            <OntologyGraphCanvas
              graph={model.graph}
              focus={focus}
              heading={
                <OntologySelectionBar
                  concepts={model.seeds.map(
                    (seed: ExplorationSeed): OntologyMapConcept => seed.concept,
                  )}
                  focusKey={focus.key}
                  onFocus={focusConcept}
                  onRemove={remove}
                />
              }
              selectedKey={
                selection?.kind === 'edge' ? selection.edge.key : null
              }
              selectedConceptKey={
                selection?.kind === 'assertion'
                  ? rowKey(selection.owner)
                  : selection && selection.kind !== 'edge'
                    ? selectionKey
                    : null
              }
              coveredRight={0}
              onSelectAssertion={inspectEdge}
              onSelectConcept={inspectConcept}
              onMoveConcept={move}
              onClearSelection={(): void => setSelection(null)}
              memory={memory}
              exploration={{
                seeds: seedKeys,
                onExpand: model.expand,
                loading: model.busy.length > 0,
                canExpand: model.seeds.some(
                  (seed: ExplorationSeed): boolean =>
                    !seed.expansion && !seed.stale,
                ),
                incomplete: model.seeds.some(
                  (seed: ExplorationSeed): boolean =>
                    !!seed.expansion?.incomplete || seed.stale,
                ),
                onClear: clearFocus,
              }}
            />
          </div>
          {selection && (
            // 시안 OE-04: w-96 판, 머리는 유형 · 이름 · '관계 N · 문서 N · 판단 대기 N' 세 줄입니다.
            <OntologyExplorerDetails
              selectionTitle={described?.title ?? ''}
              selectionKicker={selectionKicker}
              selection={selection}
              closeDetail={closeDetail}
              conceptSummary={conceptSummary}
              setSelection={setSelection}
              fullConcept={fullConcept}
              relationActions={relationActions}
              shownDetail={shownDetail}
              loadedAssertions={loadedAssertions}
              knowledge={knowledge}
              model={model}
              active={active}
              leaveScope={leaveScope}
              loadedEdges={loadedEdges}
              setSearchOpen={setSearchOpen}
              focus={focus}
              move={move}
              documentLinks={documentLinks}
              fullAssertion={fullAssertion}
            />
          )}
        </div>
      ) : (
        // 시안 OE-06~09: 찾기 화면은 흰 판 위에 둡니다(지도 판과 같은 모서리).
        <div className="flex min-h-0 flex-1 overflow-y-auto rounded-xl bg-background">
          {resultPanel}
        </div>
      )}
    </div>
  );
}
