import { useEffect, useEffectEvent, useRef, useState } from 'react';
import type { JSX } from 'react';
import { Link, useLocation } from 'react-router';
import type { DocumentKnowledge } from '@contracts/knowledge.contract';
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
import { SkeletonText } from '@renderer/shared/ui/Skeleton';
import {
  invalidatesScope,
  reloadOntologyDocument,
} from '../api/ontologyMap.api';
import { buildOntologyGraph, conceptKey } from '../model/buildOntologyGraph';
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
  OntologyFailure,
} from '../model/ontologyMap.types';
import { OntologyAssertionDetails } from './OntologyAssertionDetails';
import { OntologyConceptDetails } from './OntologyConceptDetails';
import {
  OntologyGraphCanvas,
  typeColor,
  typeIcon,
} from './OntologyGraphCanvas';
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
import { ontologyTermLabel } from '../model/ontologyLabels';
import { explorationTopicKey } from '../model/explorationSeeds';

type OntologyExplorerProps = { active: boolean };
type Selection =
  | { kind: 'concept'; concept: OntologyMapConcept }
  | { kind: 'anchor'; anchor: OntologyMapSourceAnchor }
  | {
      kind: 'assertion';
      owner: OntologyMapConcept;
      assertionKey: string;
      attribute: boolean;
    }
  | { kind: 'edge'; edge: OntologyMapEdge };
type DetailState = {
  key: string;
  knowledge: DocumentKnowledge | null;
  error: OntologyFailure | null;
  loading: boolean;
};
type RemovedConcept = {
  concept: OntologyMapConcept;
  remainsConnected: boolean;
};

/** 선택 문서의 기존 상세·편집·검토 주소로만 이동합니다. */
function taskUrl(
  document: string,
  assertion?: MapAssertion,
  mode?: 'edit' | 'review',
): string {
  const params = new URLSearchParams({
    path: document,
    document,
    view: 'detail',
    from: 'map',
  });
  if (assertion)
    params.set('claim', assertion.claim?.claim_id ?? assertion.key);
  if (mode) params.set('mode', mode);
  else if (assertion) params.set('tab', 'history');
  return `/ontology?${params.toString()}`;
}

