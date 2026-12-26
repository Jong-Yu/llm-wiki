import { documentDisplayName } from '@renderer/domains/documents';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { ChangeEvent, JSX, MouseEvent, ReactNode, RefObject } from 'react';
import { Link, useSearchParams } from 'react-router';
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  CheckIcon,
  CircleAlertIcon,
  CircleDashedIcon,
  ClipboardCheckIcon,
  FileSearchIcon,
  FileTextIcon,
  FileWarningIcon,
  PauseIcon,
  RefreshCwIcon,
  SearchIcon,
  XIcon,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  EmptyState,
  ErrorState,
  InputGroup,
  LoadingRows,
  PermissionNotice,
  SaveUnknown,
  ToggleGroup,
  ToggleGroupItem,
} from '@renderer/shared/ui/kit';
import { cn } from '@renderer/shared/lib/cn';
import { friendlyError } from '@renderer/shared/lib/friendlyError';
import { shortAgo } from '@renderer/shared/lib/shortAgo';
import { HeaderActions } from '@renderer/shared/lib/headerActions';
import { useRelationTodo } from '../model/useRelationTodo';
import { useReviewQueue } from '../model/useReviewQueue';
import { TodoTabs } from './TodoTabs';
import {
  reviewQueueKindLabel,
  reviewQueueSkippedReason,
  todoKind,
  todoKindLabels,
} from '../model/reviewQueuePresentation';
import type { TodoFilter } from '../model/reviewQueuePresentation';
import type {
  ReviewQueueItem,
  ReviewQueuePage as ReviewQueueResult,
  ReviewQueueState,
  TodoKind,
} from '../model/reviewQueue.types';

type ReviewQueueEntryProps = {
  item: ReviewQueueItem;
  selected: boolean;
  disabled: boolean;
  detailId: string;
  onSelect: (key: string, button: HTMLButtonElement) => void;
};
type ReviewQueueDetailProps = {
  item: ReviewQueueItem;
  narrow: boolean;
  notices?: ReactNode;
  preview?: ReactNode;
  headingRef: RefObject<HTMLHeadingElement | null>;
  onClose: () => void;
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
  refreshRequired: boolean;
  hasIncompleteScope: boolean;
  onLoadMore: () => void;
  fallbackFocus: RefObject<HTMLElement | null>;
  initialSelectedKey: string | null;
  renderWorkbench?: RenderReviewWorkbench;
  renderContentPreview?: (workflowId: string) => ReactNode;
  /** 판단을 저장한 뒤 다음에 열 항목의 key와 함께 목록을 다시 읽게 합니다. */
  onDecided: (nextKey: string | null, checkDocument: string | null) => void;
  /** 저장 뒤 완료 여부를 확인할 문서입니다. */
  initialCheckDocument: string | null;
  onContinue: (document: string) => void;
};
/** 항목을 판단하는 화면은 업무 feature가 채우고, 없으면 기본 상세를 보여 줍니다. */
export type RenderReviewWorkbench = (
  item: ReviewQueueItem,
  onDecided: () => void,
  /** 같은 목록에 남은 관계 판단 수(판단 칸 머리의 ‘남은 판단’) */
  remaining: number,
  /** 판단하지 않고 목록의 다음 항목을 엽니다. */
  onSkip: () => void,
  /** 현재 목록에서 빠진 항목은 판단 완료로 세지 않고 다시 읽습니다. */
  onMissing?: () => void,
) => ReactNode | null;
export type ReviewQueueProps = {
  unreadNews?: boolean;
  saving?: boolean;
  renderWorkbench?: RenderReviewWorkbench;
  renderContentPreview?: (workflowId: string) => ReactNode;
};
type SkippedItem = ReviewQueueResult['skipped'][number];

// 할 일은 판단 대기·보류·다시 검토를 한 목록에 모읍니다(시안에는 상태 거르기가 없음).
const queueStates: readonly ReviewQueueState[] = [
  'unreviewed',
  'defer',
  'pending',
];

