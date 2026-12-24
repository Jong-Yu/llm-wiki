import { useState } from 'react';
import type { JSX } from 'react';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { conceptTypeSchema } from '@contracts/ontologyExploration.contract';
import type {
  ConceptType,
  OntologyGlossaryCard,
  OntologyMapConcept,
  OntologyMapPreview,
  OntologySearchItem,
  OntologySearchPage,
  OntologyTypesPage,
} from '@contracts/ontologyExploration.contract';
import { ArrowRight, Check, Sparkles } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { documentDisplayName } from '@renderer/domains/documents';
import { cn } from '@renderer/shared/lib/cn';
import {
  Badge,
  Button,
  ErrorState,
  LoadingRows,
  NoResults,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@renderer/shared/ui/kit';
import {
  ontologySearchOptions,
  ontologyConceptNotesOptions,
  ontologyTypesOptions,
} from '../api/ontologyExploration.queries';
import { ontologyTypes } from '../model/ontologyLabels';
import type { OntologyScope } from '../model/ontologyMap.types';
import { OntologyCoverageNotice } from './OntologyCoverageNotice';
import { typeColor, typeIcon } from './OntologyGraphCanvas';
import { explorationLabel } from '../model/useOntologyExploration';
import { predicateText } from '../model/buildOntologyGraph';
import styles from './OntologyStructure.module.scss';

type OntologyStructureProps = {
  scope: OntologyScope | null;
  /** 표의 개념을 지도에서 열 때 부릅니다. */
  onOpen: (concept: OntologyMapConcept) => void;
};

type ConceptRow = Extract<OntologySearchItem, { kind: 'concept' }>;

/** 유형 이름(9가지 밖이면 원래 값)을 돌려줍니다. */
function typeLabel(value: string): string {
  return (
    ontologyTypes.find(
      (item: (typeof ontologyTypes)[number]): boolean => item.value === value,
    )?.label ?? value
  );
}

/** 서버가 센 유형별 개수를 9가지 순서대로 찾습니다. */
function countOf(page: OntologyTypesPage | undefined, value: string): number {
  return (
    page?.types.find(
      (item: OntologyTypesPage['types'][number]): boolean =>
        item.type === value,
    )?.count ?? 0
  );
}

/** ‘구조’ 보기: 왼쪽 유형 트리(유형별 개념 수)와 오른쪽 개념 표(관계 수·AI 추출 그대로인 수). */
export function OntologyStructure({
  scope,
  onOpen,
}: OntologyStructureProps): JSX.Element {
  const [selected, setSelected] = useState<ConceptType | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  // 시안 OE-05 ‘전체 / 전문가 판단만 / AI 추출 포함’: 불러온 개념을 관계의 판단 상태로 거릅니다(D-186).
  const [origin, setOrigin] = useState<'all' | 'reviewed' | 'machine'>('all');
  const types = useQuery(ontologyTypesOptions(scope));
  const concepts = useInfiniteQuery({
    ...ontologySearchOptions(scope, {
      kind: 'concept',
      limit: 50,
      ...(selected ? { concept_type: selected } : {}),
    }),
    enabled: scope !== null,
  });
  const rows = (concepts.data?.pages ?? []).flatMap(
    (page: OntologySearchPage): ConceptRow[] =>
      page.items.filter(
        (item: OntologySearchItem): item is ConceptRow =>
          item.kind === 'concept',
      ),
  );
  const total = concepts.data?.pages[0]?.total ?? 0;
  const shown = rows.filter((row: ConceptRow): boolean =>
    origin === 'all'
      ? true
      : origin === 'machine'
        ? row.pending_count !== 0
        : row.pending_count !== null &&
          row.pending_count !== undefined &&
          row.relation_count - row.pending_count > 0,
  );
  const rowKey = (row: ConceptRow): string =>
    `${row.concept.document}:${row.concept.entity_id}`;
  // 시안 OE-05: 고른 줄이 없으면 첫 줄의 상세를 오른쪽에 보입니다.
  const current =
    shown.find((row: ConceptRow): boolean => rowKey(row) === picked) ??
    shown[0];
  const notes = useQuery(ontologyConceptNotesOptions(scope, current?.concept));
  const definition = conceptDefinition(notes.data);
  const pendingTotal = shown.reduce(
    (sum: number, row: ConceptRow): number => sum + (row.pending_count ?? 0),
    0,
  );
  const coverage = types.data?.coverage;
  return (
    // 시안 OE-05: 왼쪽 유형 목록과 오른쪽 표를 세로 선으로 나눈 한 판입니다.
    <div className="grid min-h-0 flex-1 grid-cols-[220px_minmax(0,1fr)_300px] divide-x overflow-hidden rounded-lg border bg-card">
      <nav
        aria-label="개념 유형"
        className="flex min-h-0 flex-col gap-0.5 overflow-auto p-3"
      >
        <p className="mb-1 px-2 text-xs text-muted-foreground">
          {types.data
            ? `유형 · 개념 ${types.data.total}`
            : '유형별 개수를 세는 중'}
        </p>
        {[
          { value: null, label: '전체', count: types.data?.total ?? 0 },
          ...ontologyTypes.map(
            (
              item: (typeof ontologyTypes)[number],
            ): { value: ConceptType | null; label: string; count: number } => ({
              value: conceptTypeSchema.safeParse(item.value).data ?? null,
              label: item.label,
              count: countOf(types.data, item.value),
            }),
          ),
        ]
          // 시안처럼 개념이 있는 유형만 보입니다.
          .filter(
            (item: { value: ConceptType | null; count: number }): boolean =>
              item.value === null || item.count > 0,
          )
          .map(
            (item: {
              value: ConceptType | null;
              label: string;
              count: number;
            }): JSX.Element => {
              const TypeIcon = item.value ? typeIcon(item.value) : null;
              return (
                <button
                  key={item.value ?? 'all'}
                  data-slot="map-control"
                  type="button"
                  aria-pressed={selected === item.value}
                  disabled={item.value !== null && item.count === 0}
                  onClick={(): void => setSelected(item.value)}
                  className={cn(
                    styles.typeItem,
                    'flex items-center justify-between rounded-md text-left text-sm',
                  )}
                >
                  <span className="flex items-center gap-2">
                    {TypeIcon && item.value && (
                      <TypeIcon
                        aria-hidden="true"
                        className="size-4"
                        style={{ color: typeColor(item.value) }}
                      />
                    )}
                    {item.label}
                  </span>
                  <span className="text-xs tabular-nums text-muted-foreground">
                    {item.count}
                  </span>
                </button>
              );
            },
          )}
        {types.data && types.data.other > 0 && (
          <p className="mt-1 text-sm text-muted-foreground">
            그 밖의 유형 {types.data.other}개
          </p>
        )}
        {types.data && types.data.relations.length > 0 && (
          // 시안 OE-05: 유형 아래 ‘관계 종류’ 목록(이름 · 개수). AI 추출만 있는 관계는 ‘(후보)’로 둡니다(D-186).
          <section aria-label="관계 종류" className="mt-4 grid gap-0.5">
            <p className="mb-1 px-2 text-xs text-muted-foreground">관계 종류</p>
            {types.data.relations.map(
              (item: OntologyTypesPage['relations'][number]): JSX.Element => (
                <div
                  key={item.label}
                  className="flex items-center justify-between gap-2 px-2 py-1 text-sm"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <ArrowRight
                      aria-hidden="true"
                      className="size-3.5 shrink-0 text-muted-foreground"
                    />
                    <span className="truncate">
                      {predicateText(item.label)}
                      {item.machine === item.count ? ' (후보)' : ''}
                    </span>
                  </span>
                  <span className="text-xs tabular-nums text-muted-foreground">
                    {item.count}
                  </span>
                </div>
              ),
            )}
            {!types.data.relations_complete && (
              <p className="px-2 text-xs text-muted-foreground">
                관계가 많아 일부만 셌습니다
              </p>
            )}
          </section>
        )}
      </nav>
      <section
        aria-label="개념 표"
        className="flex min-h-0 flex-col gap-2 overflow-auto p-4"
      >
        {coverage && (
          <OntologyCoverageNotice coverage={coverage} scope="유형별 개수" />
        )}
        {concepts.isError ? (
          <ErrorState
            title="개념 표를 불러오지 못했습니다"
            description={concepts.error.message}
            onRetry={(): void => {
              void concepts.refetch();
              void types.refetch();
            }}
            retryLabel="다시 불러오기"
          />
        ) : concepts.isPending ? (
          <LoadingRows rows={6} media={false} />
        ) : rows.length === 0 ? (
          <NoResults />
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="m-0 whitespace-nowrap text-md font-semibold">
                {selected ? typeLabel(selected) : '전체'}
              </h2>
              <span className="whitespace-nowrap text-sm text-muted-foreground">
                개념 {origin === 'all' ? total : shown.length}
                {origin === 'all' && rows.length < total
                  ? ` 중 ${rows.length}`
                  : ''}{' '}
                · AI 추출 {pendingTotal}
              </span>
              <div
                role="group"
                aria-label="판단 상태로 거르기"
                className="ml-auto inline-flex rounded-md border p-0.5"
              >
                {(
                  [
                    ['all', '전체'],
                    ['reviewed', '전문가 판단만'],
                    ['machine', 'AI 추출 포함'],
                  ] as const
                ).map(
                  ([value, label]: readonly [
                    'all' | 'reviewed' | 'machine',
                    string,
                  ]): JSX.Element => (
                    <button
                      key={value}
                      type="button"
                      data-slot="map-control"
                      aria-pressed={origin === value}
                      onClick={(): void => setOrigin(value)}
                      className="rounded-sm px-2 py-0.5 text-xs text-muted-foreground aria-pressed:bg-muted aria-pressed:font-medium aria-pressed:text-foreground"
                    >
                      {label}
                    </button>
                  ),
                )}
              </div>
            </div>
            {/* 시안 OE-05: 표는 가로 여백 없이 줄 높이 24px, 머리는 작은 글씨입니다. */}
            <Table className="text-sm [&_td]:px-0 [&_td]:py-0.5 [&_td]:pr-3 [&_th]:h-auto [&_th]:px-0 [&_th]:py-1 [&_th]:pr-3 [&_th]:text-xs">
              <TableHeader>
                <TableRow>
                  <TableHead>개념</TableHead>
                  <TableHead>유형</TableHead>
                  <TableHead>관계</TableHead>
                  <TableHead>AI 추출</TableHead>
                  <TableHead>문서</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {shown.map((row: ConceptRow): JSX.Element => (
                  <TableRow
                    key={rowKey(row)}
                    className={cn(row === current && 'bg-primary-soft/40')}
                  >
                    <TableCell>
                      <button
                        data-slot="map-control"
                        type="button"
                        className={styles.conceptName}
                        aria-pressed={row === current}
                        onClick={(): void => setPicked(rowKey(row))}
                      >
                        {row.concept.name}
                      </button>
                    </TableCell>
                    <TableCell>
                      <span
                        className="inline-flex items-center gap-1 text-xs"
                        style={{ color: typeColor(row.concept.type) }}
                      >
                        {((): JSX.Element => {
                          const RowIcon = typeIcon(row.concept.type);
                          return (
                            <RowIcon aria-hidden="true" className="size-3.5" />
                          );
                        })()}
                        {typeLabel(row.concept.type)}
                      </span>
                    </TableCell>
                    <TableCell className="tabular-nums">
                      {row.relation_count}
                    </TableCell>
                    <TableCell className="tabular-nums">
                      {row.pending_count === undefined ? (
                        <span className="text-muted-foreground">—</span>
                      ) : (row.pending_count ?? 1) > 0 ? (
                        // 원문 근거가 있으면 승인 없이 쓰므로 경고 색을 쓰지 않습니다(D-199).
                        <Badge variant="neutral">
                          {row.pending_count === null
                            ? '많음'
                            : row.pending_count}
                        </Badge>
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </TableCell>
                    <TableCell className="text-muted-foreground">
                      {documentDisplayName(row.concept.document)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            {concepts.hasNextPage && (
              <Button
                variant="outline"
                size="sm"
                className="self-start"
                disabled={concepts.isFetchingNextPage}
                onClick={(): void => {
                  void concepts.fetchNextPage();
                }}
              >
                {concepts.isFetchingNextPage ? '불러오는 중' : '50개 더 보기'}
              </Button>
            )}
          </>
        )}
      </section>
      {/* 시안 OE-05 오른쪽 상세: 유형 · 이름 · 정보 · 관계 미리보기. 정의와 의견에는 원문 구절과 판단 사유를 씁니다(D-186). */}
      <aside
        aria-label="개념 상세"
        className="flex min-h-0 flex-col gap-4 overflow-auto p-4 text-sm"
      >
        {current && (
          <>
            <div className="grid gap-1">
              <span
                className="flex items-center gap-2 text-xs font-medium"
                style={{ color: typeColor(current.concept.type) }}
              >
                {((): JSX.Element => {
                  const Kicker = typeIcon(current.concept.type);
                  return <Kicker aria-hidden="true" className="size-3.5" />;
                })()}
                {typeLabel(current.concept.type)}
              </span>
              <h2 className="m-0 text-lg font-semibold">
                {current.concept.name}
              </h2>
            </div>
            <dl className="m-0 grid grid-cols-[88px_1fr] gap-y-2">
              <dt className="text-muted-foreground">유형</dt>
              <dd className="m-0">{typeLabel(current.concept.type)}</dd>
              <dt className="text-muted-foreground">문서</dt>
              <dd className="m-0 break-words">
                {documentDisplayName(current.concept.document)}
              </dd>
              <dt className="text-muted-foreground">속성</dt>
              <dd className="m-0">{current.concept.attribute_count}</dd>
              {/* 시안 OE-05 ‘정의’: 정의문 대신 개념이 나온 원문 구절을 보입니다(D-186). */}
              {definition && (
                <>
                  <dt className="text-muted-foreground">정의</dt>
                  <dd className="m-0 leading-6" title="개념이 나온 원문 구절">
                    {definition}
                  </dd>
                </>
              )}
            </dl>
            <div className="grid gap-1">
              <span className="text-xs font-medium text-muted-foreground">
                관계 {current.relation_count}
              </span>
              {current.previews.map(
                (preview: OntologyMapPreview, index: number): JSX.Element => {
                  const OriginIcon = originIcons[preview.origin];
                  return (
                    <div
                      key={`${preview.label}:${preview.other_name}:${index}`}
                      className="flex items-center gap-2 rounded-md border px-2 py-0.5"
                    >
                      <span className="truncate">{preview.other_name}</span>
                      <ArrowRight
                        aria-hidden="true"
                        className="size-3.5 shrink-0 text-muted-foreground"
                      />
                      <span className="truncate">
                        {explorationLabel(preview)}
                      </span>
                      <OriginIcon
                        aria-label={originLabels[preview.origin]}
                        className="ml-auto size-3.5 shrink-0 text-muted-foreground"
                      />
                    </div>
                  );
                },
              )}
            </div>
            {notes.data && notes.data.comments.length > 0 && (
              // 시안 OE-05 ‘의견’: 이 개념이 걸린 판단에 사람이 적은 사유입니다(D-186).
              <div className="grid gap-1">
                <span className="text-xs font-medium text-muted-foreground">
                  의견 {notes.data.comments.length}
                </span>
                {notes.data.comments.map(
                  (
                    item: OntologyGlossaryCard['comments'][number],
                    index: number,
                  ): JSX.Element => (
                    <div
                      key={`${item.timestamp ?? ''}-${index}`}
                      className="rounded-md bg-muted p-2 leading-6"
                    >
                      {item.reason}
                      {item.user_id ? (
                        <span className="text-muted-foreground">
                          {' '}
                          —{' '}
                          {scope?.userId === item.user_id
                            ? scope.displayName &&
                              scope.displayName !== scope.userId
                              ? scope.displayName
                              : '나'
                            : '검토자'}
                        </span>
                      ) : null}
                    </div>
                  ),
                )}
              </div>
            )}
            <Button
              variant="outline"
              size="sm"
              className="self-start"
              onClick={(): void => onOpen(current.concept)}
            >
              지도에서 보기
            </Button>
          </>
        )}
      </aside>
    </div>
  );
}

/** 미리보기는 후보 여부를 주지 않으므로 AI 추출과 사람이 정한 관계(전문가 승인)만 나눕니다. */
const originIcons: Record<OntologyMapPreview['origin'], LucideIcon> = {
  machine: Sparkles,
  reviewed: Check,
  policy: Check,
  independent: Check,
};
const originLabels: Record<OntologyMapPreview['origin'], string> = {
  machine: 'AI 추출',
  reviewed: '전문가 승인',
  policy: '전문가 승인',
  independent: '전문가 승인',
};

/** 개체에 붙은 원문 표현을 먼저, 없으면 원문 문단을 정의 자리에 씁니다. */
function conceptDefinition(card: OntologyGlossaryCard | undefined): string {
  if (!card) return '';
  const evidence = card.entity.evidence;
  const quote =
    typeof evidence === 'string'
      ? evidence
      : typeof evidence === 'object' &&
          evidence !== null &&
          !Array.isArray(evidence) &&
          typeof evidence.quote === 'string'
        ? evidence.quote
        : (card.source_passage?.quote ?? '');
  return quote.trim();
}
