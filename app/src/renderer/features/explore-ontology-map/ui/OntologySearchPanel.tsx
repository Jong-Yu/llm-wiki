import { useState } from 'react';
import type { ChangeEvent, JSX, KeyboardEvent, SubmitEvent } from 'react';
import type {
  OntologyMapConcept,
  OntologySearchItem,
  OntologySearchPage,
} from '@contracts/ontologyExploration.contract';
import { documentDisplayName } from '@renderer/domains/documents';
import { conceptKey } from '../model/buildOntologyGraph';
import { OntologyCoverageNotice } from './OntologyCoverageNotice';
import type { ExplorationSeed } from '../model/useOntologyExploration';
import {
  Check,
  ChevronDown,
  Map as MapIcon,
  ChevronRight,
  FileText,
  LoaderCircle,
  Network,
  NetworkIcon,
  Plus,
  Search,
  X,
} from 'lucide-react';
import { Link } from 'react-router';
import {
  Badge,
  Button as KitButton,
  Checkbox,
  EmptyState,
  ErrorState,
  Input,
  LoadingRows,
  NoResults,
  ToggleGroup,
  ToggleGroupItem,
} from '@renderer/shared/ui/kit';
import { cn } from '@renderer/shared/lib/cn';
import { ontologyTermLabel } from '../model/ontologyLabels';

type SearchKind = 'all' | 'concept' | 'document';
const searchKinds: readonly { value: SearchKind; label: string }[] = [
  { value: 'all', label: '전체' },
  { value: 'concept', label: '개념' },
  { value: 'document', label: '문서' },
];

type OntologySearchPanelProps = {
  query: string;
  /** 검색어를 지우고 처음 목록으로 돌아갑니다. */
  onClear: () => void;
  input: string;
  kind: SearchKind;
  page: OntologySearchPage | null;
  searching: boolean;
  busy: string[];
  seeds: ExplorationSeed[];
  onInput: (value: string) => void;
  onSubmit: () => void;
  onKind: (kind: SearchKind) => void;
  onAdd: (concept: OntologyMapConcept) => void;
  /** 체크한 여러 개념을 한 지도에서 함께 봅니다(시안 OE-06). 없으면 체크 칸을 두지 않습니다. */
  onAddMany?: (concepts: OntologyMapConcept[]) => void;
  onMore: () => void;
  documentFilter: string | null;
  onDocument: (document: string | null) => void;
  onClose?: () => void;
  showIntroduction?: boolean;
  /** 처음 화면에서 지도를 못 불러오면 찾기 칸 아래 빨간 칸으로 보입니다(시안 OE-09). */
  error?: { title: string; description: string; onRetry: () => void } | null;
};