const emptyKindCounts: Record<TodoKind | 'all', number> = {
  all: 0,
  relation: 0,
  content: 0,
  extract: 0,
};
/** 종류별 줄 앞 둥근 아이콘과 색(시안 K) */
const kindLooks: Record<TodoKind, { icon: LucideIcon; tone: string }> = {
  relation: { icon: CircleDashedIcon, tone: 'bg-info-soft text-info' },
  content: { icon: FileWarningIcon, tone: 'bg-warning-soft text-warning' },
  extract: { icon: FileSearchIcon, tone: 'bg-muted text-muted-foreground' },
};
const kindToggleIcons: Record<TodoKind, { icon: LucideIcon; tone: string }> = {
  relation: { icon: CircleDashedIcon, tone: 'text-info' },
  content: { icon: FileWarningIcon, tone: 'text-warning' },
  extract: { icon: FileSearchIcon, tone: '' },
};
const todoKinds: readonly (TodoKind | 'all')[] = [
  'all',
  'relation',
  'content',
  'extract',
];

/**
 * 추출 상태 항목은 제목에 실제 상태(관계 추출 전 · 다시 추출 필요)가 있어 덧붙임 문구를 두지 않습니다(시안 TD-04).
 * 판단 항목은 보류 · 다시 검토일 때만 붙입니다.
 */
function showReviewState(item: ReviewQueueItem): boolean {
  return item.kind !== 'document_graph' && item.status !== 'unreviewed';
}

/** 판단 대기가 아닌 항목의 상태(보류 · 다시 검토)를 작게 붙입니다. */
function ReviewState({ item }: { item: ReviewQueueItem }): JSX.Element {
  const StateIcon = item.status === 'defer' ? PauseIcon : CircleAlertIcon;
  return (
    <span
      data-state={item.status}
      className={cn(
        'inline-flex items-center gap-1',
        item.status === 'pending' ? 'text-warning' : 'text-muted-foreground',
      )}
    >
      <StateIcon className="size-3" aria-hidden="true" />
      {item.statusLabel}
    </span>
  );
}

/** 줄 아래 보조 한 줄 — 문서 이름 · 근거 위치 */
/** 행은 선택만 담당하고 목적지 이동과 근거 확인은 오른쪽 칸에서 제공합니다. */
function ReviewQueueEntry({
  item,
  selected,
  disabled,
  detailId,
  onSelect,
}: ReviewQueueEntryProps): JSX.Element {
  const look = kindLooks[todoKind(item.kind)];
  const KindIcon = look.icon;
  return (
    <li data-review-kind={item.kind}>
      <button
        type="button"
        data-slot="list-row"
        data-review-select=""
        aria-pressed={selected}
        aria-controls={detailId}
        disabled={disabled}
        onClick={(event: MouseEvent<HTMLButtonElement>): void =>
          onSelect(item.key, event.currentTarget)
        }
        className={cn(
          'focus-ring flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left hover:bg-muted/60 disabled:cursor-not-allowed disabled:opacity-60',
          selected && 'bg-primary-soft/60 hover:bg-primary-soft/60',
        )}
      >
        <span
          className={cn(
            'flex size-8 shrink-0 items-center justify-center rounded-full',
            look.tone,
          )}
          aria-hidden="true"
        >
          <KindIcon className="size-4" />
        </span>
        <span className="grid min-w-0 flex-1 gap-0.5">
          <span className="flex items-center gap-2 text-xs text-muted-foreground">
            {item.displayNumber && (
              <span title="현재 목록 순번" className="tabular-nums">
                {item.displayNumber}
              </span>
            )}
            {reviewQueueKindLabel(item.kind)}
            {showReviewState(item) && <ReviewState item={item} />}
          </span>
          <span className="truncate font-medium" data-review-title="">
            {item.title}
          </span>
          {item.sourceTitle && (
            <span className="truncate text-sm text-muted-foreground">
              {item.sourceTitle}
            </span>
          )}
          {item.document && (
            <span className="truncate text-sm text-muted-foreground">
              <span data-review-document="">
                {documentDisplayName(item.document)}
              </span>
              {item.evidence?.location && ` · ${item.evidence.location}`}
            </span>
          )}
        </span>
        {item.time && (
          <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
            {shortAgo(item.time)}
          </span>
        )}
      </button>
    </li>
  );
}

