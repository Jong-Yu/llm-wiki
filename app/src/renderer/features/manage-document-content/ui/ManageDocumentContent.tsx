import { Button } from '@renderer/shared/ui/Button';
import { documentDisplayName } from '@renderer/domains/documents';
import { Icon } from '@renderer/shared/ui/Icon';
import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import type { JSX, ReactNode } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router';
import {
  documentBodyStartLine,
  matchDocumentEvidence,
  readDocumentEvidence,
} from '@renderer/shared/lib/documentEvidence';
import type {
  DocumentEvidenceLocation,
  DocumentEvidenceMatch,
} from '@renderer/shared/lib/documentEvidence';
import { ConnectionNotice } from '@renderer/shared/ui/PageNotice';
import { StatusNotice } from '@renderer/shared/ui/StatusNotice';
import { PropertyItem } from '@renderer/shared/ui/PropertyItem';
import { PropertyList } from '@renderer/shared/ui/PropertyList';
import { useAiConnection } from '@renderer/platform/aiConnection';
import {
  documentTitleKey,
  useRouteTitles,
  rememberDocumentTitles,
  seenDocumentHeading,
  useRouteTitle,
} from '@renderer/shared/lib/routeTitle';
import { useWorkspaceActivity } from '@renderer/shared/lib/workspaceActivity';
import { recordRecentDocument } from '@renderer/shared/lib/recentDocuments';
import { useDocumentContent } from '../model/useDocumentContent';
import { useDocumentEditing } from '../model/useDocumentEditing';
import { useDocumentExtraction } from '../model/useDocumentExtraction';
import { useDocumentHistory } from '../model/useDocumentHistory';
import { contentDraftKey } from '../model/documentDraft';
import { authorshipLabel } from '../model/documentMetadata';
import { readDocumentRelations } from '../api/documentContent.api';
import type {
  ContentSession,
  DocumentRelationRow,
  DocumentRelations,
  DocumentRelationStatus,
} from '../api/documentContent.api';
import {
  CheckIcon,
  InfoIcon,
  NetworkIcon,
  PencilIcon,
  TriangleAlertIcon,
  XIcon,
} from 'lucide-react';
import { cn } from '@renderer/shared/lib/cn';
import { formatTimestamp } from '@renderer/shared/lib/formatTimestamp';
import { relationPredicateLabel } from '@renderer/shared/lib/relationPredicateLabels';
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge as KitBadge,
  Button as KitButton,
  EmptyState,
  Hint,
  LoadingProse,
  PermissionNotice,
  Separator,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '@renderer/shared/ui/kit';
import { DocumentInfoEditor } from './DocumentInfoEditor';
import { DocumentMarkdown } from './DocumentMarkdown';
import { DocumentEditor, DocumentEditorActions } from './DocumentEditor';
import { HeaderActions } from '@renderer/shared/lib/headerActions';
import {
  DocumentVersionList,
  DocumentVersionView,
} from './DocumentVersionHistory';
import {
  DocumentExtractionBanner,
  DocumentExtractionButton,
} from './DocumentExtraction';
import chips from './DocumentChips.module.scss';
import styles from './ManageDocumentContent.module.scss';

function formatWikiSize(bytes: number): string {
  return (
    (bytes / 1024).toLocaleString('ko-KR', { maximumFractionDigits: 1 }) + ' KB'
  );
}

type ManageDocumentContentProps = {
  path: string;
  /** 문서가 없을 때(404) 그릴 안내입니다. 비슷한 이름·휴지통은 문서 목록 기능이 찾으므로 페이지가 넣어 줍니다. */
  renderMissing?: (path: string, retry: () => void) => ReactNode;
} & DocumentTabs;
type LoadedDocumentProps = DocumentTabs & {
  session: ContentSession;
  onInvalidated: () => void;
  refreshing: boolean;
  refreshError: string | null;
};

/** 제목 옆 관계 상태 표시입니다(시안 DH: ‘관계 최신’·‘관계 다시 추출 필요’). */
function relationBadge(
  checked: boolean,
  status: DocumentRelationStatus,
): {
  label: string;
  variant: 'success' | 'warning' | 'neutral' | 'destructive';
} {
  if (!checked) return { label: '관계 확인 중', variant: 'neutral' };
  return status === 'stale'
    ? { label: '관계 다시 추출 필요', variant: 'warning' }
    : status === 'ready'
      ? { label: '관계 최신', variant: 'success' }
      : status === 'missing'
        ? { label: '관계 추출 필요', variant: 'neutral' }
        : { label: '관계 상태 확인 불가', variant: 'destructive' };
}

/** 관계 탭의 판단 표시입니다. 원문 근거가 있는 관계는 승인 없이 쓰므로 ‘AI 추출’로 표시합니다(D-199). */
function decisionBadge(row: DocumentRelationRow): {
  label: string;
  variant: 'success' | 'neutral' | 'info' | 'destructive' | 'outline';
} {
  switch (row.decision) {
    case 'accept':
      return { label: '승인', variant: 'success' };
    case 'edit':
      return { label: '수정', variant: 'success' };
    case 'defer':
      return { label: '보류', variant: 'neutral' };
    case 'reject':
      return { label: '반려', variant: 'destructive' };
    default:
      return row.candidate
        ? { label: '판단 대기', variant: 'info' }
        : { label: 'AI 추출', variant: 'outline' };
  }
}

