import { documentDisplayName } from '@renderer/domains/documents';
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import type { JSX, ReactNode, RefObject } from 'react';
import { useSearchParams } from 'react-router';
import { ArrowLeftIcon, ClipboardCheckIcon, RefreshCwIcon } from 'lucide-react';
import {
  Button,
  EmptyState,
  ErrorState,
  LoadingRows,
  PermissionNotice,
  SaveUnknown,
} from '@renderer/shared/ui/kit';
import { cn } from '@renderer/shared/lib/cn';
import { friendlyError } from '@renderer/shared/lib/friendlyError';
import { shortAgo } from '@renderer/shared/lib/shortAgo';
import { HeaderActions } from '@renderer/shared/lib/headerActions';
import {
  WorkspaceActivity,
  useWorkspaceActivity,
} from '@renderer/shared/lib/workspaceActivity';
import { useRelationTodo } from '../model/useRelationTodo';
import { useReviewQueue } from '../model/useReviewQueue';
import { todoKind } from '../model/reviewQueuePresentation';
import type { TodoFilter } from '../model/reviewQueuePresentation';
import type {
  ReviewQueueItem,
  ReviewQueuePage as ReviewQueueResult,
  TodoKind,
} from '../model/reviewQueue.types';
import { ReviewDocumentDone } from './ReviewDocumentDone';
import { ReviewQueueDetail } from './ReviewQueueDetail';
import { ReviewQueueEntry } from './ReviewQueueEntry';
import { ReviewQueueNotices } from './ReviewQueueNotices';
import { ReviewQueueToolbar } from './ReviewQueueToolbar';
import { TodoTabs } from './TodoTabs';

type ReviewSelection = {
  key: string | null;
  checkDocument?: string | null;
  automatic?: boolean;
};
type ReviewQueueResultsProps = {
  /** 목록 위쪽에 붙는 구간 탭·거르기·검색·새로고침입니다. */
  toolbar: ReactNode;
  notices: ReactNode;
  /** 목록이 가려진 좁은 화면의 상세에서도 다시 조회할 수 있게 합니다. */
  onRefresh: () => void;
  onMissing: (key: string) => void;
  page: ReviewQueueResult;
  /** 종류·문서·검색을 적용해 실제로 보이는 항목입니다. */
  items: readonly ReviewQueueItem[];
  /** 거르기 때문에 비었는지 구별합니다. */
  filtered: boolean;
  busy: boolean;
  hasIncompleteScope: boolean;
  onLoadMore: () => void;
  fallbackFocus: RefObject<HTMLElement | null>;
  renderWorkbench: RenderReviewWorkbench;
  renderContentPreview?: (workflowId: string) => ReactNode;
  onDecided: () => void;
  onContinue: (document: string) => void;
};
/** 관계 판단 항목의 화면은 업무 feature가 채우고, 나머지 항목은 기본 상세를 보여 줍니다. */
type RenderReviewWorkbench = (
  item: ReviewQueueItem,
  onDecided: () => void,
  /** 같은 목록에 남은 관계 판단 수(판단 칸 머리의 ‘남은 판단’) */
  remaining: number,
  /** 판단하지 않고 목록의 다음 항목을 엽니다. */
  onSkip: () => void,
  /** 현재 목록에서 빠진 항목은 판단 완료로 세지 않고 다시 읽습니다. */
  onMissing?: () => void,
) => ReactNode | null;
type ReviewQueueProps = {
  unreadNews?: boolean;
  saving?: boolean;
  renderWorkbench: RenderReviewWorkbench;
  renderContentPreview?: (workflowId: string) => ReactNode;
};
const emptyKindCounts: Record<TodoKind | 'all', number> = {
  all: 0,
  relation: 0,
  content: 0,
  extract: 0,
};

/** 판단한 줄의 이웃을 고르고, 그 문서의 관계 판단이 끝났으면 완료 확인으로 넘깁니다. */
function selectionAfterDecision(
  items: readonly ReviewQueueItem[],
  saved: ReviewQueueItem,
): ReviewSelection {
  const left = items.some(
    (entry: ReviewQueueItem): boolean =>
      entry.key !== saved.key &&
      entry.document === saved.document &&
      todoKind(entry.kind) === 'relation',
  );
  if (saved.document && !left)
    return { key: null, checkDocument: saved.document };
  const index = items.findIndex(
    (entry: ReviewQueueItem): boolean => entry.key === saved.key,
  );
  return { key: items[index + 1]?.key ?? items[index - 1]?.key ?? null };
}

