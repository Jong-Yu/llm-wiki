import { useCallback, useMemo, useRef, useState } from 'react';
import type { JSX } from 'react';
import { Link, useSearchParams } from 'react-router';
import {
  Button as KitButton,
  ErrorState,
  ScreenNotices,
} from '@renderer/shared/ui/kit';
import { EmptyState } from '@renderer/shared/ui/PageNotice';
import type { DocumentKnowledge } from '@contracts/knowledge.contract';
import { useWorkspaceActivity } from '@renderer/shared/lib/workspaceActivity';
import { WorkspacePage } from '@renderer/shared/ui/WorkspacePage';
import { invalidatesScope } from '../api/ontologyScope.api';
import {
  isMultiDocumentTask,
  ontologyScopeView,
  ontologyWorkspaceRoute,
  ontologyWorkspaceView,
} from '../model/ontologyWorkspace';
import type {
  OntologyReviewDocument,
  OntologyReviewRow,
} from '../model/ontologyWorkspace';
import type {
  CorrectionBasis,
  CorrectionReceipt,
  MapAssertion,
  MapEdge,
  MapConcept,
  OntologyScope,
  OntologySnapshot,
} from '../model/ontologyMap.types';
import { useOntologyMap } from '../model/useOntologyMap';
import type { DecisionTarget } from '../model/useOntologyDecision';
import { OntologyMapLayout } from './OntologyMapLayout';
import { OntologyGraphCanvas } from './OntologyGraphCanvas';
import type { OntologyGraphView } from './OntologyGraphCanvas';
import { OntologyCorrectionPage } from './OntologyCorrectionPage';
import { OntologyRelationDocumentChoice } from './OntologyRelationDocumentChoice';
import { OntologyRelationPanel } from './OntologyRelationPanel';
import { pendingCount } from './OntologyReviewDone';
import type { ReviewNextDocument, UseRelationTodo } from './OntologyReviewDone';
import { OntologyReviewPage } from './OntologyReviewPage';
import { ontologyTermLabel } from '../model/ontologyLabels';
import { OntologyCleanupPage } from './OntologyCleanupPage';
import styles from './OntologyMapWorkspace.module.scss';
import { useOntologyJudgment } from '../model/useOntologyJudgment';
import { OntologyMapNotices } from './OntologyMapNotices';
import { OntologyMapEmpty } from './OntologyMapEmpty';
import { OntologyConceptIndex } from './OntologyConceptIndex';
import { OntologySelectionDetails } from './OntologySelectionDetails';
import { OntologyEdgeJudgment } from './OntologyEdgeJudgment';
import { OntologyReviewList } from './OntologyReviewList';
import { OntologyDraftShelf } from './OntologyDraftShelf';
import type { OntologyDraft, ReviewStart } from '../model/ontologyDraft';
import { useOntologyDrafts } from '../model/useOntologyDrafts';
import { useOntologyTargetDocument } from '../model/useOntologyTargetDocument';
import { OntologyMapActions, OntologyMapHeader } from './OntologyMapHeader';
type CleanupWorkspace = {
  document: string;
  scope: OntologyScope;
  documents: DocumentKnowledge[];
};
const savedTitles: Record<OntologyDraft['kind'], string> = {
  'relation-new': '새 관계를 저장했습니다',
  edit: '근거 정정을 저장했습니다',
  review: '판단을 저장했습니다',
};

/** 검색어나 선택만 바뀔 때는 문서 그래프를 다시 만들지 않습니다. */
function useOntologyScopeView(
  snapshot: OntologySnapshot | null,
  scopeDocument: string | null,
): ReturnType<typeof ontologyScopeView> {
  return useMemo(
    (): ReturnType<typeof ontologyScopeView> =>
      ontologyScopeView(snapshot, scopeDocument),
    [snapshot, scopeDocument],
  );
}

/** 고른 대상과 작업을 주소에서 지웁니다. */
const noTarget = {
  view: null,
  mode: null,
  claim: null,
  concept: null,
  document: null,
  saved: null,
};