type DocumentTabs = {
  /** 원본 탭 안에 그릴 화면입니다. feature끼리 참조하지 않도록 페이지가 넣어 줍니다. */
  renderSource?: (
    sourceId: string,
    version: string,
    onVersionChange: (version: string) => void,
  ) => ReactNode;
  /** 머리줄의 ‘원본 파일이름’입니다. 없으면 ‘원본 연결됨’을 보입니다. */
  renderSourceName?: (sourceId: string, version: string) => ReactNode;
  /** 등록 진행 탭 안에 그릴 화면입니다. */
  renderProgress?: (
    document: string,
    sourceId: string | null,
    sourceVersion: string | null,
  ) => ReactNode;
  /** 등록 진행 탭 이름 옆의 상태 표시(시안 DH)입니다. */
  renderProgressBadge?: (
    document: string,
    sourceId: string | null,
    sourceVersion: string | null,
  ) => ReactNode;
};

/** 인증 범위가 확인된 문서의 본문·원본·버전과 관계 상태를 탭 없이 조합합니다. */
function LoadedDocument({
  session,
  onInvalidated,
  refreshing,
  refreshError,
  renderSource,
  renderSourceName,
  renderProgress,
  renderProgressBadge,
}: LoadedDocumentProps): JSX.Element {
  const model = useDocumentEditing({ current: session.current, onInvalidated });
  const active = useWorkspaceActivity();
  const { userId, tenant } = session.current.access;
  const openedDocument = session.current.document;
  useEffect((): void => {
    recordRecentDocument(userId, tenant, openedDocument);
  }, [userId, tenant, openedDocument]);
  const location = useLocation();
  const handledReceipt = useRef(model.receipt);
  const [parameters, setParameters] = useSearchParams();
  const editing = parameters.get('mode') === 'edit';
  const conflictPreview =
    editing && model.draft.phase === 'conflict' && !model.draft.latest;
  const versionId = editing ? null : parameters.get('version');
  const against =
    parameters.get('against') === 'current' ? 'current' : 'previous';
  const wasActive = useRef(active);
  const refreshOnReturn = useEffectEvent((): void => {
    if (active && !editing) void model.refreshCurrent('return');
  });
  useEffect((): void => {
    const returned = active && !wasActive.current;
    wasActive.current = active;
    if (returned) refreshOnReturn();
  }, [active]);
  useEffect((): (() => void) => {
    const refresh = (): void => refreshOnReturn();
    window.addEventListener('focus', refresh);
    return (): void => window.removeEventListener('focus', refresh);
  }, []);
  /** 편집 모드와 선택한 버전을 주소에 보존하며 본문 초안은 기존 범위별 모델이 유지합니다. */
  function updateParameters(change: (next: URLSearchParams) => void): void {
    const next = new URLSearchParams(parameters);
    change(next);
    setParameters(next);
  }
  /** 편집의 종료는 초안을 폐기하지 않고 같은 문서 읽기로 복귀합니다. */
  function setEditing(value: boolean): void {
    updateParameters((next: URLSearchParams): void => {
      next.delete('version');
      next.delete('against');
      if (value) next.set('mode', 'edit');
      else next.delete('mode');
    });
  }
  /** 버전을 고르면 기본으로 바로 앞 버전과 비교합니다. */
  function selectVersion(historyId: string | null): void {
    updateParameters((next: URLSearchParams): void => {
      next.delete('against');
      if (historyId) next.set('version', historyId);
      else next.delete('version');
    });
  }
  function setAgainst(value: 'previous' | 'current'): void {
    updateParameters((next: URLSearchParams): void => {
      if (value === 'current') next.set('against', 'current');
      else next.delete('against');
    });
  }
  useEffect((): void => {
    if (model.receipt && model.receipt !== handledReceipt.current && active) {
      handledReceipt.current = model.receipt;
      // 저장 직후 다른 판본이 확인되면 비교 화면에서 재반영을 기다립니다.
      if (model.draft.phase === 'conflict') return;
      const next = new URLSearchParams(parameters);
      next.delete('mode');
      next.delete('version');
      next.delete('against');
      setParameters(next, { replace: true });
    }
  }, [model.receipt, model.draft.phase, active, parameters, setParameters]);
  const dirty =
    model.info.dirty ||
    model.draft.content !== model.draft.base.content ||
    model.draft.phase !== 'edit' ||
    model.draft.metadata !== undefined ||
    model.draft.mergedMetadata !== undefined ||
    model.draft.latest !== null ||
    model.draft.preserved.length > 0;
  const restoreDisabledReason = !session.canWrite
    ? '읽기 전용 권한에서는 버전을 복원할 수 없습니다.'
    : dirty
      ? '미저장 초안을 먼저 저장하고 복원할 버전을 다시 비교해 주세요.'
      : model.busy
        ? '진행 중인 작업을 확인하고 있습니다.'
        : model.restoration !== null
          ? '현재 본문 다시 확인 후 복원할 버전을 다시 비교해 주세요.'
          : null;
  const current = model.current;
  const evidenceLocation = useMemo(
    (): DocumentEvidenceLocation | null =>
      readDocumentEvidence(parameters, location.state, current.document),
    [parameters, location.state, current.document],
  );
  const evidenceMatch = useMemo(
    (): DocumentEvidenceMatch | null =>
      evidenceLocation
        ? matchDocumentEvidence(
            {
              document: current.document,
              revision: current.revision,
              content: current.content,
              body: current.body,
              bodyStartLine: current.bodyStartLine,
            },
            evidenceLocation,
          )
        : null,
    [
      current.document,
      current.revision,
      current.content,
      current.body,
      current.bodyStartLine,
      evidenceLocation,
    ],
  );
  const history = useDocumentHistory({ current, onInvalidated });
  /** 다른 창에서 저장했으면 현재 판본을 먼저 갱신합니다. 새 판본의 목록은 아래 효과가 읽습니다. */
  async function retryHistory(): Promise<void> {
    if (history.error?.code === 'catalog_changed') {
      const revision = await model.refreshCurrent('history');
      if (revision !== current.revision) return;
    }
    await history.load(null);
  }
  const extraction = useDocumentExtraction({ current, onInvalidated });
  const [relations, setRelations] = useState<{
    revision: string;
    value: DocumentRelations;
  } | null>(null);
  const [relationRequest, setRelationRequest] = useState(0);
  /** 본문 판본이 그대로여도 검토 판단과 추출 결과는 달라질 수 있습니다. */
  function refreshRelations(): void {
    setRelationRequest((request: number): number => request + 1);
  }
  useEffect((): (() => void) | undefined => {
    if (!active) return;
    let cancelled = false;
    window.addEventListener('focus', refreshRelations);
    window.addEventListener('wiki-data-changed', refreshRelations);
    void readDocumentRelations(current).then(
      (value: DocumentRelations): void => {
        if (!cancelled) setRelations({ revision: current.revision, value });
      },
    );
    return (): void => {
      cancelled = true;
      setRelations(null);
      window.removeEventListener('focus', refreshRelations);
      window.removeEventListener('wiki-data-changed', refreshRelations);
    };
  }, [
    active,
    current,
    relationRequest,
    extraction.state.execution?.local.status,
  ]);
  // 버전 칩이 저장 이력 수를 항상 보여 주도록 본문 버전이 바뀔 때마다 목록을 읽습니다.
  const loadHistory = useEffectEvent((): void => {
    void history.load(null);
  });
  useEffect((): void => {
    loadHistory();
  }, [current.revision]);
  const selectFromLocation = useEffectEvent((historyId: string): void => {
    // 다음 이력 페이지를 읽으면 이미 선택한 버전의 바로 앞 버전도 비교할 수 있습니다.
    if (
      history.selected?.history_id !== historyId ||
      history.previous?.status === 'unavailable'
    )
      void history.select(historyId);
  });
  useEffect((): void => {
    if (versionId && history.page) selectFromLocation(versionId);
  }, [versionId, history.page]);
  const query = `?path=${encodeURIComponent(current.document)}`;
  const source = current.metadata?.source;
  const sourceRef =
    source &&
    typeof source === 'object' &&
    !Array.isArray(source) &&
    typeof source.id === 'string' &&
    typeof source.version === 'string'
      ? { id: source.id, version: source.version }
      : null;
  // 탭은 주소(view=source·progress·relations)에 남겨 뒤로가기로 돌아올 수 있게 합니다.
  const requestedView = parameters.get('view');
  const view: 'body' | 'source' | 'progress' | 'relations' =
    editing || versionId
      ? 'body'
      : requestedView === 'source' && sourceRef
        ? 'source'
        : requestedView === 'progress' || requestedView === 'relations'
          ? requestedView
          : 'body';
  const sourceVersion = parameters.get('sourceVersion') ?? sourceRef?.version;
  const panelOpen = parameters.get('panel') === 'info' && !editing;
  function changeView(value: string): void {
    updateParameters((next: URLSearchParams): void => {
      next.delete('sourceVersion');
      if (value === 'body') next.delete('view');
      else next.set('view', value);
      // 원본 탭은 이 문서가 만들어진 판본을 주소에 고정해서 엽니다.
      if (value === 'source' && sourceRef)
        next.set('sourceVersion', sourceRef.version);
    });
  }
  // 이전 주소(tab=history/original/analysis)는 새 구성으로 옮겨 기존 링크가 깨지지 않게 합니다.
  const legacyTab = parameters.get('tab');
  const migrateLegacy = useEffectEvent((): void => {
    const next = new URLSearchParams(parameters);
    next.delete('tab');
    const historyId = next.get('historyId');
    next.delete('historyId');
    if (legacyTab === 'history' && historyId) next.set('version', historyId);
    if (legacyTab === 'original' && sourceRef) next.set('view', 'source');
    setParameters(next, { replace: true });
  });
  useEffect((): void => {
    if (legacyTab !== null) migrateLegacy();
  }, [legacyTab]);
  const description =
    typeof current.metadata?.description === 'string'
      ? current.metadata.description
      : '';
  const tags = Array.isArray(current.metadata?.tags)
    ? current.metadata.tags.filter(
        (value: unknown): value is string => typeof value === 'string',
      )
    : [];
  const bytes = new TextEncoder().encode(current.content).byteLength;
  const relationChecked = relations?.revision === current.revision;
  const aiRequired = useAiConnection().status === 'required';
  const displayName = documentDisplayName(
    current.document,
    typeof current.metadata?.title === 'string'
      ? current.metadata.title
      : undefined,
  );
  // 이미 읽은 제목을 위치 경로·탭 제목에 알립니다.
  useRouteTitle(documentTitleKey(current.document), displayName);
  useEffect((): void => {
    rememberDocumentTitles([[current.document, displayName]]);
  }, [current.document, displayName]);
  const extractionBlocked =
    !session.canExtract || model.restoration !== null || editing;
  const relationStatus = relationChecked ? relations.value.status : 'unknown';
  const relationValue =
    relationChecked && relationStatus !== 'unknown'
      ? relations.value
      : undefined;
  const relationNeedsRun =
    relationStatus === 'stale' || relationStatus === 'missing';
  // 할 일의 ‘관계 추출’(시안 TD-04)은 extract=1로 이 화면을 열고, 관계 상태를 읽은 뒤 한 번만 추출을 시작합니다.
  const extractRequested = parameters.get('extract') === '1';
  const startRequestedExtraction = useEffectEvent((): void => {
    const next = new URLSearchParams(parameters);
    next.delete('extract');
    setParameters(next, { replace: true });
    if (
      relationNeedsRun &&
      !extractionBlocked &&
      !aiRequired &&
      extraction.canPrepare
    )
      void extraction.run();
  });
  useEffect((): void => {
    if (active && extractRequested && relationChecked)
      startRequestedExtraction();
  }, [active, extractRequested, relationChecked]);
  const bodyText = (current.body ?? current.content).trim();
  const badge = relationBadge(relationChecked, relationStatus);
  const pendingCount =
    relationValue?.rows.filter(
      (row: DocumentRelationRow): boolean =>
        row.candidate && row.decision === 'unreviewed',
    ).length ?? 0;
  const updatedRecord =
    current.authorship?.status === 'recorded'
      ? current.authorship.updated
      : null;
  const updatedAt =
    updatedRecord && typeof updatedRecord.recorded_at === 'string'
      ? updatedRecord.recorded_at
      : null;
  const versionCount = history.page?.complete
    ? history.page.items.length + 1
    : null;
  return (
    <div
      className={cn(
        styles.root,
        panelOpen &&
          'grid grid-cols-1 items-start gap-6 @min-[900px]/workspace:grid-cols-[minmax(0,1fr)_344px]',
      )}
      data-layout={editing ? 'work' : 'reading'}
    >
      <div className="grid min-w-0 gap-4">
        {!editing && refreshing && (
          <p role="status" className="sr-only">
            최신 본문을 확인하고 있습니다.
          </p>
        )}
        {!editing && refreshError && (
          <Alert variant="destructive">
            <AlertTitle>최신 본문을 확인하지 못했습니다</AlertTitle>
            <AlertDescription role="alert">{refreshError}</AlertDescription>
          </Alert>
        )}
        {!editing && aiRequired && (
          <ConnectionNotice
            kind="ai-required"
            action={
              <Link className={styles.button} to="/settings?section=ai">
                AI 연결하기
              </Link>
            }
          />
        )}
        <HeaderActions>
          {conflictPreview ? (
            <KitButton
              variant="outline"
              disabled={model.busy}
              onClick={(): void => setEditing(false)}
            >
              읽기로
            </KitButton>
          ) : editing ? (
            <DocumentEditorActions
              model={model}
              onClose={(): void => setEditing(false)}
            />
          ) : (
            <>
              {!session.canWrite && (
                <KitBadge variant="neutral">
                  읽기 전용 · 편집 권한 없음
                </KitBadge>
              )}
              {session.canWrite && dirty && (
                <span className="flex items-center gap-1 text-sm text-muted-foreground">
                  <span className="inline-block size-2 rounded-full bg-warning" />
                  미저장 초안 있음
                </span>
              )}
              <Hint label="문서 정보 · 버전">
                <KitButton
                  variant="outline"
                  size="icon"
                  aria-label="문서 정보"
                  aria-pressed={panelOpen}
                  onClick={(): void =>
                    updateParameters((next: URLSearchParams): void => {
                      if (panelOpen) next.delete('panel');
                      else next.set('panel', 'info');
                    })
                  }
                >
                  <InfoIcon />
                </KitButton>
              </Hint>
              {session.canWrite && (
                <>
                  <Button
                    variant={relationNeedsRun ? 'surface' : 'primary'}
                    type="submit"
                    disabled={
                      model.busy ||
                      model.restoration !== null ||
                      versionId !== null
                    }
                    onClick={(): void => {
                      setEditing(true);
                    }}
                  >
                    <Icon name="pencil" /> 본문 편집
                  </Button>
                  <DocumentExtractionButton
                    model={extraction}
                    disabled={extractionBlocked}
                    relationStatus={relationStatus}
                  />
                </>
              )}
            </>
          )}
        </HeaderActions>
        {!editing && !session.canWrite && <PermissionNotice what="본문 편집" />}
        <header className="grid gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-semibold" data-slot="title">
              {displayName}
            </h1>
            <KitBadge variant={badge.variant}>
              {badge.variant === 'success' && <CheckIcon />}
              {badge.label}
            </KitBadge>
          </div>
          <p className="text-sm text-muted-foreground">
            Markdown · {formatWikiSize(bytes)}
            {versionCount ? ` · 버전 ${versionCount}` : ''}
            {/* 시안 DH-01: ‘2026.11.26 19:52 수정 · 원본 센서-점검-기준.pdf’ */}
            {updatedAt ? ` · ${formatTimestamp(updatedAt)} 수정` : ''}
            {sourceRef && (
              <>
                {' · '}
                {renderSourceName
                  ? renderSourceName(sourceRef.id, sourceRef.version)
                  : '원본 연결됨'}
              </>
            )}
          </p>
        </header>
        <Tabs
          value={view}
          onValueChange={changeView}
          className="grid min-w-0 gap-4"
        >
          <TabsList className="max-w-full overflow-x-auto overflow-y-hidden [scrollbar-width:none]">
            <TabsTrigger value="body">본문</TabsTrigger>
            {sourceRef && (
              <TabsTrigger value="source" disabled={editing || !!versionId}>
                원본
              </TabsTrigger>
            )}
            <TabsTrigger value="progress" disabled={editing || !!versionId}>
              등록 진행
              {renderProgressBadge?.(
                current.document,
                sourceRef?.id ?? null,
                sourceRef?.version ?? null,
              )}
            </TabsTrigger>
            <TabsTrigger value="relations" disabled={editing || !!versionId}>
              관계
              {relationValue && relationValue.rows.length > 0 && (
                <KitBadge variant="neutral" className="px-1">
                  {relationValue.rows.length}
                </KitBadge>
              )}
            </TabsTrigger>
          </TabsList>
          <TabsContent value="body" className="mt-0 grid gap-4">
            {!editing && !versionId && relationStatus === 'stale' && (
              <Alert variant="warning">
                <TriangleAlertIcon />
                <AlertTitle>
                  본문이 바뀌어 관계를 다시 추출해야 합니다
                </AlertTitle>
                <AlertDescription>
                  지금 관계는 이전 버전 본문 기준입니다.
                </AlertDescription>
              </Alert>
            )}
            {model.receipt && (
              <StatusNotice
                tone={
                  model.receipt.cleanup_failures.length > 0 ||
                  model.receipt.audit_status === 'pending_reconcile'
                    ? 'warning'
                    : 'success'
                }
                title={
                  model.receipt.restored_from
                    ? '버전 복원 완료'
                    : model.receipt.changed
                      ? '본문 저장 완료'
                      : '변경 사항 없음'
                }
              >
                {model.receipt.changed
                  ? '관계를 갱신하려면 재추출해 주세요.'
                  : '저장된 본문과 같습니다.'}
                {model.receipt.cleanup_failures.length > 0 && (
                  <p>
                    저장 후 임시 파일 정리 경고{' '}
                    {model.receipt.cleanup_failures.length}개가 있습니다. 저장은
                    완료되었으므로 반복하지 마세요.
                  </p>
                )}
                {model.receipt.audit_status === 'pending_reconcile' && (
                  <p>
                    본문은 저장되었으며 작성 기록은 확인 대기 중입니다. 다시
                    저장하지 마세요.
                  </p>
                )}
              </StatusNotice>
            )}
            {model.restoration !== null && (
              <StatusNotice
                tone={model.restoration === 'saved' ? 'success' : 'warning'}
                title={
                  model.restoration === 'pending'
                    ? '버전을 복원하고 있습니다'
                    : model.restoration === 'saved'
                      ? '복원한 현재 본문 확인 필요'
                      : model.restoration === 'conflict'
                        ? '복원 전에 본문이 변경되었습니다'
                        : '복원 완료 여부 확인 필요'
                }
              >
                <p>
                  {model.restoration === 'saved'
                    ? '복원 저장은 완료되었습니다. 아래 본문은 아직 복원 전일 수 있으므로 현재 본문을 다시 확인해 주세요.'
                    : '화면에서 비교한 버전을 기준으로 처리합니다. 현재 본문을 다시 읽어도 복원을 자동으로 실행하지 않습니다.'}
                </p>
                {model.restoration !== 'pending' && (
                  <Button
                    variant="surface"
                    type="submit"

                    disabled={model.busy}
                    onClick={(): void => {
                      void model.checkRestoration();
                    }}
                  >
                    현재 본문 다시 확인
                  </Button>
                )}
              </StatusNotice>
            )}
            {!editing && model.error && (
              <StatusNotice tone="warning" title="문서 상태를 확인해 주세요">
                {model.error.message}
              </StatusNotice>
            )}
            {!editing && history.error && (
              <StatusNotice
                tone={versionId ? 'error' : 'warning'}
                title={
                  versionId
                    ? '버전을 불러오지 못했습니다'
                    : '버전 목록을 불러오지 못했습니다'
                }
              >
                {history.error.message}
                <Button
                  variant="surface"
                  type="submit"

                  disabled={history.busy || model.busy}
                  onClick={(): void => {
                    void retryHistory();
                  }}
                >
                  다시 불러오기
                </Button>
              </StatusNotice>
            )}
            {current.authorship?.status === 'pending_reconcile' &&
              model.receipt?.audit_status !== 'pending_reconcile' && (
                <StatusNotice tone="warning" title="작성 기록 확인 중">
                  본문은 저장되었으며 작성 기록은 확인 대기 중입니다. 다시
                  저장하지 마세요.
                </StatusNotice>
              )}
            {!editing && (
              <DocumentExtractionBanner model={extraction} current={current} />
            )}
            {!editing && !versionId && evidenceMatch && (
              <StatusNotice
                tone={evidenceMatch.status === 'matched' ? 'info' : 'warning'}
                title={
                  evidenceMatch.status === 'matched'
                    ? `${evidenceLocation?.answerCitation ? `답변 근거 [${evidenceLocation.answerCitation}]` : '근거 위치'} · ${evidenceMatch.startLine}${evidenceMatch.endLine !== evidenceMatch.startLine ? `–${evidenceMatch.endLine}` : ''}행`
                    : evidenceMatch.status === 'changed'
                      ? '근거가 기록된 뒤 문서가 변경되었습니다'
                      : '기록된 근거 위치를 찾지 못했습니다'
                }
              >
                {evidenceMatch.status === 'matched'
                  ? '선택한 근거의 원문 위치를 표시합니다.'
                  : evidenceMatch.status === 'changed'
                    ? evidenceLocation?.answerCitation
                      ? '현재 본문은 답변에 사용한 판본과 다릅니다. 채팅에서 원래 인용문을 확인해 주세요.'
                      : '현재 본문은 관계에 연결된 판본과 다릅니다. 관계 상세에서 근거를 다시 확인해 주세요.'
                    : '현재 본문에서 행과 인용이 일치하지 않아 위치를 강조하지 않았습니다.'}
              </StatusNotice>
            )}
            {editing ? (
              <>
                <DocumentEditor model={model} />
                {conflictPreview && (
                  <section
                    className={styles.documentBody}
                    aria-label="수정 전 문서 본문"
                  >
                    <DocumentMarkdown
                      content={current.body ?? current.content}
                      bodyStartLine={documentBodyStartLine(current)}
                      evidence={null}
                      evidenceKey={location.key}
                      active={active}
                    />
                  </section>
                )}
              </>
            ) : versionId ? (
              <DocumentVersionView
                current={current}
                model={history}
                selectedId={versionId}
                against={against}
                onAgainst={setAgainst}
                onClose={(): void => selectVersion(null)}
                restoreDisabledReason={restoreDisabledReason}
                onRestore={model.restore}
              />
            ) : bodyText === '' ||
              (bodyText === `# ${displayName}` &&
                evidenceMatch?.status !== 'matched') ? (
              <EmptyState
                icon={InfoIcon}
                title="본문이 비어 있습니다"
                description="원본에서 글을 만들지 못했거나 모두 지운 상태입니다."
              >
                {session.canWrite && (
                  <KitButton
                    variant="outline"
                    disabled={model.busy || model.restoration !== null}
                    onClick={(): void => setEditing(true)}
                  >
                    <PencilIcon />
                    본문 쓰기
                  </KitButton>
                )}
              </EmptyState>
            ) : (
              <section className={styles.documentBody} aria-label="문서 본문">
                <DocumentMarkdown
                  content={current.body ?? current.content}
                  displayName={displayName}
                  bodyStartLine={documentBodyStartLine(current)}
                  evidence={evidenceMatch}
                  evidenceKey={location.key}
                  active={active}
                />
              </section>
            )}
          </TabsContent>
          {sourceRef && renderSource && view === 'source' && (
            <TabsContent value="source" className="mt-0">
              {renderSource(
                sourceRef.id,
                sourceVersion ?? sourceRef.version,
                (version: string): void =>
                  updateParameters((next: URLSearchParams): void => {
                    next.set('sourceVersion', version);
                  }),
              )}
            </TabsContent>
          )}
          {view === 'progress' && (
            <TabsContent value="progress" className="mt-0">
              {renderProgress?.(
                current.document,
                sourceRef?.id ?? null,
                sourceRef?.version ?? null,
              )}
            </TabsContent>
          )}
          <TabsContent value="relations" className="mt-0 grid gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm text-muted-foreground">
                {relationValue
                  ? `개념 ${relationValue.entityCount} · 관계 ${relationValue.rows.length} · 판단 대기 ${pendingCount}`
                  : !relationChecked && '관계를 확인하고 있습니다'}
              </span>
              <KitButton
                size="sm"
                variant="outline"
                className="ml-auto"
                asChild
              >
                <Link to={`/ontology${query}`}>
                  <NetworkIcon />
                  지도에서 보기
                </Link>
              </KitButton>
              <KitButton size="sm" variant="outline" asChild>
                <Link to="/review">할 일에서 판단</Link>
              </KitButton>
            </div>
            {relationChecked && relationStatus === 'unknown' ? (
              <StatusNotice tone="warning" title="관계를 불러오지 못했습니다">
                <KitButton
                  size="sm"
                  variant="outline"
                  onClick={refreshRelations}
                >
                  관계 다시 확인
                </KitButton>
              </StatusNotice>
            ) : relationValue && relationValue.rows.length === 0 ? (
              <EmptyState
                icon={NetworkIcon}
                title={
                  relationValue.status === 'missing'
                    ? '아직 관계를 추출하지 않았습니다'
                    : '관계가 없습니다'
                }
                description="‘관계 추출’을 실행하면 본문에서 개념과 관계를 찾습니다."
              />
            ) : (
              <ul
                aria-label="이 문서의 관계"
                className="divide-y rounded-lg border"
              >
                {relationValue?.rows.map(
                  (row: DocumentRelationRow): JSX.Element => {
                    const decision = decisionBadge(row);
                    return (
                      <li
                        key={row.key}
                        className="flex items-center gap-3 px-4 py-3"
                      >
                        <span className="min-w-0 flex-1 truncate text-sm font-medium">
                          {row.subject} →{' '}
                          {relationPredicateLabel(row.predicate)} → {row.object}
                        </span>
                        <KitBadge variant={decision.variant}>
                          {decision.label}
                        </KitBadge>
                      </li>
                    );
                  },
                )}
              </ul>
            )}
          </TabsContent>
        </Tabs>
      </div>
      {panelOpen && (
        <aside
          aria-label="문서 정보"
          className="grid grid-cols-1 content-start gap-4 border-t pt-4 @min-[900px]/workspace:sticky @min-[900px]/workspace:top-[calc(-1*var(--page-gutter,24px))] @min-[900px]/workspace:-my-[var(--page-gutter,24px)] @min-[900px]/workspace:-mr-[var(--page-gutter,24px)] @min-[900px]/workspace:min-h-[calc(100vh-120px)] @min-[900px]/workspace:border-t-0 @min-[900px]/workspace:border-l @min-[900px]/workspace:bg-card @min-[900px]/workspace:p-4"
        >
          <div className="flex items-start gap-2">
            <div className="grid flex-1">
              <h2 className="m-0 text-lg font-semibold">문서 정보</h2>
              <p className="m-0 text-xs text-muted-foreground">
                속성 · 원본 · 버전
              </p>
            </div>
            <KitButton
              variant="ghost"
              size="icon-sm"
              aria-label="문서 정보 닫기"
              onClick={(): void =>
                updateParameters((next: URLSearchParams): void => {
                  next.delete('panel');
                })
              }
            >
              <XIcon />
            </KitButton>
          </div>
          {/* 시안 DH-04: 머리 아래 줄을 긋고, 이름 칸은 100px로 둡니다. */}
          <Separator />
          {session.canWrite && model.info.draft ? (
            <DocumentInfoEditor model={model.info} />
          ) : (
            session.canWrite &&
            !editing &&
            !!current.documentId && (
              // D-186 6번 A안: 본문 편집에서 뺀 제목·태그·설명은 여기서 고칩니다.
              <KitButton
                size="sm"
                variant="outline"
                className="w-fit"
                disabled={model.busy || dirty}
                onClick={(): void => model.info.begin(current)}
              >
                <PencilIcon />
                제목·태그·설명 고치기
              </KitButton>
            )
          )}
          <PropertyList className="[grid-template-columns:100px_minmax(0,1fr)]!">
            <PropertyItem
              label="설명"
              valueClassName={description ? undefined : chips.muted}
            >
              {description || '없음'}
            </PropertyItem>
            <PropertyItem
              label="태그"
              valueClassName={tags.length > 0 ? undefined : chips.muted}
            >
              {/* 시안 DH-04: 태그는 칩으로 보입니다. 형식·크기는 제목 아래 줄과 같아 빼었습니다. */}
              {tags.length > 0 ? (
                <span className="flex flex-wrap gap-1">
                  {tags.map((tag: string): JSX.Element => (
                    <KitBadge key={tag} variant="neutral">
                      {tag}
                    </KitBadge>
                  ))}
                </span>
              ) : (
                '없음'
              )}
            </PropertyItem>
            <PropertyItem label="원본">
              {current.metadata?.source
                ? '변환 당시 버전 연결됨'
                : '연결된 원본 없음'}
            </PropertyItem>
            <PropertyItem label="작성">
              {authorshipLabel(current.authorship, session.principal)}
            </PropertyItem>
            <PropertyItem label="저장 위치">{current.document}</PropertyItem>
          </PropertyList>
          <Separator />
          <DocumentVersionList
            model={history}
            authorship={current.authorship}
            selectedId={versionId}
            onSelect={selectVersion}
          />
        </aside>
      )}
    </div>
  );
}

