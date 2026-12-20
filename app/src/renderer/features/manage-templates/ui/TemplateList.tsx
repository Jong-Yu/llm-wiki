import { useState } from 'react';
import type { ChangeEvent, JSX, SubmitEvent } from 'react';
import { LoaderCircle, Plus, RefreshCw, Star } from 'lucide-react';
import type {
  TemplateSession,
  TemplateSummary,
} from '@contracts/templates.contract';
import { templatesGateway } from '@renderer/platform/templates';
import {
  templateFileType,
  useTemplateCatalogQuery,
} from '@renderer/domains/templates';
import { cn } from '@renderer/shared/lib/cn';
import { Button } from '@renderer/shared/ui/Button';
import { Icon } from '@renderer/shared/ui/Icon';
import { SearchInput } from '@renderer/shared/ui/SearchInput';
import { StatusNotice } from '@renderer/shared/ui/StatusNotice';
import {
  Button as KitButton,
  EmptyState,
  LoadingRows,
  NoResults,
  ToggleGroup,
  ToggleGroupItem,
} from '@renderer/shared/ui/kit';
import { useTemplateStar } from '../model/useTemplateStar';
import { TemplateThumb } from './TemplateThumb';
import styles from './TemplateWorkspace.module.scss';

type TemplateListProps = {
  session: TemplateSession;
  items: TemplateSummary[];
  onOpen: (id: string) => void;
  onRegister?: () => void;
  onRefresh?: () => void;
  refreshing?: boolean;
};
const PAGE_SIZE = 20;
const ALL = '__all__';
const NONE = '__none__';

/** 분류 이름. 비어 있으면 ‘분류 없음’입니다. */
function categoryOf(item: TemplateSummary): string {
  return item.category.trim() || NONE;
}