/** 같은 조회 범위 안에서만 선택을 보관하고 좁은 화면의 상세 왕복 초점을 복원합니다. */
function ReviewQueueResults({
  toolbar,
  notices,
  onRefresh,
  onMissing,
  page,
  items,
  filtered,
  busy,
  hasIncompleteScope,
  onLoadMore,
  fallbackFocus,
  renderWorkbench,
  renderContentPreview,
  onDecided,
  onContinue,
}: ReviewQueueResultsProps): JSX.Element {
  const active = useWorkspaceActivity();
  const refreshRequired = page.requiresRefresh;
  const [selection, setSelection] = useState<ReviewSelection>({ key: null });
  const { key: selectedKey, checkDocument } = selection;
  const finished = useRelationTodo(
    !!checkDocument && !busy && !hasIncompleteScope && !refreshRequired,
    checkDocument ?? undefined,
    page.scopeKey,
  );
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const listPane = useRef<HTMLElement>(null);
  const detailHeading = useRef<HTMLHeadingElement>(null);
  const selectedButton = useRef<HTMLButtonElement | null>(null);
  const pendingFocus = useRef<'detail' | 'list' | null>(null);
  const [wide, setWide] = useState(false);
  const autoPicked = useRef(refreshRequired);
  const firstPick = useRef<string | null>(
    (
      items.find(
        (entry: ReviewQueueItem): boolean =>
          todoKind(entry.kind) === 'relation',
      ) ?? items[0]
    )?.key ?? null,
  );
  const item = refreshRequired
    ? undefined
    : items.find(
        (entry: ReviewQueueItem): boolean => entry.key === selectedKey,
      );
  const showList = wide || !item;
  // 열어 본 주장만 같은 접근 범위 안에서 유지합니다. 저장 중 행을 바꿔도 응답은 원래 판단에 귀속됩니다.
  const [opened, setOpened] = useState<Map<string, ReviewQueueItem>>(
    (): Map<string, ReviewQueueItem> => new Map(),
  );
  if (item?.kind === 'document_claim' && opened.get(item.key) !== item)
    setOpened(new Map(opened).set(item.key, item));

  useLayoutEffect((): (() => void) | undefined => {
    const element = root.current;
    if (!element) return;
    /** 화면 전체가 아닌 실제 본문 너비로 두 칸의 표시 여부를 결정합니다. */
    const measure = (): void => {
      const pageWidth =
        element.closest('[data-review-page]')?.getBoundingClientRect().width ??
        element.getBoundingClientRect().width;
      if (!pageWidth) return;
      const nextWide = pageWidth >= 900;
      // 자동으로 고른 항목만 좁은 화면에서 풀어 목록을 먼저 보입니다.
      if (!nextWide)
        setSelection((current: ReviewSelection): ReviewSelection =>
          current.automatic ? { key: null } : current,
        );
      if (!nextWide && listPane.current?.contains(document.activeElement))
        pendingFocus.current = 'detail';
      setWide(nextWide);
      // 넓은 화면에서 처음 열면 첫 관계 판단(없으면 첫 항목)을 골라 오른쪽 칸을 채웁니다(시안 TD-01).
      if (nextWide && !autoPicked.current) {
        autoPicked.current = true;
        setSelection((current: ReviewSelection): ReviewSelection =>
          current.key !== null || current.checkDocument
            ? current
            : { key: firstPick.current, automatic: true },
        );
      }
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element.closest('[data-review-page]') ?? element);
    return (): void => observer.disconnect();
  }, []);

  useLayoutEffect((): (() => void) => {
    const element = root.current;
    const fallback = fallbackFocus.current;
    // 조회 경계로 상세가 사라진 동안 다른 곳으로 옮긴 초점은 가져오지 않습니다.
    if (document.activeElement === fallback)
      listPane.current?.focus({ preventScroll: true });
    return (): void => {
      if (element?.contains(document.activeElement))
        fallback?.focus({ preventScroll: true });
    };
  }, [fallbackFocus]);

  useLayoutEffect((): void => {
    if (pendingFocus.current === 'list' && showList) {
      pendingFocus.current = null;
      const previous = selectedButton.current;
      if (previous?.isConnected && !previous.disabled)
        previous.focus({ preventScroll: wide });
      else listPane.current?.focus({ preventScroll: true });
    } else if (
      item &&
      !wide &&
      (pendingFocus.current === 'detail' ||
        listPane.current?.contains(document.activeElement))
    ) {
      pendingFocus.current = null;
      detailHeading.current?.focus();
    } else if (wide) pendingFocus.current = null;
  }, [item, showList, wide]);

  // 한 열로 바뀌면 조회 안내가 상세 안으로 이동해 이미 초점이 있는 행동을 아래로 밀 수 있습니다.
  useLayoutEffect((): void => {
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && root.current?.contains(focused))
      focused.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [wide]);

  /** 선택 행 참조는 목록으로 돌아갈 때만 사용하고 서버 참조와 분리합니다. */
  const select = useCallback((key: string, button: HTMLButtonElement): void => {
    selectedButton.current = button;
    pendingFocus.current = 'detail';
    setSelection({ key });
  }, []);

  /** 판단하지 않고 목록의 다음 항목(끝이면 처음)을 엽니다. */
  function skip(): void {
    const index = items.findIndex(
      (entry: ReviewQueueItem): boolean => entry.key === selectedKey,
    );
    const next = items[index + 1] ?? items[0];
    if (!next || next.key === selectedKey) return;
    setSelection({ key: next.key });
  }

  /** 숨겨진 목록을 다시 표시한 다음 원래 선택 행으로 초점을 돌립니다. */
  function close(): void {
    pendingFocus.current = 'list';
    setSelection({ key: null });
  }

  /** 늦게 저장된 다른 행은 현재 선택을 옮기지 않고 목록만 갱신합니다. */
  function decided(saved: ReviewQueueItem): void {
    setOpened(
      (
        previous: Map<string, ReviewQueueItem>,
      ): Map<string, ReviewQueueItem> => {
        const next = new Map(previous);
        next.delete(saved.key);
        return next;
      },
    );
    setSelection((current: ReviewSelection): ReviewSelection =>
      current.key === saved.key
        ? selectionAfterDecision(items, saved)
        : current,
    );
    onDecided();
  }
  // 복귀 직후 아직 다시 읽지 않은 다음 쪽의 초안도 해당 행을 열 때까지 숨겨 둡니다.
  const workbenches = new Map<string, ReactNode>();
  const entries = new Map(opened);
  if (item) entries.set(item.key, item);
  for (const entry of entries.values()) {
    const node = renderWorkbench(
      entry,
      (): void => decided(entry),
      page.kindCounts.relation,
      skip,
      (): void => onMissing(entry.key),
    );
    if (node)
      workbenches.set(
        entry.key,
        <WorkspaceActivity
          key={JSON.stringify([entry.document, entry.claimId, entry.key])}
          active={active && item === entry}
        >
          <div hidden={item !== entry}>{node}</div>
        </WorkspaceActivity>,
      );
  }
  /** 불러온 목록에 다음 문서가 있으면 그 줄을 열고, 없으면 그 문서로 거릅니다. */
  function continueWith(document: string): void {
    const next = items.find(
      (entry: ReviewQueueItem): boolean =>
        entry.kind === 'document_claim' && entry.document === document,
    );
    if (!next) {
      onContinue(document);
      return;
    }
    pendingFocus.current = 'detail';
    setSelection({ key: next.key });
  }
  const doneCard = finished && checkDocument && !item && (
    <ReviewDocumentDone
      document={checkDocument}
      todo={finished}
      onContinue={continueWith}
      onShowAll={(): void => setSelection({ key: null })}
    />
  );
  return (
    <div
      ref={root}
      data-layout={wide ? 'wide' : 'narrow'}
      data-detail-open={Boolean(item)}
      className={cn(
        'grid min-h-0 flex-1 gap-6',
        wide ? 'grid-cols-[minmax(0,1fr)_384px]' : 'grid-cols-1',
      )}
    >
      <section
        ref={listPane}
        aria-label="검토 목록"
        hidden={!showList}
        tabIndex={-1}
        // grid 클래스가 hidden 속성의 display:none을 덮지 않도록 클래스로도 숨깁니다.
        className={cn(
          'grid min-h-0 min-w-0 content-start gap-4 overflow-y-auto outline-none',
          !showList && 'hidden',
        )}
      >
        {toolbar}
        {notices}
        {!wide && doneCard}
        {items.length === 0 && !busy && (
          <p className="px-3 py-6 text-sm text-muted-foreground">
            {filtered
              ? '고른 조건에 맞는 항목이 없습니다.'
              : hasIncompleteScope
                ? '일부 자료는 확인하지 못했습니다. 조회 안내를 확인해 주세요.'
                : '표시할 항목이 없습니다.'}
          </p>
        )}
        {items.length > 0 && (
          <ul className="m-0 grid list-none gap-1 p-0" aria-label="처리할 일">
            {items.map((entry: ReviewQueueItem): JSX.Element => (
              <ReviewQueueEntry
                key={entry.key}
                item={entry}
                documentName={
                  entry.document && documentDisplayName(entry.document)
                }
                ago={entry.time ? shortAgo(entry.time) : null}
                selected={entry.key === item?.key}
                disabled={refreshRequired}
                detailId={`${id}-detail`}
                onSelect={select}
              />
            ))}
          </ul>
        )}
        {(page.nextCursor || hasIncompleteScope) && (
          <div className="flex items-center justify-center py-2">
            {page.nextCursor ? (
              <Button
                variant="outline"
                size="sm"
                onClick={onLoadMore}
                disabled={busy || refreshRequired}
              >
                더 불러오기
              </Button>
            ) : (
              <p className="text-xs text-muted-foreground">
                더 불러올 페이지는 없습니다. 조회 한도와 누락 안내를 확인해
                주세요.
              </p>
            )}
          </div>
        )}
      </section>
      <aside
        id={`${id}-detail`}
        aria-label="선택한 검토 항목"
        hidden={!item && !wide}
        data-review-detail={item ? '' : undefined}
        className={cn(
          'grid min-h-0 min-w-0 content-start gap-4 overflow-y-auto rounded-xl border p-4',
          !item && !wide && 'hidden',
        )}
      >
        {item && workbenches.has(item.key) ? (
          <>
            {!wide && (
              <div className="flex items-center gap-2">
                <Button variant="ghost" size="sm" onClick={close}>
                  <ArrowLeftIcon />
                  목록으로
                </Button>
                <Button
                  variant="outline"
                  size="icon-sm"
                  className="ml-auto"
                  onClick={onRefresh}
                  disabled={busy}
                  aria-label="새로고침"
                  title="새로고침"
                >
                  <RefreshCwIcon />
                </Button>
              </div>
            )}
            {!showList && notices}
          </>
        ) : item ? (
          <ReviewQueueDetail
            key={item.key}
            item={item}
            narrow={!wide}
            preview={
              item.kind === 'content_check'
                ? renderContentPreview?.(item.reference)
                : null
            }
            notices={!showList ? notices : undefined}
            headingRef={detailHeading}
            onClose={close}
          />
        ) : wide && doneCard ? (
          doneCard
        ) : (
          <div className="grid justify-items-center gap-2 py-10 text-center">
            <ClipboardCheckIcon
              className="size-6 text-muted-foreground"
              aria-hidden="true"
            />
            {items.length === 0 && !busy && !filtered && !hasIncompleteScope ? (
              <>
                <h2 className="font-medium">처리할 일이 없습니다</h2>
                <p className="text-sm text-muted-foreground">
                  새 판단 · 확인 항목이 생기면 여기에 올라옵니다.
                </p>
              </>
            ) : (
              <>
                <h2 className="font-medium">목록에서 처리할 일을 고르세요</h2>
                <p className="text-sm text-muted-foreground">
                  고른 항목의 근거와 판단 칸이 여기에 열립니다.
                </p>
              </>
            )}
          </div>
        )}
        {[...workbenches.values()]}
      </aside>
    </div>
  );
}