/** 문서 선택·읽기 실패를 빈 본문과 구분하고 확인된 문서만 편집 흐름에 넘깁니다. */
export function ManageDocumentContent({
  path,
  renderSource,
  renderSourceName,
  renderProgress,
  renderProgressBadge,
  renderMissing,
}: ManageDocumentContentProps): JSX.Element {
  const [parameters] = useSearchParams();
  const title = useRouteTitles().get(documentTitleKey(path));
  const model = useDocumentContent(path, parameters.get('mode') === 'edit');
  if (!path)
    return (
      <div className={styles.state}>
        <span className={styles.documentSymbol}>
          <Icon name="file-text" size={24} />
        </span>
        <h1>읽을 문서를 선택해 주세요</h1>
        <Link className={styles.button} to="/documents">
          문서 목록으로
        </Link>
      </div>
    );
  // 불러오는 동안에도 문서 이름 · 탭을 먼저 보이고 본문 자리만 뼈대로 둡니다(시안 DH-10).
  if (model.state.status === 'loading') {
    const heading = seenDocumentHeading(path);
    const state = heading?.graphStatus;
    const badge = relationBadge(
      !!state && state !== 'unknown',
      state ?? 'unknown',
    );
    return (
      <div
        className="grid gap-4"
        role="status"
        aria-busy="true"
        aria-label="본문을 불러오고 있습니다"
      >
        <header className="grid gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-semibold" data-slot="title">
              {documentDisplayName(path, title)}
            </h1>
            <KitBadge variant={badge.variant} title="마지막 문서 목록 기준">
              {badge.variant === 'success' && <CheckIcon />}
              {badge.label}
            </KitBadge>
          </div>
          <p
            className="flex flex-wrap items-center gap-1 text-sm text-muted-foreground"
            title="마지막 문서 목록 기준"
          >
            Markdown
            {heading?.sizeBytes !== undefined && (
              <span>· {formatWikiSize(heading.sizeBytes)}</span>
            )}
            {heading?.versionCount && (
              <span>· 버전 {heading.versionCount}</span>
            )}
            {heading?.updatedAt && (
              <span>· {formatTimestamp(heading.updatedAt)} 수정</span>
            )}
            {heading?.linked && (
              <span>· 원본 {heading.sourceTitle ?? '연결됨'}</span>
            )}
            {!heading && (
              <span
                aria-hidden="true"
                className="inline-block h-3 w-48 max-w-full rounded bg-muted"
              />
            )}
          </p>
          <HeaderActions>
            <KitButton
              variant="outline"
              size="icon"
              aria-label="문서 정보"
              disabled
            >
              <InfoIcon />
            </KitButton>
            <KitButton disabled>
              <Icon name="pencil" />
              본문 편집
            </KitButton>
          </HeaderActions>
        </header>
        <Tabs value="body">
          <TabsList aria-hidden="true">
            <TabsTrigger value="body">본문</TabsTrigger>
            {heading?.linked && (
              <TabsTrigger value="source" disabled>
                원본
              </TabsTrigger>
            )}
            <TabsTrigger value="progress" disabled>
              등록 진행
            </TabsTrigger>
            <TabsTrigger value="relations" disabled>
              관계
            </TabsTrigger>
          </TabsList>
        </Tabs>
        <LoadingProse />
      </div>
    );
  }
  if (
    model.state.status === 'error' &&
    model.state.error.status === 404 &&
    renderMissing
  )
    return <>{renderMissing(path, model.retry)}</>;
  if (model.state.status === 'error')
    return (
      <div className={styles.state}>
        <span className={styles.documentSymbol}>
          <Icon name="triangle-alert" size={24} />
        </span>
        <h1>
          {model.state.error.status === 404
            ? '문서를 찾을 수 없습니다'
            : '본문을 불러오지 못했습니다'}
        </h1>
        <p role="alert">{model.state.error.message}</p>
        <div className={styles.actions}>
          <Button
            variant="primary"
            type="submit"

            onClick={model.retry}
          >
            다시 불러오기
          </Button>
          <Link className={styles.button} to="/documents">
            문서 목록
          </Link>
          <Link className={styles.link} to="/settings">
            연결하기
          </Link>
        </div>
      </div>
    );
  return (
    <LoadedDocument
      key={contentDraftKey(model.state.session.current)}
      session={model.state.session}
      onInvalidated={model.invalidate}
      refreshing={model.refreshing}
      refreshError={model.refreshError}
      renderSource={renderSource}
      renderSourceName={renderSourceName}
      renderProgress={renderProgress}
      renderProgressBadge={renderProgressBadge}
    />
  );
}