/** 문서·대상·작업은 주소에 두고 대상별 초안은 같은 권한 범위 안에서 별도로 보관합니다. */
export function OntologyMapWorkspace({
  useRelationTodo,
}: {
  useRelationTodo: UseRelationTodo;
}): JSX.Element {
  const [search, setSearch] = useSearchParams();
  const workspaceActive = useWorkspaceActivity();
  const route = ontologyWorkspaceRoute(search);
  const {
    scopeDocument: explicitScopeDocument,
    targetDocument,
    view,
    claimId,
    conceptId,
    routeKey,
    taskKind,
    activeDraftKey,
    inspectorOpen,
    pageTaskOpen,
    taskOpen,
    detailTab,
  } = route;
  // 작업 대상 선택은 전체 작성·검토·정리의 조회 범위를 고정하지 않는다.
  const scopeDocument =
    explicitScopeDocument ??
    (isMultiDocumentTask(view) ? null : targetDocument);
  const [query, setQuery] = useState('');
  // 시안 OD-01: 관계선을 누르면 오른쪽 상세 대신 선 아래 판단 칸만 엽니다. ‘자세히’로 상세를 엽니다.
  const [peekKey, setPeekKey] = useState<string | null>(null);
  const [cleanupWorkspaces, setCleanupWorkspaces] = useState<
    CleanupWorkspace[]
  >([]);
  const [graphMemory] = useState<Map<string, OntologyGraphView>>(
    (): Map<string, OntologyGraphView> => new Map(),
  );
  const [relationContainer, setRelationContainer] =
    useState<HTMLDivElement | null>(null);
  const relationPicker = useRef<((entityId: string) => void) | null>(null);
  const setRelationPicker = useCallback(
    (picker: ((entityId: string) => void) | null): void => {
      relationPicker.current = picker;
    },
    [],
  );
  const model = useOntologyMap(clearScopedState, scopeDocument);
  const scopeView = useOntologyScopeView(model.snapshot, explicitScopeDocument);
  const { documents, reviewDocuments, graph } = scopeView;
  const {
    concepts,
    types,
    incomplete,
    outdated,
    targetKnowledge,
    selectedAssertion,
    focus,
    missingAssertionFocus,
    selection,
    relationReady,
    relationDefaultDocument,
    cleanupDocument,
    candidate,
    policy,
  } = ontologyWorkspaceView(model.snapshot, scopeView, route, query);
  // 시안 카드 ‘문서 N’: 지금 읽은 문서들에서 같은 이름의 개념이 나오는 문서 수입니다.
  const documentCounts = useMemo((): Map<string, number> => {
    const counts = new Map<string, number>();
    for (const knowledge of model.snapshot?.documents ?? []) {
      const names = new Set(
        knowledge.effectiveGraph.entities.map(
          (entity: { label: string }): string => entity.label,
        ),
      );
      for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    return counts;
  }, [model.snapshot]);
  const scopeLost = !!model.error && invalidatesScope(model.error);
  // 패널 여백·선택 강조·열기/닫기가 같은 현재 선택을 기준으로 판단합니다.
  const inspectorVisible = inspectorOpen && !!selection && !scopeLost;
  const selectedConceptKey =
    selection?.kind === 'concept' && inspectorOpen ? selection.value.key : null;
  const focusSelected = selectedConceptKey === focus?.key;
  const overview = !!scopeDocument && !route.focusKey && !selectedAssertion;
  if (
    view === 'cleanup' &&
    model.snapshot &&
    cleanupDocument &&
    !cleanupWorkspaces.some(
      (entry: CleanupWorkspace): boolean => entry.document === cleanupDocument,
    )
  ) {
    setCleanupWorkspaces([
      ...cleanupWorkspaces,
      { document: cleanupDocument, scope: model.snapshot.scope, documents },
    ]);
  }
  // 새 관계는 지도 오른쪽 패널로 열고, 나머지 작업은 지도를 가리는 작업 페이지로 엽니다.
  const relationPanelOpen = view === 'relation-new' && !scopeLost;
  /** 같은 계정의 다른 대상 초안을 덮지 않고 주소의 대상만 명시적으로 엽니다. */
  function navigateTo(
    values: Record<string, string | null>,
    replace: boolean = false,
  ): void {
    const next = new URLSearchParams(search);
    for (const [key, value] of Object.entries(values)) {
      if (value === null) next.delete(key);
      else next.set(key, value);
    }
    setSearch(next, { replace });
  }
  /** 작업을 마치거나 닫으면 같은 대상 상세 또는 문서별 지도에 복귀합니다. */
  function closeTask(): void {
    navigateTo({
      view: claimId || conceptId ? 'detail' : null,
      mode: null,
      saved: null,
    });
  }
  /** 주소에서 선택한 대상을 없애고 기존 지도 배율과 초안을 유지합니다. */
  function closeDetails(): void {
    navigateTo(noTarget);
  }
  /** 새 관계 패널이 열려 있으면 개념을 빈 주체·대상 칸에 채우고 지도 초점만 옮깁니다. */
  function pickRelationConcept(concept: MapConcept): void {
    if (concept.document === targetDocument)
      relationPicker.current?.(concept.entity.id);
    navigateTo({ focus: concept.key });
  }
  function setDetailTab(tab: string): void {
    navigateTo({ tab });
  }
  function clearScopedState(): void {
    resetQuick();
    forgetTargetAttempt();
    resetDrafts();
    setCleanupWorkspaces([]);
    graphMemory.clear();
    setQuery('');
  }
  function invalidate(): void {
    clearScopedState();
    model.invalidate();
  }
  /** 개념 정보를 오른쪽에 엽니다. */
  function openConcept(concept: MapConcept, focusKey: string | null): void {
    navigateTo({
      ...noTarget,
      view: 'detail',
      document: concept.document,
      concept: concept.entity.id,
      focus: focusKey,
    });
  }
  /** 카드를 두 번 누르거나 상세의 이동 버튼을 누르면 그 개념을 지도의 중심으로 옮기고 상세를 닫습니다. */
  function moveFocus(concept: MapConcept): void {
    navigateTo({ ...noTarget, focus: concept.key });
  }
  function selectAssertion(
    assertion: MapAssertion,
    nextMode: 'edit' | 'review' | null = null,
    tab: 'history' | null = null,
  ): void {
    navigateTo({
      view: 'detail',
      document: assertion.document,
      claim: assertion.claim?.claim_id || assertion.key,
      concept: null,
      mode: nextMode,
      focus:
        focus?.document === assertion.document &&
        (assertion.subject === focus.key || assertion.object === focus.key)
          ? focus.key
          : null,
      tab,
      saved: null,
    });
  }
  function beginCorrection(assertion: MapAssertion): void {
    selectAssertion(assertion, 'edit');
  }
  function beginReview(
    assertion: MapAssertion,
    action: ReviewStart | null = null,
  ): void {
    startReviewWith(action);
    selectAssertion(assertion, 'review');
  }
  function beginRelation(knowledge: DocumentKnowledge): void {
    navigateTo({
      ...noTarget,
      view: 'relation-new',
      document: knowledge.document,
    });
  }
  /** 충돌 때 다시 시작하면 같은 주소에서 새 그래프가 도착한 뒤 원문과 작성 기준을 다시 읽습니다. */
  function discardDraft(key: string, restartDocument?: string): void {
    dropDraft(key);
    if (restartDocument) void model.refreshDocument(restartDocument);
    else closeTask();
  }
  const {
    drafts,
    activeDraft,
    loadingBasis,
    basisError,
    startReviewWith,
    dropDraft,
    resetDrafts,
    finishDraft,
  } = useOntologyDrafts({
    model,
    workspaceActive,
    routeKey,
    taskKind,
    activeDraftKey,
    targetKnowledge,
    selectedAssertion,
    scopeLost,
    invalidate,
  });
  /** 저장이 확인된 뒤 현재 작업에만 결과 상세와 짧은 알림을 보입니다(시안 OD-05). */
  async function didSave(
    draft: OntologyDraft,
    receipt: CorrectionReceipt,
    target: DecisionTarget,
  ): Promise<void> {
    const claim = await finishDraft(draft, receipt);
    if (!claim) return;
    navigateTo(
      {
        ...noTarget,
        view: 'detail',
        document: draft.basis.assertion.document,
        claim,
        saved: receipt.eventId,
      },
      true,
    );
    announceSaved(draft.basis, receipt, target, savedTitles[draft.kind]);
  }
  const { announceSaved, quickNotice, quickAccept, quickSaving, resetQuick } =
    useOntologyJudgment({
      invalidate,
      model,
      workspaceActive,
      routeKey,
      peekKey,
      graph,
      setPeekKey,
    });
  const { choosingRelationDocument, forgetTargetAttempt } =
    useOntologyTargetDocument({
      targetDocument,
      model,
      targetKnowledge,
      scopeLost,
      routeKey,
      view,
      relationReady,
      relationDefaultDocument,
      navigateTo,
    });
  /** 초안별 작성 화면이 공통으로 받는 입력입니다. */
  function draftProps(draft: OntologyDraft): {
    basis: CorrectionBasis;
    open: boolean;
    onClose: () => void;
    onSaved: (receipt: CorrectionReceipt, target?: DecisionTarget) => void;
    onInvalidate: () => void;
    onDiscard: () => void;
  } {
    return {
      basis: draft.basis,
      open: draft.key === activeDraftKey && !scopeLost,
      onClose: closeTask,
      onSaved: (
        receipt: CorrectionReceipt,
        target: DecisionTarget = { relation: false, kind: 'source' },
      ): void => void didSave(draft, receipt, target),
      onInvalidate: invalidate,
      onDiscard: (): void => discardDraft(draft.key),
    };
  }
  // 새 관계 패널과 작업 페이지가 같은 안내를 씁니다.
  const basisLoading = loadingBasis && (
    <p className={styles.notice} role="status">
      현재 원문과 작성 기준을 확인하고 있습니다.
    </p>
  );
  const basisFailure = basisError && (
    <div className={styles.error} role="alert">
      <p>{basisError.message}</p>
      <KitButton variant="outline" size="sm" type="button" onClick={closeTask}>
        대상으로 돌아가기
      </KitButton>
    </div>
  );
  const unreadableTarget = (
    <>
      <p>
        선택한 작성·검토 대상을 읽을 수 없습니다. 문서와 최신 추출 상태를 확인해
        주세요.
      </p>
      <Link to={`/document?path=${encodeURIComponent(targetDocument ?? '')}`}>
        대상 문서 열기
      </Link>
    </>
  );
  const targetUnreadable =
    !!taskKind &&
    !!targetDocument &&
    !activeDraft &&
    !loadingBasis &&
    !basisError &&
    !model.loading;
  // 새 관계 패널은 초안이 열리기 전까지 문서 선택·읽는 중·오류 상태를 대신 보입니다.
  const relationStatus: JSX.Element | null =
    activeDraft ? null : !targetDocument ? (
      <OntologyRelationDocumentChoice
        documents={documents}
        ready={relationReady}
        loading={model.loading}
        hasMore={!!model.snapshot?.nextCursor}
        onChoose={beginRelation}
        onLoadMore={model.loadMore}
      />
    ) : (
      <div className={styles.inspector}>
        {basisLoading}
        {basisFailure}
        {targetUnreadable && unreadableTarget}
      </div>
    );
  // 시안 OD-09: 관계를 아직 추출하지 않은 문서의 지도는 찾기 칸과 추출 안내만 둡니다.
  const scopedEmpty =
    !!scopeDocument &&
    !model.loading &&
    !model.error &&
    graph.concepts.length === 0 &&
    !incomplete;
  const headerActions = scopedEmpty ? null : (
    <OntologyMapActions
      scopeDocument={scopeDocument}
      model={model}
      navigateTo={navigateTo}
      relationDefaultDocument={relationDefaultDocument}
    />
  );
  const workspaceHeader = (
    <OntologyMapHeader
      scopeDocument={scopeDocument}
      fromMap={search.get('from') === 'map'}
    />
  );
  // 시안 OD-10: 판단 권한이 없으면 지도 위에 잠금 상자 하나로 알립니다.
  const readOnly =
    !!model.snapshot &&
    !model.snapshot.scope.permissions.includes('ontology_review');
  const hasNotices = Boolean(
    quickNotice?.phase === 'checking' ||
    quickNotice?.phase === 'failed' ||
    readOnly ||
    (model.error && model.snapshot) ||
    (outdated.length > 0 && !scopedEmpty) ||
    (model.snapshot && incomplete),
  );
  // 조회 안내는 대상 헤더 아래의 작업 면에 표시합니다.
  const workspaceNotices = hasNotices ? (
    <OntologyMapNotices
      readOnly={readOnly}
      quickNotice={quickNotice}
      quickAccept={quickAccept}
      model={model}
      outdated={outdated}
      scopedEmpty={scopedEmpty}
      incomplete={incomplete}
    />
  ) : null;
  // 시안 OD-07: 이 문서의 관계를 모두 판단했으면 끝 화면과 다음 문서를 먼저 보입니다.
  const reviewDone = scopeDocument
    ? reviewDocuments.find(
        (item: OntologyReviewDocument): boolean =>
          item.knowledge.document === scopeDocument &&
          pendingCount(item) === 0 &&
          // 판단한 것이 하나도 없는 문서는 끝 화면 없이 관계 목록을 바로 보입니다.
          item.current.some(
            ({ claim }: OntologyReviewRow): boolean =>
              claim.decision !== 'unreviewed',
          ),
      )
    : undefined;
  // 승인 없이 쓰는 AI 추출 관계도 고치거나 반려할 수 있게 목록을 남깁니다(D-199).
  const reviewListHidden =
    reviewDone?.current.every(
      ({ claim }: OntologyReviewRow): boolean =>
        claim.decision !== 'unreviewed',
    ) ?? false;
  const relationTodo = useRelationTodo(Boolean(reviewDone));
  // 다음 문서는 할 일 목록의 문서별 수에서 고릅니다.
  const todoNext =
    reviewDone &&
    relationTodo?.documents.find(
      (item: { path: string; count: number }): boolean =>
        item.path !== scopeDocument && item.count > 0,
    );
  const reviewNext: ReviewNextDocument | null = todoNext
    ? { document: todoNext.path, pending: todoNext.count }
    : null;
  // 검토 목록은 처음 열 때 만들고, 그 뒤에는 접힘·스크롤 상태를 지키려고 남겨 둡니다.
  const [reviewsOpened, setReviewsOpened] = useState(view === 'reviews');
  if (view === 'reviews' && !reviewsOpened) setReviewsOpened(true);
  return (
    <section className={styles.root} aria-label="온톨로지 탐색">
      {/* 지도를 가리는 작업 화면이 열리면 그 화면의 머리줄 단추만 보입니다(시안 OD-03). */}
      {!pageTaskOpen && headerActions}
      <div className={styles.mapWorkspace} hidden={pageTaskOpen}>
        {!focus && !scopedEmpty && (
          <header
            className={styles.looseHeader}
            data-scoped={Boolean(scopeDocument)}
          >
            {workspaceHeader}
          </header>
        )}
        {/* 읽은 그래프가 없으면 뒤 바탕만 보이지 않도록 본문 자리를 카드로 채웁니다. */}
        {model.error && !model.snapshot && (
          <ErrorState
            title="개념 지도를 불러오지 못했습니다"
            description={model.error.message}
            retryLabel="다시 불러오기"
            onRetry={model.reload}
          />
        )}
        {!focus && hasNotices && (
          <ScreenNotices bleed>{workspaceNotices}</ScreenNotices>
        )}
        {model.loading && !model.snapshot && (
          <EmptyState
            framed
            icon="network"
            title="개념과 관계를 불러오고 있습니다"
          />
        )}
        {/* 시안 OD-09: 문서 하나의 지도가 비어 있으면 그 문서의 관계 추출로 바로 보냅니다. */}
        {!model.loading && !model.error && graph.concepts.length === 0 && (
          <OntologyMapEmpty
            model={model}
            scopeDocument={scopeDocument}
            incomplete={incomplete}
          />
        )}
        {focus && (
          <OntologyMapLayout
            detailsLabel={
              relationPanelOpen
                ? '새 관계'
                : selection?.kind === 'concept'
                  ? '개념 정보'
                  : '관계·속성 상세'
            }
            detailsTitle={
              !relationPanelOpen && selection?.kind === 'concept'
                ? {
                    kicker: ontologyTermLabel(selection.value.entity.type),
                    title: selection.value.entity.label,
                  }
                : null
            }
            closeLabel={relationPanelOpen ? '새 관계 닫기' : '상세 닫기'}
            detailsOpen={relationPanelOpen || inspectorVisible}
            // 시안 OD-02: 새 관계의 ×는 쓰던 내용도 함께 버립니다(따로 ‘초안 버리기’ 단추 없음).
            onCloseDetails={
              relationPanelOpen
                ? (): void => {
                    const draft = drafts.find(
                      (item: OntologyDraft): boolean =>
                        item.kind === 'relation-new' &&
                        item.key === activeDraftKey,
                    );
                    if (draft) discardDraft(draft.key);
                    else closeTask();
                  }
                : closeDetails
            }
            index={
              <OntologyConceptIndex
                query={query}
                setQuery={setQuery}
                hasNotices={hasNotices}
                workspaceNotices={workspaceNotices}
                types={types}
                concepts={concepts}
                focus={focus}
                onPick={relationPanelOpen ? pickRelationConcept : moveFocus}
                graph={graph}
                model={model}
              />
            }
            details={
              <>
                {hasNotices && (
                  <div className={styles.mobileNotices}>{workspaceNotices}</div>
                )}
                {relationPanelOpen && relationStatus}
                <div className="contents" ref={setRelationContainer} />
                <div className={styles.inspector} hidden={relationPanelOpen}>
                  <OntologySelectionDetails
                    selectedAssertion={selectedAssertion}
                    candidate={candidate}
                    policy={policy}
                    loadingBasis={loadingBasis}
                    model={model}
                    beginCorrection={beginCorrection}
                    beginReview={beginReview}
                    detailTab={detailTab}
                    setDetailTab={setDetailTab}
                    basisError={basisError}
                    selection={selection}
                    graph={graph}
                    documents={documents}
                    workspaceActive={workspaceActive}
                    inspectorVisible={inspectorVisible}
                    invalidate={invalidate}
                    selectAssertion={selectAssertion}
                    overview={overview}
                    focus={focus}
                    moveFocus={moveFocus}
                  />
                </div>
              </>
            }
          >
            <div className={styles.graphZone}>
              {missingAssertionFocus ? (
                <>
                  {hasNotices && (
                    <ScreenNotices bleed>{workspaceNotices}</ScreenNotices>
                  )}
                  <div className={styles.empty}>
                    <h2>이 주장의 개념을 현재 지도에서 찾을 수 없습니다</h2>
                    <p>
                      선택한 주장의 근거와 기록은 상세에서 확인할 수 있습니다.
                    </p>
                  </div>
                </>
              ) : (
                <>
                  <OntologyGraphCanvas
                    notices={workspaceNotices}
                    heading={
                      <div className="flex min-w-0 items-center gap-1">
                        <button
                          data-slot="map-control"
                          type="button"
                          className="min-w-0 truncate rounded-sm px-1 font-medium hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-pressed:text-primary"
                          aria-pressed={focusSelected}
                          title="누르면 개념 정보를 열고 닫습니다"
                          onClick={(): void =>
                            focusSelected
                              ? closeDetails()
                              : openConcept(focus, focus.key)
                          }
                        >
                          {focus.entity.label}
                        </button>
                      </div>
                    }
                    memory={graphMemory}
                    graph={graph}
                    focus={focus}
                    documentCounts={documentCounts}
                    documentMap={
                      scopeDocument
                        ? {
                            overview,
                            onLeaveFocus: (): void =>
                              navigateTo({ focus: null }),
                          }
                        : undefined
                    }
                    selectedKey={selectedAssertion?.key || peekKey}
                    selectedConceptKey={selectedConceptKey}
                    coveredRight={inspectorVisible ? 372 : 0}
                    onSelectAssertion={(edge: MapEdge): void => {
                      if (!relationPanelOpen && !inspectorVisible) {
                        setPeekKey(edge.key === peekKey ? null : edge.key);
                        return;
                      }
                      const assertion = graph.assertions.find(
                        (item: MapAssertion): boolean => item.key === edge.key,
                      );
                      if (assertion) selectAssertion(assertion);
                    }}
                    edgePopover={
                      relationPanelOpen
                        ? undefined
                        : (edge: MapEdge): JSX.Element | null => {
                            // 시안 OD-01: 고른 관계선 아래에서 근거 한 줄을 보고 바로 판단으로 갑니다.
                            const assertion = graph.assertions.find(
                              (item: MapAssertion): boolean =>
                                item.key === edge.key,
                            );
                            if (!assertion || edge.key !== peekKey) return null;
                            return (
                              <OntologyEdgeJudgment
                                assertion={assertion}
                                setPeekKey={setPeekKey}
                                selectAssertion={selectAssertion}
                                loadingBasis={loadingBasis}
                                quickSaving={quickSaving}
                                quickAccept={quickAccept}
                                beginReview={beginReview}
                                beginCorrection={beginCorrection}
                                canReview={
                                  !!model.snapshot?.scope.permissions.includes(
                                    'ontology_review',
                                  )
                                }
                              />
                            );
                          }
                    }
                    onSelectConcept={
                      relationPanelOpen
                        ? pickRelationConcept
                        : // 카드를 한 번 누르면 지도 중심은 그대로 두고 오른쪽에 개념 정보만 엽니다.
                          (concept: MapConcept): void =>
                            openConcept(concept, overview ? null : focus.key)
                    }
                    onMoveConcept={moveFocus}
                    onClearSelection={(): void => {
                      setPeekKey(null);
                      if (inspectorOpen && !relationPanelOpen) closeDetails();
                    }}
                  />
                </>
              )}
            </div>
          </OntologyMapLayout>
        )}
      </div>
      {/* 저장 완료는 짧은 알림 하나로만 알립니다(시안 OD-05). */}
      {inspectorOpen && !selection && !model.loading && (
        <div className={styles.error} role="alert">
          <p>
            선택한 개념·관계를 현재 조회에서 찾을 수 없습니다. 이전 버전 또는
            접근 상태를 확인해 주세요.
          </p>
          <KitButton
            variant="outline"
            size="sm"
            type="button"
            onClick={closeDetails}
          >
            지도와 목록으로 돌아가기
          </KitButton>
        </div>
      )}
      {pageTaskOpen && model.error && (
        <div className={styles.error} role="alert">
          {model.error.message}
        </div>
      )}
      {pageTaskOpen && basisLoading}
      {pageTaskOpen && basisFailure}
      {taskKind !== 'relation-new' && targetUnreadable && (
        <WorkspacePage title="대상 확인" onBack={closeTask}>
          {unreadableTarget}
        </WorkspacePage>
      )}
      {reviewsOpened && (
        <OntologyReviewList
          view={view}
          reviewDone={reviewDone}
          scopeDocument={scopeDocument}
          closeTask={closeTask}
          documents={documents}
          reviewNext={reviewNext}
          relationTodo={relationTodo}
          navigateTo={navigateTo}
          reviewListHidden={reviewListHidden}
          basisError={basisError}
          reviewDocuments={reviewDocuments}
          loadingBasis={loadingBasis}
          beginReview={beginReview}
          model={model}
        />
      )}
      {drafts.map((draft: OntologyDraft): JSX.Element | null => {
        // 지도 초점이 잠시 사라져도 문서별 입력과 저장 요청은 같은 초안에 남깁니다.
        if (draft.kind === 'relation-new')
          return (
            <OntologyRelationPanel
              key={draft.key}
              {...draftProps(draft)}
              container={relationContainer}
              onPickerChange={setRelationPicker}
              onChooseDocument={
                scopeDocument
                  ? undefined
                  : (): void => {
                      choosingRelationDocument.current = true;
                      navigateTo({ document: null });
                    }
              }
            />
          );
        if (draft.kind === 'review')
          return (
            <OntologyReviewPage
              key={draft.key}
              {...draftProps(draft)}
              initialAction={draft.action}
            />
          );
        if (draft.kind === 'edit')
          return (
            <OntologyCorrectionPage
              key={draft.key}
              {...draftProps(draft)}
              onRestart={(): void =>
                discardDraft(draft.key, draft.basis.assertion.document)
              }
            />
          );
        return null;
      })}
      {cleanupWorkspaces.map((entry: CleanupWorkspace): JSX.Element => (
        <OntologyCleanupPage
          key={entry.document}
          scope={entry.scope}
          documents={
            documents.some(
              (item: DocumentKnowledge): boolean =>
                item.document === entry.document,
            )
              ? documents
              : entry.documents
          }
          incomplete={incomplete}
          selectedDocument={entry.document}
          onDocumentChange={(document: string): void =>
            navigateTo({ document })
          }
          open={
            view === 'cleanup' &&
            entry.document === cleanupDocument &&
            !scopeLost
          }
          onClose={closeTask}
          onChanged={(): void => {
            void model.refreshDocument(entry.document);
          }}
          onInvalidate={invalidate}
        />
      ))}
      {view === 'cleanup' && !cleanupDocument && !model.loading && (
        <WorkspacePage title="Clean Up" onBack={closeTask}>
          <p>
            정리할 문서가 없습니다.{' '}
            <Link to="/documents">문서 목록에서 확인</Link>
          </p>
        </WorkspacePage>
      )}
      {!taskOpen && drafts.length > 0 && !scopeLost && (
        <OntologyDraftShelf
          drafts={drafts}
          navigateTo={navigateTo}
          scopeDocument={scopeDocument}
        />
      )}
    </section>
  );
}
