import {
  ChevronLeftIcon,
  ChevronRightIcon,
  CircleHelpIcon,
  InfoIcon,
  LoaderCircleIcon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
  Trash2Icon,
  TriangleAlertIcon,
} from 'lucide-react';
import type { DocumentListItem } from '@contracts/documents.contract';
import { HeaderActions } from '@renderer/shared/lib/headerActions';
import {
  Button,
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
import {
  libraryFilters,
  libraryStatus,
  matchesFilter,
} from '../model/libraryStatus';
import type { LibraryEntry } from '../model/libraryStatus';
import type {
  LibraryRow,
  LibrarySourceItem,
  SourceAnalysisStarter,
} from '../model/documentLibrary.types';
import { useDocumentTrash } from '../model/useDocumentTrash';
import { DocumentLibraryRow } from './DocumentLibraryRow';
import { DocumentTrash } from './DocumentTrash';
import { TrashPanel } from './TrashPanel';

type DocumentLibraryProps = {
  onOpenDocument: (document: string) => void;
  onOpenSource: (
    sourceId: string,
    sourceVersion: string,
    document?: string,
  ) => void;
  /** 이미 등록된 원본의 분석 시작입니다. 다른 feature의 후처리를 페이지가 연결합니다. */
  analysisStarter: SourceAnalysisStarter;
};
/** 목록 한 줄의 React 키이자 돌아왔을 때 고른 줄을 찾는 값입니다. */
function rowKey(item: DocumentListItem): string {
  return item.kind === 'wiki'
    ? item.document
    : `${item.sourceId}:${item.sourceVersion}`;
}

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
  // 상태는 한 번만 구해 필터와 행이 함께 씁니다.
  const visible = rows
    .map((row: LibraryRow): LibraryEntry => {
      const view =
        row.item.kind === 'source' ? analysis.viewOf(row.item) : null;
      return { row, view, status: libraryStatus(row, view) };
    })
    .filter((entry: LibraryEntry): boolean =>
      matchesFilter(filter, entry.status.state),
    );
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
                    {libraryFilters.map(
                      (
                        option: (typeof libraryFilters)[number],
                      ): JSX.Element => (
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
                      {visible.map((entry: LibraryEntry): JSX.Element => {
                        const key = rowKey(entry.row.item);
                        return (
                          <DocumentLibraryRow
                            key={key}
                            entry={entry}
                            selected={key === libraryNavigation.selected}
                            aiRequired={aiRequired}
                            trashBusy={trash.busy}
                            onOpenDocument={onOpenDocument}
                            onOpenSource={onOpenSource}
                            onRemember={(
                              event: MouseEvent<HTMLElement>,
                            ): void => rememberControl(event, key)}
                            onTrash={trash.choose}
                          />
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