/** 전역 검색과 문서의 개념 목록을 시작 화면과 지도 옆에서 공유합니다. */
export function OntologySearchPanel(
  props: OntologySearchPanelProps,
): JSX.Element {
  const {
    query,
    onClear,
    input,
    kind,
    page,
    searching,
    busy,
    seeds,
    onInput,
    onSubmit,
    onKind,
    onAdd,
    onAddMany,
    onMore,
    onClose,
    documentFilter,
    onDocument,
  } = props;
  const recent = !query && !documentFilter;
  const [picked, setPicked] = useState<OntologyMapConcept[]>([]);
  const picking = !!onAddMany && !onClose;
  const emptyStart =
    recent &&
    page?.items.length === 0 &&
    seeds.length === 0 &&
    !onClose &&
    !searching;
  const showIntroduction =
    !onClose && (props.showIntroduction !== false || emptyStart);
  const statusLabel = (status: string): string =>
    status === 'needs_reextraction' || status === 'stale'
      ? '다시 추출 필요'
      : status === 'missing'
        ? '추출 전'
        : '상태 확인 필요';
  /** 개념은 이름·출처·추가 상태로 구분하고 문서는 개념 목록을 엽니다(시안 OE-07). */
  function renderItem(item: OntologySearchItem): JSX.Element {
    if (item.kind === 'concept') {
      const key = conceptKey(item.concept.document, item.concept.entity_id);
      const added = seeds.some(
        (seed: ExplorationSeed): boolean =>
          conceptKey(seed.concept.document, seed.concept.entity_id) === key,
      );
      const loading = busy.includes(key);
      const checked = picked.some(
        (concept: OntologyMapConcept): boolean =>
          conceptKey(concept.document, concept.entity_id) === key,
      );
      return (
        <li key={key} className={cn(picking && 'relative')}>
          {picking && (
            <Checkbox
              className="absolute left-3 top-1/2 z-10 -translate-y-1/2"
              checked={checked}
              aria-label={`${item.concept.name} 함께 보기로 고르기`}
              onCheckedChange={(value: boolean | 'indeterminate'): void =>
                setPicked(
                  (current: OntologyMapConcept[]): OntologyMapConcept[] =>
                    value === true
                      ? [...current, item.concept]
                      : current.filter(
                          (concept: OntologyMapConcept): boolean =>
                            conceptKey(concept.document, concept.entity_id) !==
                            key,
                        ),
                )
              }
            />
          )}
          <button
            data-slot="map-control"
            type="button"
            className={cn(
              'flex w-full items-center gap-3 rounded-lg border p-3 text-left hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60',
              (added || checked) && 'border-primary/40 bg-primary-soft/30',
              picking && 'pl-10',
            )}
            disabled={loading}
            aria-label={`${item.concept.name} ${loading ? '불러오는 중' : added ? '추가됨 · 지도에서 보기' : '지도에 추가'}`}
            onClick={(): void => onAdd(item.concept)}
          >
            <Network
              className="size-4 shrink-0 text-primary"
              aria-hidden="true"
            />
            <span className="grid min-w-0 flex-1">
              <span className="truncate font-medium">{item.concept.name}</span>
              <span className="truncate text-xs text-muted-foreground">
                {ontologyTermLabel(item.concept.type)} ·{' '}
                {documentDisplayName(item.concept.document)}
              </span>
            </span>
            <span className="flex shrink-0 items-center gap-1 text-sm text-muted-foreground">
              {loading ? (
                <>
                  <LoaderCircle
                    className="size-4 animate-spin"
                    aria-hidden="true"
                  />
                  추가 중
                </>
              ) : added ? (
                <>
                  <Check className="size-4 text-primary" aria-hidden="true" />
                  지도에 있음
                </>
              ) : onClose ? (
                <>
                  <Plus className="size-4" aria-hidden="true" />
                  지도에 추가
                </>
              ) : (
                '지도에서 보기'
              )}
            </span>
            <ChevronRight
              className="size-4 shrink-0 text-muted-foreground"
              aria-hidden="true"
            />
          </button>
        </li>
      );
    }
    return (
      <li key={item.ref.document}>
        <button
          data-slot="map-control"
          type="button"
          // 시안 OE-06: 검색 결과의 문서는 테두리 없는 한 줄(이름 · 개념 · 관계)입니다.
          className={cn(
            'flex w-full items-center gap-3 rounded-lg text-left hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
            recent ? 'border p-3' : 'px-3 py-2 text-sm',
          )}
          title={item.title}
          aria-label={recent ? undefined : `${item.title} · 개념 목록 열기`}
          onClick={(): void => onDocument(item.ref.document)}
        >
          <FileText
            className="size-4 shrink-0 text-muted-foreground"
            aria-hidden="true"
          />
          {recent ? (
            <span className="grid min-w-0 flex-1">
              <span className="truncate font-medium">{item.title}</span>
              <span className="text-xs text-muted-foreground">
                개념 {item.concept_count.toLocaleString()} · 관계{' '}
                {item.relation_count.toLocaleString()}
              </span>
            </span>
          ) : (
            <span className="min-w-0 flex-1 truncate">
              {item.title}
              <span className="text-muted-foreground">
                {' '}
                · 개념 {item.concept_count.toLocaleString()} · 관계{' '}
                {item.relation_count.toLocaleString()}
              </span>
            </span>
          )}
          {item.ref.status !== 'ready' ? (
            <Badge variant="warning">{statusLabel(item.ref.status)}</Badge>
          ) : (
            recent && <Badge variant="success">최신</Badge>
          )}
          <ChevronRight
            className="size-4 shrink-0 text-muted-foreground"
            aria-hidden="true"
          />
        </button>
      </li>
    );
  }
  const concepts = page?.items.filter(
    (item: OntologySearchItem): boolean => item.kind === 'concept',
  );
  const documents = page?.items.filter(
    (item: OntologySearchItem): boolean => item.kind !== 'concept',
  );
  return (
    <section
      onKeyDown={(event: KeyboardEvent<HTMLElement>): void => {
        if (event.key === 'Escape' && onClose) {
          event.preventDefault();
          onClose();
        }
      }}
      className={cn(
        'flex min-h-0 w-full flex-col',
        onClose ? 'overflow-y-auto' : '',
      )}
      data-empty-start={emptyStart || undefined}
      aria-label="전체 문서에서 개념 찾기"
    >
      {onClose && (
        <header className="flex items-center gap-2 border-b px-4 py-3">
          <h2 className="m-0 flex-1 text-md font-semibold">
            {documentFilter ? '문서의 개념' : '개념 추가'}
          </h2>
          <KitButton
            variant="ghost"
            size="icon-sm"
            onClick={onClose}
            aria-label="개념 찾기 닫기"
          >
            <X />
          </KitButton>
        </header>
      )}
      <div
        className={cn(
          'grid w-full content-start gap-4',
          onClose ? 'p-4' : 'mx-auto max-w-page p-6',
        )}
      >
        {!onClose && (
          <h2 className="sr-only">
            {documentFilter
              ? '문서의 개념'
              : query
                ? `“${query}” 검색 결과`
                : '개념 탐색'}
          </h2>
        )}
        {/* 시안 OE-06~09: 찾기 칸은 w-96 하나이고 Enter로 찾습니다(따로 ‘검색’ 단추 없음). */}
        <form
          className={cn(
            'flex items-center gap-2',
            // 결과가 있는 검색(시안 OE-06)은 칸을 넓게, 처음 · 없음 · 실패(OE-07~09)는 w-96입니다.
            !onClose && !(query && page?.items.length) && 'w-96 max-w-full',
          )}
          onSubmit={(event: SubmitEvent<HTMLFormElement>): void => {
            event.preventDefault();
            onSubmit();
          }}
        >
          <label className="relative min-w-0 flex-1">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              autoFocus
              className="pl-9"
              aria-label="전체 문서에서 개념이나 문서 검색"
              placeholder="개념이나 문서 이름으로 찾기"
              value={input}
              maxLength={200}
              onChange={(event: ChangeEvent<HTMLInputElement>): void =>
                onInput(event.target.value)
              }
            />
          </label>
          {onClose && (
            <KitButton type="submit" variant="outline">
              검색
            </KitButton>
          )}
        </form>
        {documentFilter && (
          <div className="flex items-center gap-2 text-sm">
            <FileText
              className="size-4 text-muted-foreground"
              aria-hidden="true"
            />
            <span className="min-w-0 flex-1 truncate">
              개념 목록 · {documentDisplayName(documentFilter)}
            </span>
            <KitButton
              variant="ghost"
              size="sm"
              onClick={(): void => onDocument(null)}
            >
              목록 닫기
            </KitButton>
          </div>
        )}
        {query && !documentFilter && (
          <ToggleGroup
            type="single"
            variant="outline"
            size="sm"
            className="justify-self-start"
            aria-label="검색 대상"
            value={kind}
            onValueChange={(value: string): void => {
              if (
                value === 'all' ||
                value === 'concept' ||
                value === 'document'
              )
                onKind(value);
            }}
          >
            {searchKinds.map(
              (option: { value: SearchKind; label: string }): JSX.Element => (
                <ToggleGroupItem key={option.value} value={option.value}>
                  {option.label}
                </ToggleGroupItem>
              ),
            )}
          </ToggleGroup>
        )}
        {props.error ? (
          <ErrorState
            title={props.error.title}
            description={props.error.description}
            onRetry={props.error.onRetry}
            retryLabel="다시 불러오기"
          />
        ) : emptyStart ? (
          // 시안 OE-08: 작업 공간에 문서가 없으면 개념도 없으므로 문서 등록으로 안내합니다.
          <EmptyState
            title="아직 개념이 없습니다"
            description="문서를 등록하면 개념과 관계가 만들어집니다."
          >
            <KitButton variant="outline" asChild>
              <Link to="/register">문서 등록</Link>
            </KitButton>
          </EmptyState>
        ) : (
          !query &&
          !documentFilter &&
          showIntroduction && (
            <EmptyState
              icon={NetworkIcon}
              title="어떤 개념부터 살펴볼까요?"
              description="전체 문서에서 찾아 연결을 따라가 보세요."
            />
          )
        )}
        <div className="grid gap-4" aria-busy={searching}>
          {page && searching && (
            <p className="m-0 text-sm text-muted-foreground" role="status">
              검색 결과를 갱신하고 있습니다.
            </p>
          )}
          {!page && searching ? (
            <div role="status" aria-label="검색 결과 불러오는 중">
              <LoadingRows rows={recent ? 5 : 3} />
            </div>
          ) : (
            <>
              {concepts && concepts.length > 0 && (
                <section className="grid gap-1">
                  <h3 className="m-0 text-sm font-medium text-muted-foreground">
                    개념 {concepts.length.toLocaleString()}
                    {!onClose && (
                      <span className="font-normal">
                        {' '}
                        · 누르면 지도로{picking ? ', 체크하면 함께 보기' : ''}
                      </span>
                    )}
                  </h3>
                  <ul className="m-0 grid list-none gap-1 p-0">
                    {concepts.map(renderItem)}
                  </ul>
                </section>
              )}
              {documents && documents.length > 0 && (
                <section className="grid gap-1">
                  <h3 className="m-0 flex items-center text-sm font-medium text-muted-foreground">
                    <span className="flex-1">
                      {recent ? '최근 변경된 문서' : `문서 ${documents.length}`}
                    </span>
                    {recent && (
                      <span className="font-normal">
                        최근 {documents.length}개
                      </span>
                    )}
                  </h3>
                  <ul className="m-0 grid list-none gap-1 p-0">
                    {documents.map(renderItem)}
                  </ul>
                </section>
              )}
            </>
          )}
          {picking && picked.length > 0 && (
            // 시안 OE-06: 고른 개념이 있으면 아래에 함께 보기 줄을 둡니다.
            <div
              className="flex flex-wrap items-center gap-2 rounded-lg border bg-card p-3 text-sm shadow-sm"
              role="status"
            >
              <span className="min-w-0 flex-1 truncate">
                {picked.length}개 골랐습니다 ·{' '}
                {picked
                  .map((concept: OntologyMapConcept): string => concept.name)
                  .join(', ')}
              </span>
              <KitButton
                variant="ghost"
                size="sm"
                onClick={(): void => setPicked([])}
              >
                고르기 풀기
              </KitButton>
              <KitButton
                size="sm"
                onClick={(): void => {
                  const next = picked;
                  setPicked([]);
                  onAddMany?.(next);
                }}
              >
                <MapIcon />
                함께 지도로 보기
              </KitButton>
            </div>
          )}
          {page?.items.length === 0 && !recent && (
            <NoResults query={query} onClear={onClear} />
          )}
          {page && (
            <OntologyCoverageNotice
              coverage={page.coverage}
              scope="검색 대상 전체 문서"
            />
          )}
          {page && page.items.length > 0 && (
            <footer className="flex items-center gap-2 text-xs text-muted-foreground">
              <span className="flex-1">
                {recent
                  ? `전체 문서 ${page.total.toLocaleString()}개 중 최근 ${page.items.length}개`
                  : page.next_cursor
                    ? `불러온 ${page.items.length} / ${page.total.toLocaleString()}건`
                    : documentFilter
                      ? `개념 ${page.total.toLocaleString()}개`
                      : `검색 결과 ${page.total.toLocaleString()}건`}
              </span>
              {page.next_cursor && (
                <KitButton
                  variant="ghost"
                  size="sm"
                  disabled={searching}
                  onClick={onMore}
                >
                  {searching
                    ? '불러오는 중'
                    : recent
                      ? '문서 더 보기'
                      : '더 보기'}
                  <ChevronDown />
                </KitButton>
              )}
            </footer>
          )}
        </div>
      </div>
    </section>
  );
}
