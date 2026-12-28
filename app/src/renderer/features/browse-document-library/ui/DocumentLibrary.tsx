import {
  ChevronLeftIcon,
  ChevronRightIcon,
  CircleHelpIcon,
  EllipsisIcon,
  FileTextIcon,
  InfoIcon,
  FileType2Icon,
  Link2Icon,
  LoaderCircleIcon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
  Trash2Icon,
  TriangleAlertIcon,
} from 'lucide-react';
import { documentDisplayName } from '@renderer/domains/documents';
import { HeaderActions } from '@renderer/shared/lib/headerActions';
import {
  Badge,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  EmptyState,
  ErrorState,
  Hint,
  Input,
  LoadingRows,
  NoResults,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  toast,
} from '@renderer/shared/ui/kit';
import styles from './DocumentLibrary.module.scss';
import { useAiConnection } from '@renderer/platform/aiConnection';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import type { ChangeEvent, SubmitEvent, MouseEvent, JSX } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useWorkspaceActivity } from '@renderer/shared/lib/workspaceActivity';
import { shortAgo } from '@renderer/shared/lib/shortAgo';
import { documentRouteEntries } from '../model/useDocumentRouteTitles';
import { rememberDocumentTitles } from '@renderer/shared/lib/routeTitle';
import {
  LIBRARY_SEARCH_EVENT,
  useDocumentLibrary,
  libraryNavigation,
  rememberLibraryNavigation,
} from '../model/useDocumentLibrary';
import { useSourceAnalysis } from '../model/useSourceAnalysis';
import type { SourceAnalysisView } from '../model/useSourceAnalysis';
import type {
  ExtractionState,
  LibraryRow,
  LibrarySourceItem,
  SourceAnalysisStarter,
} from '../model/documentLibrary.types';
import { useDocumentTrash } from '../model/useDocumentTrash';
import { DocumentTrash } from './DocumentTrash';
import { TrashPanel } from './TrashPanel';

type DocumentLibraryProps = {
  onOpenDocument: (document: string) => void;
  onOpenOntology: (document: string) => void;
  onOpenSource: (
    sourceId: string,
    sourceVersion: string,
    document?: string,
  ) => void;
  /** 이미 등록된 원본의 분석 시작입니다. 다른 feature의 후처리를 페이지가 연결합니다. */
  analysisStarter: SourceAnalysisStarter;
};
type StateFilter = ExtractionState | 'all' | 'running' | 'attention';

const statusLabels: Record<ExtractionState, string> = {
  ready: '등록 완료',
  stale: '관계 다시 추출 필요',
  missing: '관계 추출 필요',
  unknown: '확인 불가',
};
type LibraryStatus = ExtractionState | SourceAnalysisView['kind'];
type BadgeVariant = 'success' | 'warning' | 'info' | 'destructive' | 'neutral';
const statusVariants: Record<LibraryStatus, BadgeVariant> = {
  ready: 'success',
  complete: 'success',
  stale: 'warning',
  running: 'info',
  pending: 'warning',
  unknown: 'destructive',
  attention: 'destructive',
  missing: 'neutral',
  none: 'neutral',
};
const filters: { value: StateFilter; label: string }[] = [
  { value: 'all', label: '전체 상태' },
  { value: 'running', label: '진행 중' },
  { value: 'attention', label: '확인 필요' },
  { value: 'ready', label: '등록 완료' },
  { value: 'stale', label: '관계 다시 추출 필요' },
  { value: 'missing', label: '관계 추출 필요' },
];

const sourceAnalysisLabels: Record<SourceAnalysisView['kind'], string> = {
  none: '등록 대기',
  unknown: '상태 확인 중',
  pending: 'Wiki 생성 대기',
  running: '분석 중',
  complete: '등록 완료',
  attention: '실패 확인 필요',
};