/** 현재 작업 공간의 할 일을 조회하고 목록과 오른쪽 판단 칸으로 보여 줍니다(시안 TodoInbox). */
export function ReviewQueue({
  renderWorkbench,
  renderContentPreview,
  unreadNews,
  saving,
}: ReviewQueueProps): JSX.Element {
  const [params, setParams] = useSearchParams();
  // 주소의 ?document= 로 그 문서만 거르고, 도구줄의 문서 칩으로 풉니다(TD-02).
  const routeDocument = params.get('document');
  const lastMissing = useRef<string | null>(null);
  const [todo, setTodo] = useState<TodoFilter>({ kind: 'all', query: '' });
  const queuePanel = useRef<HTMLDivElement>(null);
  // 글자는 입력을 멈춘 뒤 서버에 보냅니다(글자마다 다시 읽지 않음).
  const [appliedText, setAppliedText] = useState('');
  const searchErrorId = useId();
  const tooLong = todo.query.trim().length > 200;
  useEffect((): (() => void) | undefined => {
    if (tooLong) return undefined;
    const timer = window.setTimeout((): void => {
      setAppliedText(todo.query);
    }, 300);
    return (): void => window.clearTimeout(timer);
  }, [todo.query, tooLong]);
  // 종류·문서·글자 거르기와 개수는 서버가 전체에서 계산합니다(할 일 묶음 조회).
  const model = useReviewQueue({
    kind: todo.kind,
    document: routeDocument,
    text: appliedText,
  });
  const page = model.page;
  const items = page?.items ?? [];
  const kindCounts = page?.kindCounts ?? emptyKindCounts;
  const filtered =
    todo.kind !== 'all' || routeDocument !== null || todo.query.trim() !== '';
  const hasIncompleteScope =
    page !== null &&
    (!page.scopeComplete || page.truncated || page.skipped.length > 0);
  const error = model.error ? friendlyError(model.error) : null;
  const reload = (): void => {
    model.reload();
  };
  /** 문서 거르기를 풀면 주소의 document도 지웁니다. */
  const clearDocument = (): void => {
    if (routeDocument !== null) {
      const next = new URLSearchParams(params);
      next.delete('document');
      setParams(next, { replace: true });
    }
  };
  const toolbar = (
    <ReviewQueueToolbar
      unreadNews={unreadNews}
      page={page}
      kindCounts={kindCounts}
      todo={todo}
      setTodo={setTodo}
      document={routeDocument}
      clearDocument={clearDocument}
      tooLong={tooLong}
      searchErrorId={searchErrorId}
      reload={reload}
      model={model}
    />
  );
  // 거른 목록은 조회 중·실패에도 조건을 수정할 수 있게 합니다.
  const headerRefresh = (
    <HeaderActions>
      <Button
        variant="outline"
        size="icon"
        onClick={reload}
        disabled={model.busy}
        aria-label="새로고침"
        title="새로고침"
      >
        <RefreshCwIcon />
      </Button>
    </HeaderActions>
  );
  // 일부 대상을 확인하지 못한 0건은 "할 일 없음"이 아니므로 목록 칸에서 조회 안내와 함께 보입니다.
  const empty =
    page !== null &&
    kindCounts.all === 0 &&
    !filtered &&
    !error &&
    !hasIncompleteScope &&
    page.messages.length === 0;
  return (
    <div
      ref={queuePanel}
      data-review-page=""
      role="region"
      aria-label="검토할 항목"
      tabIndex={-1}
      className="flex h-full min-h-0 flex-col gap-4 outline-none"
    >
      {saving && <SaveUnknown what="판단 저장" checking />}
      {page?.canJudge === false && <PermissionNotice what="관계 판단" />}
      {!page && (
        <>
          {filtered || appliedText ? (
            toolbar
          ) : (
            <>
              {headerRefresh}
              <TodoTabs tab="todo" unread={unreadNews} />
            </>
          )}
          {error ? (
            <ErrorState
              title="할 일을 불러오지 못했습니다"
              description={error}
              onRetry={reload}
              retryLabel="다시 불러오기"
            />
          ) : (
            <LoadingRows rows={6} />
          )}
        </>
      )}
      {empty && (
        <>
          {headerRefresh}
          <TodoTabs tab="todo" unread={unreadNews} count={0} />
          <EmptyState
            title="처리할 일이 없습니다"
            description="새 판단 · 확인 항목이 생기면 여기에 올라옵니다."
          />
        </>
      )}
      {page && !empty && (
        <ReviewQueueResults
          key={`${page.scopeKey}:${page.requiresRefresh}`}
          toolbar={toolbar}
          notices={
            <ReviewQueueNotices
              page={page}
              error={error}
              incomplete={hasIncompleteScope}
            />
          }
          onRefresh={reload}
          onMissing={(key: string): void => {
            // 같은 목록이 다시 와도 첫 항목을 열면서 계속 새로고침하지 않습니다.
            const missing = JSON.stringify([
              page.scopeKey,
              page.snapshotRevision,
              routeDocument,
              key,
            ]);
            if (lastMissing.current === missing) return;
            lastMissing.current = missing;
            reload();
          }}
          page={page}
          items={items}
          filtered={filtered}
          busy={model.busy}
          hasIncompleteScope={hasIncompleteScope}
          onLoadMore={model.loadMore}
          fallbackFocus={queuePanel}
          renderWorkbench={renderWorkbench}
          renderContentPreview={renderContentPreview}
          onContinue={(document: string): void => {
            setTodo({ kind: 'relation', query: '' });
            setAppliedText('');
            setParams({ document });
          }}
          onDecided={(): void => model.reload(true)}
        />
      )}
    </div>
  );
}