/** 판단 칸이 없는 항목(내용 확인 · 추출 상태 등)의 오른쪽 칸입니다. */
function ReviewQueueDetail({
  item,
  narrow,
  notices,
  preview,
  headingRef,
  onClose,
}: ReviewQueueDetailProps): JSX.Element {
  const kind = todoKind(item.kind);
  const graph = item.kind === 'document_graph';
  return (
    <>
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        {item.displayNumber && (
          <span title="현재 목록 순번" className="tabular-nums">
            {item.displayNumber}
          </span>
        )}
        <Badge
          variant={
            kind === 'content'
              ? 'warning'
              : kind === 'relation'
                ? 'info'
                : 'neutral'
          }
        >
          {reviewQueueKindLabel(item.kind)}
        </Badge>
        {showReviewState(item) && <ReviewState item={item} />}
        {item.time && <span className="ml-auto">{shortAgo(item.time)}</span>}
        {narrow ? (
          <Button
            variant="ghost"
            size="sm"
            className="ml-auto"
            onClick={onClose}
          >
            <ArrowLeftIcon />
            목록으로
          </Button>
        ) : (
          <Button
            variant="ghost"
            size="sm"
            className="sr-only focus:not-sr-only"
            aria-label="상세 닫기"
            onClick={onClose}
          >
            상세 닫기
          </Button>
        )}
      </div>
      <h2 ref={headingRef} tabIndex={-1} className="text-lg font-semibold">
        {graph && item.document
          ? documentDisplayName(item.document)
          : (item.sourceTitle ?? item.title)}
      </h2>
      {graph && <p className="text-sm text-muted-foreground">{item.title}</p>}
      {notices}
      {preview ??
        (graph ? null : item.document ? (
          <Link
            to={`/document?path=${encodeURIComponent(item.document)}`}
            className="focus-ring inline-flex w-fit items-center gap-1 text-sm text-primary hover:underline"
          >
            <FileTextIcon className="size-4" aria-hidden="true" />
            {documentDisplayName(item.document)}
          </Link>
        ) : (
          <p className="text-sm text-muted-foreground">
            {item.kind === 'content_check' ? item.title : '문서 간 대응'}
          </p>
        ))}
      {/* 추출 상태는 위 한 줄(관계 추출 전 등)이 곧 설명이라 긴 문단을 두지 않습니다(시안 TD-04). */}
      {item.detail && !graph && !preview && (
        <p className="text-sm text-muted-foreground">{item.detail}</p>
      )}
      {item.evidence && (
        <section
          aria-label="원문 근거"
          className="grid gap-1 rounded-lg bg-muted/50 p-3 text-sm leading-6"
        >
          <span className="text-xs text-muted-foreground">
            원문 근거
            {item.evidence.location ? ` · ${item.evidence.location}` : ''}
          </span>
          <blockquote data-review-evidence="" className="whitespace-pre-wrap">
            {item.evidence.quote}
          </blockquote>
        </section>
      )}
      {item.kind !== 'correspondence_judgment' &&
        item.href &&
        item.actionLabel && (
          <div className="flex flex-wrap gap-2">
            {/* 시안 TD-04: ‘관계 추출’은 문서 화면을 열며 바로 추출을 시작하고, ‘문서 열기’는 문서만 엽니다. */}
            <Button
              asChild
              size="sm"
              className={kind === 'content' ? 'w-full' : 'w-fit'}
            >
              <Link
                to={graph ? `${item.href}&extract=1` : item.href}
                data-review-action=""
              >
                {graph && <RefreshCwIcon />}
                {item.actionLabel}
                {!graph && <ArrowRightIcon />}
              </Link>
            </Button>
            {graph && (
              <Button asChild size="sm" variant="outline" className="w-fit">
                <Link to={item.href}>문서 열기</Link>
              </Button>
            )}
          </div>
        )}
    </>
  );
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
  refreshRequired,
  hasIncompleteScope,
  onLoadMore,
  fallbackFocus,
  initialSelectedKey,
  renderWorkbench,
  renderContentPreview,
  onDecided,
  initialCheckDocument,
  onContinue,
}: ReviewQueueResultsProps): JSX.Element {
  const [checkDocument, setCheckDocument] = useState(initialCheckDocument);
  const finished = useRelationTodo(
    !!checkDocument && !hasIncompleteScope && !refreshRequired,
    checkDocument ?? undefined,
    page.scopeKey,
  );
  const nextDocument = finished?.documents[0];
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const listPane = useRef<HTMLElement>(null);
  const detailHeading = useRef<HTMLHeadingElement>(null);
  const selectedButton = useRef<HTMLButtonElement | null>(null);
  const pendingFocus = useRef<'detail' | 'list' | null>(null);
  const [wide, setWide] = useState(false);
  const [selectedKey, setSelectedKey] = useState<string | null>(
    initialSelectedKey,
  );
  // 판단 직후 다음 문서 안내(finished)가 있거나 목록을 새로 확인해야 하면 자동으로 고르지 않습니다.
  const autoPicked = useRef(initialCheckDocument !== null || refreshRequired);
  // 자동으로 고른 항목은 좁은 화면으로 바뀌면 풀어 목록이 먼저 보이게 합니다. 사람이 고르면 비웁니다.
  const autoKey = useRef<string | null>(null);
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

  useLayoutEffect((): (() => void) | undefined => {
    const element = root.current;
    if (!element) return;
    /** 화면 전체가 아닌 실제 본문 너비로 두 칸의 표시 여부를 결정합니다. */
    const measure = (): void => {
      const pageWidth =
        element.closest('[data-review-page]')?.getBoundingClientRect().width ??
        element.getBoundingClientRect().width;
      const nextWide = pageWidth >= 900;
      if (!nextWide && autoKey.current !== null) {
        const auto = autoKey.current;
        autoKey.current = null;
        setSelectedKey((current: string | null): string | null =>
          current === auto ? null : current,
        );
      } else if (
        !nextWide &&
        listPane.current?.contains(document.activeElement)
      )
        pendingFocus.current = 'detail';
      setWide(nextWide);
      // 넓은 화면에서 처음 열면 첫 관계 판단(없으면 첫 항목)을 골라 오른쪽 칸을 채웁니다(시안 TD-01).
      if (nextWide && !autoPicked.current) {
        autoPicked.current = true;
        setSelectedKey((current: string | null): string | null => {
          if (current !== null) return current;
          autoKey.current = firstPick.current;
          return firstPick.current;
        });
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
  function select(key: string, button: HTMLButtonElement): void {
    setCheckDocument(null);
    autoKey.current = null;
    selectedButton.current = button;
    pendingFocus.current = 'detail';
    setSelectedKey(key);
  }

  /** 판단하지 않고 목록의 다음 항목(끝이면 처음)을 엽니다. */
  function skip(): void {
    const index = items.findIndex(
      (entry: ReviewQueueItem): boolean => entry.key === selectedKey,
    );
    const next = items[index + 1] ?? items[0];
    if (!next || next.key === selectedKey) return;
    setSelectedKey(next.key);
  }

  /** 숨겨진 목록을 다시 표시한 다음 원래 선택 행으로 초점을 돌립니다. */
  function close(): void {
    pendingFocus.current = 'list';
    autoKey.current = null;
    setSelectedKey(null);
  }

  const workbench = item
    ? (renderWorkbench?.(
        item,
        (): void => {
          const index = items.findIndex(
            (entry: ReviewQueueItem): boolean => entry.key === item.key,
          );
          const document = item.document;
          const left = items.some(
            (entry: ReviewQueueItem): boolean =>
              entry.key !== item.key &&
              entry.document === document &&
              todoKind(entry.kind) === 'relation',
          );
          if (document && !left) {
            onDecided(null, document);
            return;
          }
          onDecided(
            items[index + 1]?.key ?? items[index - 1]?.key ?? null,
            null,
          );
        },
        page.kindCounts.relation,
        skip,
        (): void => onMissing(item.key),
      ) ?? null)
    : null;
  const doneCard =
    finished && checkDocument && !item ? (
      <div className="grid content-start gap-4" data-review-done="">
        <div className="flex items-start gap-3">
          <span
            className="flex size-8 shrink-0 items-center justify-center rounded-full bg-success-soft text-success"
            aria-hidden="true"
          >
            <CheckIcon className="size-4" />
          </span>
          <div className="grid gap-0.5">
            <h2 tabIndex={-1} className="text-lg font-semibold">
              이 문서의 관계를 모두 판단했습니다
            </h2>
            <p className="text-sm text-muted-foreground">
              {documentDisplayName(checkDocument)}
            </p>
          </div>
        </div>
        {nextDocument ? (
          <button
            type="button"
            data-slot="list-row"
            className="focus-ring flex items-center gap-3 rounded-lg border p-3 text-left hover:bg-accent"
            onClick={(): void => {
              const next = items.find(
                (entry: ReviewQueueItem): boolean =>
                  entry.kind === 'document_claim' &&
                  entry.document === nextDocument.path,
              );
              setCheckDocument(null);
              if (!next) {
                onContinue(nextDocument.path);
                return;
              }
              pendingFocus.current = 'detail';
              setSelectedKey(next.key);
            }}
          >
            <span className="grid min-w-0 flex-1 gap-0.5">
              <span className="text-xs text-muted-foreground">
                다음으로 판단할 문서
              </span>
              <span className="truncate font-medium">
                {documentDisplayName(nextDocument.path)}
              </span>
              <span className="text-xs text-muted-foreground">
                판단 대기 {nextDocument.count}
              </span>
            </span>
            <span className="flex shrink-0 items-center gap-1 text-sm font-medium text-primary">
              이어서 판단
              <ArrowRightIcon className="size-4" aria-hidden="true" />
            </span>
          </button>
        ) : finished.total === 0 ? (
          <p className="text-sm text-muted-foreground">
            판단할 관계가 남은 다른 문서가 없습니다.
          </p>
        ) : null}
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" asChild>
            <Link
              to={`/ontology?path=${encodeURIComponent(checkDocument)}&document=${encodeURIComponent(checkDocument)}`}
            >
              판단 결과를 지도에서 보기
            </Link>
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={(): void => setCheckDocument(null)}
          >
            할 일 전체 ({finished.total})
          </Button>
        </div>
      </div>
    ) : null;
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
        key={item?.key ?? 'unselected'}
        id={`${id}-detail`}
        aria-label="선택한 검토 항목"
        hidden={!item && !wide}
        data-review-detail={item ? '' : undefined}
        className={cn(
          'grid min-h-0 min-w-0 content-start gap-4 overflow-y-auto rounded-xl border p-4',
          !item && !wide && 'hidden',
        )}
      >
        {item && workbench ? (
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
            {workbench}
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
  // 문서 상세 · 지도의 ‘할 일에서 판단’은 ?document= 로 그 문서만 거른 채 들어옵니다(TD-02).
  const routeDocument = params.get('document');
  const lastMissing = useRef<string | null>(null);
  const [todo, setTodo] = useState<TodoFilter>({
    kind: 'all',
    document: routeDocument,
    query: '',
  });
  // 판단 저장 뒤 목록을 다시 읽어도 다음 항목이 이어서 열리게 하는 힌트입니다.
  const [advance, setAdvance] = useState<{
    key: string | null;
    checkDocument: string | null;
    scopeKey: string;
  } | null>(null);
  /** 거르기를 바꾸면 직전 목록의 선택·완료 안내를 이어받지 않습니다. */
  function changeFilter(filter: TodoFilter): void {
    setAdvance(null);
    setTodo(filter);
  }
  // 보관된 화면도 주소에서 문서가 바뀌거나 빠지면 이전 선택을 같은 렌더에서 버립니다.
  if (todo.document !== routeDocument) {
    changeFilter({ ...todo, document: routeDocument });
  }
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
  const model = useReviewQueue(queueStates, {
    kind: todo.kind,
    document: todo.document,
    text: appliedText,
  });
  const page = model.page;
  const items = page?.items ?? [];
  const kindCounts = page?.kindCounts ?? emptyKindCounts;
  const filtered =
    todo.kind !== 'all' || todo.document !== null || todo.query.trim() !== '';
  const hasIncompleteScope =
    page !== null &&
    (!page.scopeComplete || page.truncated || page.skipped.length > 0);
  const error = model.error ? friendlyError(model.error) : null;
  const reload = (): void => {
    setAdvance(null);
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
  // 조회 안내는 도구줄 아래, 목록 위에 둡니다.
  const queueNotices = (
    <div className="grid gap-2 empty:hidden">
      {error && page && (
        <Alert variant="destructive">
          <AlertTitle>할 일을 새로 불러오지 못했습니다</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {(model.refreshRequired || page?.requiresRefresh) && (
        <Alert variant="warning">
          <AlertTitle>목록을 새로 확인해 주세요</AlertTitle>
          <AlertDescription>
            조회 기준이 바뀌었습니다. 새로고침으로 첫 목록부터 다시 확인할 수
            있습니다.
          </AlertDescription>
        </Alert>
      )}
      {page && (hasIncompleteScope || page.messages.length > 0) && (
        <Alert variant="warning" data-review-coverage="">
          <AlertTitle>
            일부만 불러왔습니다 · {page.items.length.toLocaleString('ko-KR')} /{' '}
            {page.totalItems.toLocaleString('ko-KR')}건
          </AlertTitle>
          <AlertDescription>
            {page.messages.length > 0
              ? page.messages.map(
                  (message: string, index: number): JSX.Element => (
                    <p key={`${index}:${message}`}>{message}</p>
                  ),
                )
              : '정해진 한도 안에서 조회했습니다. 누락된 자료와 조회 한도를 확인해 주세요.'}
          </AlertDescription>
        </Alert>
      )}
      {page && page.skipped.length > 0 && (
        <details
          className="rounded-md border px-3 py-2 text-sm"
          data-review-skipped=""
        >
          <summary className="cursor-pointer text-muted-foreground">
            확인하지 못한 대상 {page.skipped.length}건
          </summary>
          <ul className="m-0 mt-2 grid list-none gap-1 p-0">
            {page.skipped.map(
              (entry: SkippedItem, index: number): JSX.Element => (
                <li
                  key={`${index}:${entry.kind}:${entry.reference}`}
                  className="flex gap-2"
                >
                  <strong className="font-medium">
                    {entry.kind === 'document'
                      ? documentDisplayName(entry.reference)
                      : reviewQueueKindLabel(entry.kind)}
                  </strong>
                  <span className="text-muted-foreground">
                    {reviewQueueSkippedReason(entry.code)}
                  </span>
                </li>
              ),
            )}
          </ul>
        </details>
      )}
    </div>
  );
  const toolbar = (
    <>
      <TodoTabs
        tab="todo"
        unread={unreadNews}
        count={page ? kindCounts.all : null}
      />
      <div className="flex flex-wrap items-center gap-2">
        <ToggleGroup
          type="single"
          variant="outline"
          size="sm"
          aria-label="종류로 거르기"
          value={todo.kind}
          onValueChange={(value: string): void => {
            if (value)
              changeFilter({ ...todo, kind: value as TodoKind | 'all' });
          }}
        >
          {todoKinds.map((kind: TodoKind | 'all'): JSX.Element => {
            const look = kind === 'all' ? null : kindToggleIcons[kind];
            const KindIcon = look?.icon;
            return (
              <ToggleGroupItem key={kind} value={kind} data-todo-kind={kind}>
                {KindIcon && <KindIcon className={look.tone} />}
                {kind === 'all' ? '전체' : todoKindLabels[kind]}
                <span className="tabular-nums text-muted-foreground">
                  {kindCounts[kind]}
                </span>
              </ToggleGroupItem>
            );
          })}
        </ToggleGroup>
        {todo.document && (
          <Badge variant="outline" className="h-8 gap-2 pl-3 pr-1 text-sm">
            문서: {documentDisplayName(todo.document)}
            <button
              type="button"
              data-slot="chip-remove"
              aria-label="문서 거르기 풀기"
              className="focus-ring rounded-sm p-0.5 hover:bg-muted"
              onClick={clearDocument}
            >
              <XIcon className="!size-3.5" />
            </button>
          </Badge>
        )}
        <div className="ml-auto flex items-center gap-2">
          <InputGroup
            icon={SearchIcon}
            type="search"
            aria-label="할 일 찾기"
            placeholder="개념 · 문서로 찾기"
            containerClassName={cn('h-8 w-64', tooLong && 'border-destructive')}
            aria-invalid={tooLong}
            aria-describedby={tooLong ? searchErrorId : undefined}
            trailing={
              todo.query && (
                <button
                  type="button"
                  aria-label="검색어 지우기"
                  className="focus-ring rounded-sm"
                  onClick={(): void => changeFilter({ ...todo, query: '' })}
                >
                  <XIcon className="size-4" />
                </button>
              )
            }
            value={todo.query}
            onChange={(event: ChangeEvent<HTMLInputElement>): void =>
              changeFilter({ ...todo, query: event.target.value })
            }
          />
          <Button
            variant="outline"
            size="icon-sm"
            onClick={reload}
            disabled={model.busy}
            aria-label="새로고침"
            title="새로고침"
          >
            <RefreshCwIcon className={cn(model.busy && 'animate-spin')} />
          </Button>
        </div>
        {tooLong && (
          <p
            id={searchErrorId}
            role="alert"
            className="w-full text-sm text-destructive"
          >
            검색어는 200자까지 입력할 수 있습니다.
          </p>
        )}
      </div>
    </>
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
          key={`${page.scopeKey}:${page.snapshotRevision}:${model.refreshRequired || page.requiresRefresh}`}
          toolbar={toolbar}
          notices={queueNotices}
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
          refreshRequired={model.refreshRequired || page.requiresRefresh}
          hasIncompleteScope={hasIncompleteScope}
          onLoadMore={model.loadMore}
          fallbackFocus={queuePanel}
          initialSelectedKey={
            advance?.scopeKey === page.scopeKey ? advance.key : null
          }
          renderWorkbench={renderWorkbench}
          renderContentPreview={renderContentPreview}
          initialCheckDocument={
            advance?.scopeKey === page.scopeKey ? advance.checkDocument : null
          }
          onContinue={(document: string): void => {
            changeFilter({ ...todo, kind: 'relation', query: '' });
            setAppliedText('');
            setParams({ document });
          }}
          onDecided={(
            nextKey: string | null,
            checkDocument: string | null,
          ): void => {
            setAdvance({
              key: nextKey,
              checkDocument,
              scopeKey: page.scopeKey,
            });
            model.reload();
          }}
        />
      )}
    </div>
  );
}