/** 실제 검색과 개체별 부분 조회를 지도에 연결하고 전체 문서 상세는 선택한 뒤 읽습니다. */
export function OntologyExplorer({
  active,
}: OntologyExplorerProps): JSX.Element {
  const workspaceActive = useWorkspaceActivity();
  const location = useLocation();
  const [input, setInput] = useState('');
  const [query, setQuery] = useState('');
  const [documentFilter, setDocumentFilter] = useState<string | null>(null);
  const model = useOntologyExploration(
    documentFilter ? '' : query,
    // 시안 OE-06: 검색은 개념과 문서를 함께 보여 주며 따로 거르는 단추가 없습니다.
    'all',
    active && workspaceActive,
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
  const [detail, setDetail] = useState<DetailState | null>(null);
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
    setDetail(null);
    setFocusKey(null);
    setRemoved(null);
  }
  const memory = camera.memory;
  const detailGeneration = useRef(0);
  const focusRequest = useRef(0);
  const searchReturn = useRef<HTMLElement | null>(null);
  const detailReturn = useRef<HTMLElement | null>(null);
  const focus =
    model.graph.concepts.find(
      (concept: MapConcept): boolean => concept.key === focusKey,
    ) ??
    model.graph.concepts.find(
      (concept: MapConcept): boolean =>
        concept.key ===
        (model.seeds[0]
          ? conceptKey(
              model.seeds[0].concept.document,
              model.seeds[0].concept.entity_id,
            )
          : null),
    ) ??
    model.graph.concepts[0];
  const selectionReference =
    selection?.kind === 'concept'
      ? selection.concept
      : selection?.kind === 'anchor'
        ? selection.anchor
        : selection?.kind === 'assertion'
          ? selection.owner
          : selection?.edge;
  const selectionDocument = selectionReference?.document;
  const selectionRevision = selectionReference?.ref.state_revision;
  const selectionKey =
    selection?.kind === 'concept'
      ? conceptKey(selection.concept.document, selection.concept.entity_id)
      : selection?.kind === 'anchor'
        ? explorationEndpointKey(selection.anchor)
        : selection?.kind === 'assertion'
          ? selection.assertionKey
          : (selection?.edge.key ?? '');
  // 같은 개체를 새 판본에서 다시 열어도 이전 관계와 원문 링크를 노출하지 않습니다.
  const detailKey = JSON.stringify([
    selectionDocument,
    selection?.kind,
    selectionKey,
    selectionRevision,
  ]);
  const selectionTitle =
    selection?.kind === 'anchor'
      ? '원문 근거'
      : selection?.kind === 'concept'
        ? '개념 정보'
        : selection?.kind === 'assertion' && selection.attribute
          ? '속성 상세'
          : '관계 상세';
  const selectedSeed =
    selection?.kind === 'concept'
      ? model.seeds.find(
          (seed: ExplorationSeed): boolean =>
            conceptKey(seed.concept.document, seed.concept.entity_id) ===
            selectionKey,
        )
      : undefined;

  /** 상세는 투영 판본과 같은 전체 문서만 쓰며 늦은 응답을 다른 선택에 적용하지 않습니다. */
  const reloadScope = useEffectEvent((): void => model.reload());
  useEffect((): (() => void) => {
    const request = ++detailGeneration.current;
    const scope = model.scope;
    if (!scope || !selectionDocument || !selectionRevision)
      return (): void => {};
    void reloadOntologyDocument(selectionDocument, scope).then(
      (result: Awaited<ReturnType<typeof reloadOntologyDocument>>): void => {
        if (request !== detailGeneration.current) return;
        if (!result.ok) {
          setDetail({
            key: detailKey,
            knowledge: null,
            error: result.error,
            loading: false,
          });
          if (invalidatesScope(result.error)) {
            setSelection(null);
            reloadScope();
          }
          return;
        }
        setDetail({
          key: detailKey,
          knowledge:
            result.data.stateRevision === selectionRevision
              ? result.data
              : null,
          error:
            result.data.stateRevision === selectionRevision
              ? null
              : {
                  code: 'catalog_changed',
                  message:
                    '문서가 변경되었습니다. 이 개념의 연결을 새로 불러와 주세요.',
                },
          loading: false,
        });
      },
    );
    return (): void => {
      detailGeneration.current += 1;
    };
  }, [model.scope, selectionDocument, selectionRevision, detailKey]);

  /** 추가가 성공해야 검색 패널을 닫고 기존 시작점과 같은 지도에 합칩니다. */
  function add(concept: OntologyMapConcept): void {
    const keepSearching = Boolean(focus) && searchOpen;
    const request = ++focusRequest.current;
    void model.add(concept).then((added: boolean): void => {
      if (!added || request !== focusRequest.current) return;
      setFocusKey(conceptKey(concept.document, concept.entity_id));
      setSearchOpen(keepSearching);
      setSelection(null);
      setRemoved(null);
      interactionTopic.current = conceptKey(
        concept.document,
        concept.entity_id,
      );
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
      setFocusKey(conceptKey(shown.document, shown.entity_id));
      setSearchOpen(false);
      setSelection(null);
      setRemoved(null);
      interactionTopic.current = conceptKey(shown.document, shown.entity_id);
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
    const row = model.seeds
      .flatMap((seed: ExplorationSeed): OntologyMapEdge[] => seed.edges)
      .find((item: OntologyMapEdge): boolean => item.key === edge.key);
    if (row) {
      const owner =
        model.seeds.find(
          (seed: ExplorationSeed): boolean =>
            seed.edges.some(
              (item: OntologyMapEdge): boolean => item.key === row.key,
            ) &&
            conceptKey(seed.concept.document, seed.concept.entity_id) ===
              interactionTopic.current,
        ) ??
        model.seeds.find((seed: ExplorationSeed): boolean =>
          seed.edges.some(
            (item: OntologyMapEdge): boolean => item.key === row.key,
          ),
        );
      if (owner)
        interactionTopic.current = conceptKey(
          owner.concept.document,
          owner.concept.entity_id,
        );
      setSelection({ kind: 'edge', edge: row });
      setSearchOpen(false);
    }
  }
  function move(concept: MapConcept): void {
    const row = projection(concept);
    if (!row || !focus) return;
    const sourceKey = explorationTopicKey(
      model.seeds,
      concept.key,
      interactionTopic.current ?? focus.key,
    );
    const previous = model.seeds.find(
      (seed: ExplorationSeed): boolean =>
        conceptKey(seed.concept.document, seed.concept.entity_id) === sourceKey,
    )?.concept;
    if (!sourceKey || !previous) return;
    const request = ++focusRequest.current;
    void model.move(row, sourceKey).then((moved: boolean): void => {
      if (!moved || request !== focusRequest.current) return;
      setFocusKey(concept.key);
      setSelection(null);
      interactionTopic.current = concept.key;
    });
  }
  /** 띠에 보이는 개념은 추가하지 않고 현재 위치만 옮깁니다. */
  function focusConcept(key: string): void {
    const row = model.seeds.find(
      (seed: ExplorationSeed): boolean =>
        conceptKey(seed.concept.document, seed.concept.entity_id) === key,
    )?.concept;
    if (!row) return;
    const request = ++focusRequest.current;
    void model.move(row, key).then((moved: boolean): void => {
      if (!moved || request !== focusRequest.current) return;
      setFocusKey(key);
      interactionTopic.current = key;
      setSearchOpen(false);
      setSelection(null);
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
    const seed = model.seeds.find(
      (item: ExplorationSeed): boolean =>
        conceptKey(item.concept.document, item.concept.entity_id) === key,
    );
    if (!seed) return;
    focusRequest.current += 1;
    const remaining = model.seeds.filter(
      (item: ExplorationSeed): boolean => item !== seed,
    );
    setRemoved({
      concept: seed.concept,
      remainsConnected: remaining.some((item: ExplorationSeed): boolean =>
        item.concepts.some(
          (row: OntologyMapConcept): boolean =>
            conceptKey(row.document, row.entity_id) === key,
        ),
      ),
    });
    model.remove(key);
    if (
      selection &&
      (selection.kind === 'concept' || selection.kind === 'assertion'
        ? !remaining.some((item: ExplorationSeed): boolean =>
            item.concepts.some(
              (row: OntologyMapConcept): boolean =>
                conceptKey(row.document, row.entity_id) ===
                (selection.kind === 'assertion'
                  ? conceptKey(
                      selection.owner.document,
                      selection.owner.entity_id,
                    )
                  : selectionKey),
            ),
          )
        : selection.kind === 'anchor'
          ? !remaining.some((item: ExplorationSeed): boolean =>
              item.anchors.some(
                (row: OntologyMapSourceAnchor): boolean =>
                  explorationEndpointKey(row) === selectionKey,
              ),
            )
          : !remaining.some((item: ExplorationSeed): boolean =>
              item.edges.some(
                (row: OntologyMapEdge): boolean =>
                  row.key === selection.edge.key,
              ),
            ))
    )
      setSelection(null);
    if (focus?.key === key) {
      const adjacent =
        remaining[Math.min(model.seeds.indexOf(seed), remaining.length - 1)];
      setFocusKey(
        adjacent
          ? conceptKey(adjacent.concept.document, adjacent.concept.entity_id)
          : null,
      );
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
  function searchDocument(document: string | null): void {
    setDocumentFilter(document);
  }

  const shownDetail =
    detail?.key === detailKey
      ? detail
      : selection
        ? { key: detailKey, knowledge: null, error: null, loading: true }
        : null;
  const knowledge = shownDetail?.knowledge;
  const full = knowledge ? buildOntologyGraph([knowledge]) : null;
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
                conceptKey(selection.owner.document, selection.owner.entity_id),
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
  const seedKeys = model.seeds.map((seed: ExplorationSeed): string =>
    conceptKey(seed.concept.document, seed.concept.entity_id),
  );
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
      error={
        !focus && model.error
          ? {
              title:
                model.error.code === 'catalog_changed'
                  ? '조회 기준이 바뀌었습니다'
                  : '개념 지도를 불러오지 못했습니다',
              description:
                model.error.code === 'catalog_changed'
                  ? '연결을 새로 불러오거나 검색을 다시 해주세요.'
                  : model.error.message,
              onRetry: model.reload,
            }
          : null
      }
      onDocument={searchDocument}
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
  /** 시안 OE-04 머리 아래 줄: 관계 · 같은 이름 개념이 나온 문서 · 판단 대기(후보) 수입니다. */
  const conceptSummary =
    selection?.kind === 'concept'
      ? `관계 ${(selectedSeed?.total ?? conceptRelations.length).toLocaleString()} · 문서 ${new Set(
          (full?.concepts ?? [])
            .filter(
              (concept: MapConcept): boolean =>
                concept.entity.label === selection.concept.name,
            )
            .map((concept: MapConcept): string => concept.document)
            .concat(selection.concept.document),
        ).size.toLocaleString()} · 판단 대기 ${conceptRelations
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
      {view === 'map' && focus && model.error && (
        <Alert variant="destructive" className="m-4 mb-0 w-auto">
          <AlertTitle>
            {model.error.code === 'catalog_changed'
              ? '조회 기준이 바뀌었습니다'
              : '개념 지도를 불러오지 못했습니다'}
          </AlertTitle>
          <AlertDescription>
            {model.error.code === 'catalog_changed'
              ? '연결을 새로 불러오거나 검색을 다시 해주세요.'
              : model.error.message}
          </AlertDescription>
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
                  ? conceptKey(
                      selection.owner.document,
                      selection.owner.entity_id,
                    )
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
            <aside
              className="flex w-96 shrink-0 flex-col border-l bg-background"
              aria-label={selectionTitle}
            >
              <header className="grid gap-1 border-b p-4">
                {selectionKicker ? (
                  <span
                    className="flex items-center gap-2 text-xs font-medium"
                    style={{ color: typeColor(selectionKicker) }}
                  >
                    {((): JSX.Element => {
                      const KickerIcon = typeIcon(selectionKicker);
                      return (
                        <KickerIcon className="size-3.5" aria-hidden="true" />
                      );
                    })()}
                    {ontologyTermLabel(selectionKicker)}
                  </span>
                ) : (
                  <span className="text-xs font-medium text-muted-foreground">
                    {selectionTitle}
                  </span>
                )}
                <div className="flex items-center gap-2">
                  <h2 className="m-0 min-w-0 flex-1 truncate text-lg font-semibold">
                    {selection.kind === 'concept'
                      ? selection.concept.name
                      : selection.kind === 'assertion'
                        ? selection.owner.name
                        : selectionTitle}
                  </h2>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label="상세 닫기"
                    onClick={closeDetail}
                  >
                    <X />
                  </Button>
                </div>
                {conceptSummary && (
                  <p className="m-0 text-xs text-muted-foreground">
                    {conceptSummary}
                  </p>
                )}
              </header>
              <div className="grid min-h-0 flex-1 content-start gap-4 overflow-y-auto p-4 text-sm">
                {selection.kind === 'assertion' && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="justify-self-start"
                    onClick={(): void =>
                      setSelection({
                        kind: 'concept',
                        concept: selection.owner,
                      })
                    }
                  >
                    개념 정보로 돌아가기
                  </Button>
                )}
                {!fullConcept && relationActions}
                {shownDetail?.loading && (
                  <div
                    role="status"
                    aria-label="선택한 항목의 상세 불러오는 중"
                  >
                    <SkeletonText lines={5} />
                  </div>
                )}
                {shownDetail?.error && (
                  <p role="alert">{shownDetail.error.message}</p>
                )}
                {fullConcept && (
                  <OntologyConceptDetails
                    concept={fullConcept}
                    assertions={loadedAssertions}
                    knowledge={knowledge ?? null}
                    scope={model.scope}
                    active={active && workspaceActive}
                    onScopeInvalidated={(): void => {
                      setSelection(null);
                      setDetail(null);
                      model.reload();
                    }}
                    onSelectAssertion={(assertion: MapAssertion): void => {
                      const edge = loadedEdges.find(
                        (item: OntologyMapEdge): boolean =>
                          matchesProjection(item, assertion),
                      );
                      if (edge) setSelection({ kind: 'edge', edge });
                      else if (selection.kind === 'concept')
                        setSelection({
                          kind: 'assertion',
                          owner: selection.concept,
                          assertionKey: assertion.key,
                          attribute: assertion.collection === 'attributes',
                        });
                      setSearchOpen(false);
                    }}
                    onMove={
                      selection.kind === 'anchor' ||
                      fullConcept.key === focus.key
                        ? undefined
                        : move
                    }
                    relationFooter={relationActions}
                    sourceFooter={documentLinks}
                  />
                )}
                {fullAssertion && (
                  <>
                    <OntologyAssertionDetails assertion={fullAssertion} />
                    <div className="grid gap-1 border-t pt-3 [&_a]:text-primary [&_a]:hover:underline [&_a]:inline-flex [&_a]:items-center [&_a]:gap-1">
                      <Link to={taskUrl(fullAssertion.document, fullAssertion)}>
                        문서별 지도에서 검토 이력 보기
                      </Link>
                      {model.scope?.permissions.includes('ontology_review') && (
                        <>
                          <Link
                            to={taskUrl(
                              fullAssertion.document,
                              fullAssertion,
                              'edit',
                            )}
                          >
                            원문 근거 정정
                          </Link>
                          <Link
                            to={taskUrl(
                              fullAssertion.document,
                              fullAssertion,
                              'review',
                            )}
                          >
                            검토하기
                          </Link>
                        </>
                      )}
                    </div>
                  </>
                )}
                {!shownDetail?.loading &&
                  !shownDetail?.error &&
                  selection.kind === 'anchor' &&
                  !fullConcept && (
                    <p role="alert">
                      이 원문 연결의 현재 근거를 확인하지 못했습니다. 연결을
                      새로 불러온 뒤 다시 선택해 주세요.
                    </p>
                  )}
                {!shownDetail?.loading &&
                  !shownDetail?.error &&
                  (selection.kind === 'edge' ||
                    selection.kind === 'assertion') &&
                  !fullAssertion && (
                    <p>
                      이{' '}
                      {selection.kind === 'assertion' && selection.attribute
                        ? '속성'
                        : '관계'}
                      의 현재 상세 대상을 확인하지 못했습니다. 문서에서 전체
                      근거를 확인해 주세요.
                    </p>
                  )}
                {!fullConcept && documentLinks}
              </div>
            </aside>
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