/** 템플릿 갤러리: 첫 장 그림 카드, 별표 · 자주 씀 묶음, 분류 거르기(시안 TP-01). */
export function TemplateList({
  session,
  items,
  onOpen,
  onRegister,
  onRefresh,
  refreshing = false,
}: TemplateListProps): JSX.Element {
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState(ALL);
  const [page, setPage] = useState(0);
  const star = useTemplateStar(session);
  const keyword = search.trim().toLocaleLowerCase();
  const filtered = useTemplateCatalogQuery(session, templatesGateway, keyword);
  const matched = new Set(
    filtered.data?.items.map((item: TemplateSummary): string => item.id),
  );
  const searching = !!keyword && filtered.isPending;
  const counts = new Map<string, number>();
  for (const item of items)
    counts.set(categoryOf(item), (counts.get(categoryOf(item)) ?? 0) + 1);
  // 시안 TP-01: 분류는 많이 쓰인 순서로, 같으면 가나다순으로 둡니다.
  const categories = [...counts.keys()]
    .filter((item: string): boolean => item !== NONE)
    .sort(
      (a: string, b: string): number =>
        (counts.get(b) ?? 0) - (counts.get(a) ?? 0) || a.localeCompare(b, 'ko'),
    );
  const activeCategory = counts.has(category) ? category : ALL;
  const matches = items.filter(
    (item: TemplateSummary): boolean =>
      (activeCategory === ALL || categoryOf(item) === activeCategory) &&
      (!keyword ||
        matched.has(item.id) ||
        `${item.name}\n${item.filename}\n${item.category}`
          .toLocaleLowerCase()
          .includes(keyword)),
  );
  const starred = matches
    .filter((item: TemplateSummary): boolean => item.starred)
    .sort(
      (a: TemplateSummary, b: TemplateSummary): number =>
        b.usageCount - a.usageCount,
    );
  const current = Math.min(
    page,
    Math.max(0, Math.ceil(matches.length / PAGE_SIZE) - 1),
  );
  const visible = matches.slice(current * PAGE_SIZE, (current + 1) * PAGE_SIZE);
  if (items.length === 0)
    return (
      // 시안 TP-02: 점선 칸의 빈 상태와 ‘템플릿 등록’ 단추입니다.
      <EmptyState
        title="아직 템플릿이 없습니다"
        description="자주 쓰는 양식(Word · 엑셀 · PPT)을 올리면 AI 채팅에서 그 양식으로 답을 받습니다."
      >
        {onRegister && (
          <KitButton onClick={onRegister}>
            <Plus />
            템플릿 등록
          </KitButton>
        )}
      </EmptyState>
    );
  const card = (item: TemplateSummary): JSX.Element => (
    <li
      key={item.id}
      className="group relative grid list-none gap-2 rounded-lg border border-border bg-background p-2 hover:border-primary/40 hover:shadow-sm"
    >
      <button
        type="button"
        aria-label={item.name}
        title={item.filename}
        className={cn(styles.cardOpen, 'grid gap-2 text-left')}
        onClick={(): void => onOpen(item.id)}
      >
        <span className="block bg-muted/40 p-3">
          <TemplateThumb session={session} template={item} />
        </span>
        <span className="grid gap-0.5 px-1 pb-1">
          <span className="truncate text-sm font-medium" title={item.name}>
            {item.name}
          </span>
          <span className="flex items-center gap-2 text-xs text-muted-foreground">
            <span className={styles.kind}>
              {templateFileType(item.filename)}
            </span>
            {[
              item.category.trim(),
              item.usageCount > 0 ? `${item.usageCount}번 쓰임` : '아직 안 씀',
            ]
              .filter(Boolean)
              .join(' · ')}
          </span>
        </span>
      </button>
      <button
        type="button"
        aria-label={
          item.starred ? `${item.name} 별표 빼기` : `${item.name} 별표`
        }
        aria-pressed={item.starred}
        disabled={star.pending.has(item.id)}
        onClick={(): void => {
          void star.toggle(item.id, !item.starred);
        }}
        className={cn(
          styles.starButton,
          'absolute right-4 top-4 grid size-7 place-items-center rounded-md',
          !item.starred &&
            'opacity-0 group-hover:opacity-100 focus-visible:opacity-100',
        )}
      >
        <Star
          aria-hidden="true"
          className={cn(
            'size-4',
            item.starred
              ? 'fill-warning text-warning'
              : 'text-muted-foreground',
          )}
        />
      </button>
    </li>
  );
  return (
    // 시안 TP-01: 도구줄·별표·모든 템플릿 사이는 넉넉히 띄웁니다.
    <div className="grid gap-6">
      {keyword && filtered.error && (
        <StatusNotice tone="warning">
          지침을 검색하지 못했습니다. 목록에서 이름·파일명·분류만 찾았습니다.
        </StatusNotice>
      )}
      {keyword &&
        filtered.data &&
        (!filtered.data.complete || filtered.data.truncated) && (
          <StatusNotice tone="warning">
            일부 템플릿의 지침만 확인했습니다.
          </StatusNotice>
        )}
      {/* 시안 TP-01: 분류 거르기는 왼쪽, 검색은 오른쪽 한 줄입니다. 시안 TP-03: 검색 결과가 없으면 도구줄을 통째로 감추고 ‘검색어 지우기’만 둡니다. */}
      {!(keyword && !searching && matches.length === 0) && (
        <section
          className="flex flex-wrap items-center gap-2"
          aria-label="템플릿 찾기"
        >
          {categories.length > 0 && (
            <ToggleGroup
              type="single"
              variant="outline"
              aria-label="분류 거르기"
              className="flex-wrap"
              value={activeCategory}
              onValueChange={(value: string): void => {
                if (!value) return;
                setCategory(value);
                setPage(0);
              }}
            >
              <ToggleGroupItem value={ALL}>
                전체
                <span className="ml-1 font-normal opacity-70">
                  {items.length}
                </span>
              </ToggleGroupItem>
              {categories.map((value: string): JSX.Element => (
                <ToggleGroupItem key={value} value={value}>
                  {value}
                  <span className="ml-1 font-normal opacity-70">
                    {counts.get(value)}
                  </span>
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          )}
          <form
            className="w-full max-w-60 sm:ml-auto"
            role="search"
            onSubmit={(event: SubmitEvent<HTMLFormElement>): void => {
              event.preventDefault();
              setSearch(query);
              setPage(0);
            }}
          >
            <SearchInput
              label="템플릿 검색"
              placeholder="템플릿 이름 · 지침으로 찾기"
              maxLength={200}
              value={query}
              onChange={(event: ChangeEvent<HTMLInputElement>): void =>
                setQuery(event.target.value)
              }
            />
          </form>
          {onRefresh && (
            // 시안 TP-01: 검색 칸 옆 새로고침 단추입니다.
            <KitButton
              variant="outline"
              size="icon"
              aria-label="새로고침"
              disabled={refreshing}
              onClick={(): void => {
                onRefresh();
                if (keyword) void filtered.refetch();
              }}
            >
              {refreshing ? (
                <LoaderCircle className="animate-spin" />
              ) : (
                <RefreshCw />
              )}
            </KitButton>
          )}
        </section>
      )}
      {star.error && <StatusNotice tone="error">{star.error}</StatusNotice>}
      {!searching && starred.length > 0 && current === 0 && (
        <section className="grid gap-2.5" aria-label="별표 · 자주 씀">
          <h2 className="m-0 flex items-center gap-2 text-sm font-medium text-muted-foreground">
            <Star aria-hidden="true" className="size-4" />
            별표 · 자주 씀
          </h2>
          <ul className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(200px,1fr))] gap-3 p-0">
            {starred.map(card)}
          </ul>
        </section>
      )}
      {searching ? (
        <LoadingRows rows={4} />
      ) : visible.length > 0 ? (
        <section className="grid gap-2.5" aria-label="모든 템플릿">
          <h2 className="m-0 text-sm font-medium text-muted-foreground">
            {activeCategory === ALL ? '모든 템플릿' : '고른 분류'}{' '}
            {matches.length}
          </h2>
          <ul
            className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(200px,1fr))] gap-3 p-0"
            aria-label="템플릿 목록"
          >
            {visible.map(card)}
          </ul>
        </section>
      ) : (
        // 시안 TP-03: ‘…’와 맞는 결과가 없을 때 검색어를 지웁니다.
        <NoResults
          query={search.trim() || undefined}
          onClear={(): void => {
            setQuery('');
            setSearch('');
            setCategory(ALL);
            setPage(0);
          }}
        />
      )}
      {matches.length > PAGE_SIZE && (
        <nav className={styles.pagination} aria-label="템플릿 페이지">
          <Button
            variant="surface"
            aria-label="이전 페이지"
            disabled={current === 0}
            onClick={(): void => setPage(current - 1)}
          >
            <Icon name="chevron-left" />
          </Button>
          <b aria-current="page">{current + 1}</b>
          <Button
            variant="surface"
            aria-label="다음 페이지"
            disabled={(current + 1) * PAGE_SIZE >= matches.length}
            onClick={(): void => setPage(current + 1)}
          >
            <Icon name="chevron-right" />
          </Button>
        </nav>
      )}
    </div>
  );
}
