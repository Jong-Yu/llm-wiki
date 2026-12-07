import { useState } from 'react';
import type { JSX } from 'react';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { conceptTypeSchema } from '@contracts/ontologyExploration.contract';
import type {
  ConceptType,
  OntologyMapConcept,
  OntologySearchItem,
  OntologySearchPage,
  OntologyTypesPage,
} from '@contracts/ontologyExploration.contract';
import { documentDisplayName } from '@renderer/domains/documents';
import { cn } from '@renderer/shared/lib/cn';
import {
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
  ontologyTypesOptions,
} from '../api/ontologyExploration.queries';
import { ontologyTypes } from '../model/ontologyLabels';
import type { OntologyScope } from '../model/ontologyMap.types';
import { OntologyCoverageNotice } from './OntologyCoverageNotice';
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

/** ‘구조’ 보기: 왼쪽 유형 트리(유형별 개념 수)와 오른쪽 개념 표(관계 수·판단 대기). */
export function OntologyStructure({
  scope,
  onOpen,
}: OntologyStructureProps): JSX.Element {
  const [selected, setSelected] = useState<ConceptType | null>(null);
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
  const coverage = types.data?.coverage;
  return (
    <div className="grid min-h-0 flex-1 grid-cols-[220px_minmax(0,1fr)] gap-4 overflow-hidden rounded-lg border bg-card p-4">
      <nav aria-label="개념 유형" className="flex min-h-0 flex-col gap-1">
        <p className="mb-1 text-sm text-muted-foreground">
          {types.data
            ? `문서 ${types.data.documents}개 · 개념 ${types.data.total}개`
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
        ].map(
          (item: {
            value: ConceptType | null;
            label: string;
            count: number;
          }): JSX.Element => (
            <button
              key={item.value ?? 'all'}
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
                {item.value !== null && (
                  <span
                    aria-hidden="true"
                    className="size-2.5 rounded-full"
                    style={{
                      background: ontologyTypes.find(
                        (type: (typeof ontologyTypes)[number]): boolean =>
                          type.value === item.value,
                      )?.color,
                    }}
                  />
                )}
                {item.label}
              </span>
              <span className="tabular-nums text-muted-foreground">
                {item.count}
              </span>
            </button>
          ),
        )}
        {types.data && types.data.other > 0 && (
          <p className="mt-1 text-sm text-muted-foreground">
            그 밖의 유형 {types.data.other}개
          </p>
        )}
      </nav>
      <section
        aria-label="개념 표"
        className="flex min-h-0 flex-col gap-2 overflow-auto"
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
            <p className="text-sm text-muted-foreground">
              {selected ? typeLabel(selected) : '전체'} {total}개 중{' '}
              {rows.length}개 · 같은 이름이라도 문서마다 따로 셉니다
            </p>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>개념</TableHead>
                  <TableHead>유형</TableHead>
                  <TableHead>문서</TableHead>
                  <TableHead className="text-right">관계</TableHead>
                  <TableHead className="text-right">판단 대기</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((row: ConceptRow): JSX.Element => (
                  <TableRow
                    key={`${row.concept.document}:${row.concept.entity_id}`}
                  >
                    <TableCell>
                      <button
                        type="button"
                        className={styles.conceptName}
                        onClick={(): void => onOpen(row.concept)}
                      >
                        {row.concept.name}
                      </button>
                    </TableCell>
                    <TableCell>{typeLabel(row.concept.type)}</TableCell>
                    <TableCell className="text-muted-foreground">
                      {documentDisplayName(row.concept.document)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {row.relation_count}
                    </TableCell>
                    <TableCell
                      className={cn(
                        'text-right tabular-nums',
                        (row.pending_count ?? 0) > 0 && 'text-warning',
                      )}
                    >
                      {row.pending_count === undefined
                        ? '—'
                        : row.pending_count === null
                          ? '많음'
                          : row.pending_count}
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
    </div>
  );
}