/** 실제 목록·검색과 지식 상태를 조합하고 입력·실패·빈 결과를 구분합니다. */
export function DocumentLibrary({
  onOpenDocument,
  onOpenSource,
  analysisStarter,
}: DocumentLibraryProps): JSX.Element {
  const library = useDocumentLibrary();
  const active = useWorkspaceActivity();
  const [query, setQuery] = useState(libraryNavigation.query);
  const [filter, setFilter] = useState<string>(libraryNavigation.filter);
  const input = useRef<HTMLInputElement>(null);
  const lastOpened = useRef<HTMLElement | null>(null);
  const restorePosition = useRef(false);
  const wasActive = useRef(active);
  // 이미 보관 중인 목록도 ‘문서 찾기’의 새 검색 조건을 받아야 합니다.
  const applyExternalSearch = useEffectEvent((): void => {
    setQuery(libraryNavigation.query);
    setFilter(libraryNavigation.filter);
    lastOpened.current = null;
    restorePosition.current = false;
    library.search(libraryNavigation.query);
  });
  useEffect((): (() => void) => {
    const search = (): void => applyExternalSearch();
    window.addEventListener(LIBRARY_SEARCH_EVENT, search);
    return (): void => window.removeEventListener(LIBRARY_SEARCH_EVENT, search);
  }, []);
  const refreshOnReturn = useEffectEvent((): void => {
    restorePosition.current = true;
    library.revalidate();
  });
  useEffect((): void => {
    const returned = active && !wasActive.current;
    wasActive.current = active;
    if (returned) refreshOnReturn();
  }, [active]);
  useEffect((): void => {
    if (
      active &&
      library.state.status === 'ready' &&
      restorePosition.current &&
      lastOpened.current
    ) {
      restorePosition.current = false;
      lastOpened.current.focus({ preventScroll: true });
    }
  }, [library.state, active]);
  /** 목록으로 복귀할 때 검색·필터와 선택 위치를 함께 복원합니다. */
  function openDocument(path: string): void {
    rememberLibraryNavigation(query, filter, path);
    onOpenDocument(path);
  }
  const ready = library.state.status === 'ready' ? library.state.result : null;
  // 탭 숫자를 보여 주려고 휴지통도 함께 읽습니다(읽을 때 30일 지난 항목은 서버가 정리합니다).
  const trash = useDocumentTrash(ready?.scope ?? null, library.refresh, true);
  const [parameters, setParameters] = useSearchParams();
  const tab = parameters.get('tab') === 'trash' ? 'trash' : 'docs';
  const [trashQuery, setTrashQuery] = useState('');
  const refreshError = library.refreshError;
  const refreshList = useEffectEvent((): void => library.revalidate());
  useEffect((): void => {
    // 새로 불러오기에 실패해도 이전 목록은 그대로 두고 알림만 띄웁니다(시안 DL-08).
    if (refreshError)
      toast.error('목록을 새로 불러오지 못했습니다', {
        description: `${library.updatedAt ? shortAgo(new Date(library.updatedAt).toISOString()) : '이전'}에 불러온 목록을 그대로 보여 줍니다.`,
        action: { label: '새로고침', onClick: (): void => refreshList() },
      });
  }, [refreshError, library.updatedAt]);
  const rows = ready?.rows ?? [];
  // 시안 OD·RC: 온톨로지·관계 화면 머리는 파일 이름 대신 목록에서 본 문서 제목을 씁니다.
  useEffect((): void => {
    rememberDocumentTitles(
      (ready?.rows ?? []).flatMap(
        (row: LibraryRow): ReturnType<typeof documentRouteEntries> =>
          documentRouteEntries(row.item),
      ),
    );
  }, [ready]);
  const aiRequired = useAiConnection().status === 'required';
  const sourceItems = rows.flatMap((row: LibraryRow): LibrarySourceItem[] =>
    row.item.kind === 'source' ? [row.item] : [],
  );
  const analysis = useSourceAnalysis(
    ready?.scope ?? null,
    sourceItems,
    analysisStarter,
  );
  /** 원본 처리와 현재 Wiki의 상태를 하나로 보여 주되 다른 PC의 미조회 상태는 단정하지 않습니다. */
  function rowStatus(row: LibraryRow): {
    label: string;
    state: LibraryStatus;
    path: string;
  } {
    const item = row.item;
    if (item.kind === 'wiki')
      return {
        label: statusLabels[row.extraction],
        state: row.extraction,
        path: `/ontology?${new URLSearchParams({ path: item.document })}`,
      };
    const view = analysis.viewOf(item);
    const path =
      view.progressPath ??
      (view.jobId
        ? `/documents?${new URLSearchParams({ jobId: view.jobId })}`
        : `/source?${new URLSearchParams({ sourceId: item.sourceId, version: item.sourceVersion })}`);
    if (
      (item.linkedDocuments?.length ?? 0) > 0 &&
      (view.kind === 'none' || view.kind === 'complete')
    )
      return {
        label: statusLabels[row.extraction],
        state: row.extraction,
        path,
      };
    return {
      label: view.label ?? sourceAnalysisLabels[view.kind],
      state: view.kind,
      path,
    };
  }
  const visible = rows.filter((row: LibraryRow): boolean => {
    if (filter === 'all') return true;
    const state = rowStatus(row).state;
    if (filter === 'running') return state === 'running' || state === 'pending';
    if (filter === 'attention')
      return ['attention', 'unknown', 'stale', 'missing'].includes(state);
    return filter === 'ready'
      ? state === 'ready' || state === 'complete'
      : state === filter;
  });
  /** 클릭한 실제 제어의 초점만 복원하며 보존된 목록 스크롤을 움직이지 않습니다. */
  function rememberControl(event: MouseEvent<HTMLElement>, key: string): void {
    lastOpened.current = event.currentTarget;
    rememberLibraryNavigation(query, filter, key);
  }
  const isEmpty =
    ready &&
    rows.length === 0 &&
    !library.request.query &&
    !library.request.cursor &&
    !ready.incomplete;

  /** 검색 입력과 상태 필터를 함께 초기화하고 검색 입력으로 포커스를 돌립니다. */
  function reset(): void {
    setQuery('');
    setFilter('all');
    library.search('');
    input.current?.focus();
  }
  /** 서버 검색은 사용자가 제출한 문자열만 요청하며 작성 중인 다음 검색어를 덮지 않습니다. */
  function search(event: SubmitEvent<HTMLFormElement>): void {
    event.preventDefault();
    library.search(query);
  }

  const singlePage =
    ready !== null &&
    !ready.nextCursor &&
    library.request.previousCursors.length === 0 &&
    !library.request.query &&
    !ready.incomplete;
  const trashCount = trash.page?.items.length;
  // 탭의 문서 수는 마지막으로 전체 목록을 읽었을 때의 수를 다시 읽거나 검색하는 동안에도 둡니다(시안 DL-02 · DL-04).
  const [docCount, setDocCount] = useState<number | null>(null);
  const fullCount = singlePage ? rows.length : null;
  const partialCount =
    ready &&
    !library.request.query &&
    !library.request.cursor &&
    ready.incomplete
      ? rows.length
      : null;
  if (fullCount !== null && fullCount !== docCount) setDocCount(fullCount);
  const refreshing = tab === 'trash' ? trash.loading : library.refreshing;

  /** 탭은 주소(?tab=trash)에 남겨 뒤로가기·다시 열기에서도 같은 탭을 엽니다. */
  function changeTab(value: string): void {
    const next = new URLSearchParams(parameters);
    if (value === 'trash') next.set('tab', 'trash');
    else next.delete('tab');
    setParameters(next, { replace: true });
  }

  /** 행 상태 칩입니다. AI 연결이 없으면 원본 행은 진행 대신 연결 필요를 보입니다(시안 DL-06). */
  function rowBadge(row: LibraryRow): {
    label: string;
    variant: BadgeVariant;
    spin: boolean;
    needsAi: boolean;
    path: string;
  } {
    const status = rowStatus(row);
    const needsAi =
      aiRequired &&
      row.item.kind === 'source' &&
      !['ready', 'complete', 'running'].includes(status.state);
    return {
      label: needsAi ? 'AI 연결 필요' : status.label,
      // 시안 DL-01: ‘내용 확인 필요’는 사람이 볼 차례라 주의(노랑), 중단·실패만 위험(빨강)입니다.
      variant:
        needsAi || status.label === '내용 확인 필요'
          ? 'warning'
          : statusVariants[status.state],
      spin: status.state === 'running',
      needsAi,
      path: status.path,
    };
  }

  return (
    <section
      className="grid w-full min-w-0 grid-cols-1 gap-4"
      aria-label="문서 보관함"
    >
      <HeaderActions>
        <Button asChild>
          <Link to="/register">
            <PlusIcon />
            문서 등록
          </Link>
        </Button>
      </HeaderActions>
      <DocumentTrash model={trash} />
      {analysis.message && (
        <p role="alert" className="text-sm text-destructive">
          {analysis.message}
        </p>
      )}
      <div className="sr-only" role="status" aria-live="polite">
        {library.refreshing ? '문서 목록을 갱신하고 있습니다.' : ''}
      </div>
      {library.state.status === 'unselected' ? (
        <EmptyState
          title="작업 공간을 먼저 선택해 주세요"
          description="작업 공간을 선택하면 문서 목록이 표시됩니다."
        >
          <Button asChild>
            <Link to="/settings">연결하기</Link>
          </Button>
        </EmptyState>
      ) : (
        <Tabs
          value={tab}
          onValueChange={changeTab}
          className="grid min-w-0 grid-cols-1 gap-4"
        >
          <div className="flex flex-wrap items-center gap-2">
            <TabsList variant="pill">
              <TabsTrigger value="docs">
                문서
                {docCount !== null
                  ? ` ${docCount}`
                  : partialCount !== null
                    ? ` ${partialCount}+`
                    : library.state.status === 'loading'
                      ? ' …'
                      : ''}
              </TabsTrigger>
              <TabsTrigger value="trash">
                <Trash2Icon />
                휴지통{trashCount !== undefined ? ` ${trashCount}` : ''}
              </TabsTrigger>
            </TabsList>
            {tab === 'trash' && (
              <Popover>
                <PopoverTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label="휴지통 설명"
                  >
                    <CircleHelpIcon />
                  </Button>
                </PopoverTrigger>
                <PopoverContent className="text-sm">
                  지운 문서와 원본을 복원할 수 있습니다. 원본과 원본에서 만든
                  Wiki 문서는 따로 관리됩니다.
                </PopoverContent>
              </Popover>
            )}
            {tab === 'trash' ? (
              <div className="relative ml-auto w-72 max-w-full">
                <SearchIcon className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  className="pl-9"
                  aria-label="지운 항목 찾기"
                  placeholder="지운 항목 찾기"
                  value={trashQuery}
                  maxLength={200}
                  onChange={(event: ChangeEvent<HTMLInputElement>): void =>
                    setTrashQuery(event.target.value)
                  }
                />
              </div>
            ) : (
              <>
                <form
                  className="relative ml-auto w-72 max-w-full"
                  onSubmit={search}
                  role="search"
                >
                  <SearchIcon className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    ref={input}
                    className="pl-9"
                    aria-label="문서 검색"
                    placeholder="문서 이름이나 내용으로 검색"
                    value={query}
                    maxLength={200}
                    onChange={(event: ChangeEvent<HTMLInputElement>): void =>
                      setQuery(event.target.value)
                    }
                  />
                </form>
                <Select value={filter} onValueChange={setFilter}>
                  <SelectTrigger className="w-44" aria-label="문서 상태 필터">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {filters.map(
                      (option: {
                        value: StateFilter;
                        label: string;
                      }): JSX.Element => (
                        <SelectItem key={option.value} value={option.value}>
                          {option.label}
                        </SelectItem>
                      ),
                    )}
                  </SelectContent>
                </Select>
              </>
            )}
            <Hint label={refreshing ? '새로 불러오는 중' : '새로고침'}>
              <Button
                variant="outline"
                size="icon"
                aria-label="새로고침"
                disabled={refreshing}
                onClick={tab === 'trash' ? trash.refresh : library.refresh}
              >
                {refreshing ? (
                  <LoaderCircleIcon className="animate-spin" />
                ) : (
                  <RefreshCwIcon />
                )}
              </Button>
            </Hint>
          </div>
          <TabsContent
            value="docs"
            className="mt-0 grid min-w-0 grid-cols-1 gap-2"
          >
            {library.state.status === 'loading' && <LoadingRows rows={6} />}
            {library.state.status === 'error' && (
              <ErrorState
                title="문서 목록을 불러오지 못했습니다"
                description={library.state.message}
                onRetry={library.refresh}
                retryLabel="다시 불러오기"
              />
            )}
            {isEmpty && (
              <EmptyState
                icon={InfoIcon}
                title="아직 문서가 없습니다"
                description="PDF · Word · 엑셀 · 그림을 올리면 Wiki 문서와 개념 지도가 만들어집니다."
              >
                <Button asChild>
                  <Link to="/register">
                    <PlusIcon />
                    문서 등록
                  </Link>
                </Button>
              </EmptyState>
            )}
            {ready && !isEmpty && (
              <>
                {library.request.query && (
                  <p className="sr-only" aria-live="polite">
                    “{library.request.query}” 검색 결과 · 문서 {rows.length}개
                  </p>
                )}
                {visible.length > 0 ? (
                  <Table aria-label="문서 목록" className={styles.libraryRows}>
                    <TableHeader>
                      <TableRow className="hover:bg-transparent">
                        <TableHead>문서 이름</TableHead>
                        <TableHead className="w-56">상태</TableHead>
                        <TableHead className="w-40">
                          <span className="sr-only">행동</span>
                        </TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody
                      className={library.refreshing ? 'opacity-60' : undefined}
                    >
                      {visible.map((row: LibraryRow): JSX.Element => {
                        const item = row.item;
                        const title =
                          item.kind === 'wiki'
                            ? documentDisplayName(
                                item.document,
                                typeof item.metadata?.title === 'string'
                                  ? item.metadata.title
                                  : undefined,
                              )
                            : documentDisplayName(item.title);
                        const key =
                          item.kind === 'wiki'
                            ? item.document
                            : `${item.sourceId}:${item.sourceVersion}`;
                        const badge = rowBadge(row);
                        const linked =
                          item.kind === 'source'
                            ? (item.linkedDocuments ?? [])
                            : [];
                        const sourceView =
                          item.kind === 'source' ? analysis.viewOf(item) : null;
                        const showProgress =
                          !!sourceView?.progressPath &&
                          sourceView.kind !== 'complete';
                        const open = (): void => {
                          if (item.kind === 'wiki') openDocument(item.document);
                          else if (linked.length === 1)
                            onOpenDocument(linked[0].document);
                          else onOpenSource(item.sourceId, item.sourceVersion);
                        };
                        const openLabel =
                          item.kind === 'wiki' || linked.length === 1
                            ? '열기'
                            : linked.length > 1
                              ? '문서 보기'
                              : '원본 보기';
                        return (
                          <TableRow
                            key={key}
                            data-state={
                              key === libraryNavigation.selected
                                ? 'selected'
                                : undefined
                            }
                          >
                            <TableCell>
                              <div className="flex items-center gap-3">
                                <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
                                  {item.kind === 'source' ? (
                                    <FileType2Icon className="size-4" />
                                  ) : (
                                    <FileTextIcon className="size-4" />
                                  )}
                                </span>
                                <div className="grid min-w-0">
                                  <button
                                    type="button"
                                    data-slot="row-title"
                                    className="focus-ring truncate rounded-sm text-left font-medium hover:underline"
                                    onClick={(
                                      event: MouseEvent<HTMLButtonElement>,
                                    ): void => {
                                      rememberControl(event, key);
                                      open();
                                    }}
                                  >
                                    {title}
                                  </button>
                                  <span className="truncate text-sm text-muted-foreground">
                                    {item.kind === 'source'
                                      ? `${item.format.toUpperCase()} 원본${sourceView?.pageCount ? ` · ${sourceView.pageCount}쪽` : ''}`
                                      : // 시안 DL-01: ‘Wiki 문서 · 버전 N’. 버전을 셀 수 없으면 파일 이름을 보입니다.
                                        item.versionCount
                                        ? `Wiki 문서 · 버전 ${item.versionCount}`
                                        : `Wiki 문서 · ${item.document.split('/').at(-1) ?? ''}`}
                                    {linked.length > 1
                                      ? ` · Wiki ${linked.length}개`
                                      : ''}
                                  </span>
                                </div>
                              </div>
                            </TableCell>
                            <TableCell data-label="상태">
                              <Link
                                className="focus-ring inline-flex rounded-full"
                                to={badge.path}
                                state={{ workflowReturnTo: '/documents' }}
                                aria-label={`${title} · ${badge.label} · 진행 상세`}
                                onClick={(
                                  event: MouseEvent<HTMLAnchorElement>,
                                ): void => rememberControl(event, key)}
                              >
                                <Badge variant={badge.variant}>
                                  {badge.spin && (
                                    <LoaderCircleIcon className="animate-spin" />
                                  )}
                                  {badge.label}
                                </Badge>
                              </Link>
                            </TableCell>
                            <TableCell data-label="행동">
                              <div
                                className={`flex justify-end gap-1 ${styles.rowActions}`}
                              >
                                {badge.needsAi ? (
                                  <Button size="sm" variant="outline" asChild>
                                    <Link to="/settings?section=ai">
                                      <Link2Icon />
                                      AI 연결
                                    </Link>
                                  </Button>
                                ) : showProgress ? (
                                  <Button size="sm" variant="ghost" asChild>
                                    <Link
                                      to={badge.path}
                                      state={{ workflowReturnTo: '/documents' }}
                                      onClick={(
                                        event: MouseEvent<HTMLAnchorElement>,
                                      ): void => rememberControl(event, key)}
                                      aria-label={`${title} 진행 보기`}
                                    >
                                      진행 보기
                                    </Link>
                                  </Button>
                                ) : (
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    aria-label={`${title} ${openLabel}`}
                                    onClick={(
                                      event: MouseEvent<HTMLButtonElement>,
                                    ): void => {
                                      rememberControl(event, key);
                                      open();
                                    }}
                                  >
                                    {openLabel}
                                  </Button>
                                )}
                                <DropdownMenu>
                                  <DropdownMenuTrigger asChild>
                                    <Button
                                      variant="ghost"
                                      size="icon-sm"
                                      aria-label={`${title} 더보기`}
                                    >
                                      <EllipsisIcon />
                                    </Button>
                                  </DropdownMenuTrigger>
                                  <DropdownMenuContent align="end">
                                    {item.kind === 'source' && (
                                      <DropdownMenuItem
                                        onSelect={(): void =>
                                          onOpenSource(
                                            item.sourceId,
                                            item.sourceVersion,
                                            linked.length === 1
                                              ? linked[0].document
                                              : undefined,
                                          )
                                        }
                                      >
                                        <FileType2Icon />
                                        원본 보기
                                      </DropdownMenuItem>
                                    )}
                                    <DropdownMenuItem
                                      disabled={trash.busy}
                                      onSelect={(): void => trash.choose(item)}
                                    >
                                      <Trash2Icon />
                                      휴지통으로 이동
                                    </DropdownMenuItem>
                                  </DropdownMenuContent>
                                </DropdownMenu>
                              </div>
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                ) : (
                  <NoResults
                    query={library.request.query || undefined}
                    onClear={reset}
                    clearLabel="검색어 지우기"
                  />
                )}
                {ready.incomplete && (
                  <p
                    role="status"
                    className="flex items-center gap-2 px-3 text-sm text-warning"
                  >
                    <TriangleAlertIcon className="size-4" />
                    {ready.skipped.length > 0
                      ? `문서 ${ready.skipped.length}개의 상태를 서버에서 읽지 못했습니다.`
                      : '조회 한도 때문에 일부 문서만 확인했습니다.'}
                    <Button
                      variant="link"
                      size="sm"
                      className="text-warning"
                      onClick={library.refresh}
                    >
                      새로고침
                    </Button>
                  </p>
                )}
                {!library.request.query &&
                  (ready.nextCursor ||
                    library.request.previousCursors.length > 0) && (
                    <nav
                      className="flex items-center justify-center gap-2"
                      aria-label="문서 페이지"
                    >
                      <Button
                        variant="outline"
                        size="icon-sm"
                        aria-label="이전 페이지"
                        disabled={library.request.previousCursors.length === 0}
                        onClick={library.previous}
                      >
                        <ChevronLeftIcon />
                      </Button>
                      <b aria-current="page" className="text-sm tabular-nums">
                        {library.request.previousCursors.length + 1}
                      </b>
                      <Button
                        variant="outline"
                        size="icon-sm"
                        aria-label="다음 페이지"
                        disabled={!ready.nextCursor}
                        onClick={library.next}
                      >
                        <ChevronRightIcon />
                      </Button>
                    </nav>
                  )}
              </>
            )}
          </TabsContent>
          <TabsContent value="trash" className="mt-0">
            {ready ? (
              <TrashPanel
                model={trash}
                search={trashQuery}
                onClearSearch={(): void => setTrashQuery('')}
              />
            ) : library.state.status === 'error' ? (
              <ErrorState
                title="휴지통을 열지 못했습니다"
                description={library.state.message}
                onRetry={library.refresh}
              />
            ) : (
              <LoadingRows rows={4} />
            )}
          </TabsContent>
        </Tabs>
      )}
    </section>
  );
}
