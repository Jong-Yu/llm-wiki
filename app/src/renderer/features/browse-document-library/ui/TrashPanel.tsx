import { useState } from 'react';
import type { JSX } from 'react';
import {
  ClockIcon,
  FileTextIcon,
  FileType2Icon,
  RotateCcwIcon,
} from 'lucide-react';
import { cn } from '@renderer/shared/lib/cn';
import {
  Button,
  Checkbox,
  ErrorState,
  LoadingRows,
  NoResults,
  toast,
} from '@renderer/shared/ui/kit';
import { trashTarget } from '../api/documentTrash.api';
import type { TrashItem } from '../api/documentTrash.api';
import type { DocumentTrashModel } from '../model/useDocumentTrash';
import { trashTitle } from './DocumentTrash';

type KindFilter = 'all' | 'wiki' | 'source';
type TrashPanelProps = {
  model: DocumentTrashModel;
  /** 도구줄의 ‘지운 항목 찾기’ 낱말입니다. 이름에 들어 있는 항목만 보입니다. */
  search: string;
  onClearSearch: () => void;
};

const DAY = 24 * 60 * 60 * 1000;

/** 영구 삭제까지 남은 날입니다. 옛 서버가 예정 시각을 주지 않으면 지운 시각에 30일을 더합니다. */
export function daysLeft(item: TrashItem, now: number): number {
  const purge = item.purge_at
    ? Date.parse(item.purge_at)
    : Date.parse(item.deleted_at) + 30 * DAY;
  if (Number.isNaN(purge)) return 30;
  return Math.max(0, Math.ceil((purge - now) / DAY));
}

/** ‘12월 4일’처럼 지운 날짜만 짧게 씁니다. */
function deletedDay(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? '날짜 확인 불가'
    : `${date.getMonth() + 1}월 ${date.getDate()}일`;
}

function itemKey(item: TrashItem): string {
  return `${item.kind}:${trashTarget(item).id}`;
}

/** 문서 목록의 ‘휴지통’ 탭 — 남은 날, 종류 거르기, 골라서 한 번에 복원(시안 DL-10·11). */
export function TrashPanel({
  model,
  search,
  onClearSearch,
}: TrashPanelProps): JSX.Element {
  const [kind, setKind] = useState<KindFilter>('all');
  const [selected, setSelected] = useState<ReadonlySet<string>>(
    (): ReadonlySet<string> => new Set(),
  );
  const [now] = useState((): number => Date.now());
  const items = model.page?.items ?? [];
  const needle = search.trim().toLocaleLowerCase();
  const matching = items.filter(
    (item: TrashItem): boolean =>
      !needle || trashTitle(item).toLocaleLowerCase().includes(needle),
  );
  const counts = {
    all: matching.length,
    wiki: matching.filter((item: TrashItem): boolean => item.kind === 'wiki')
      .length,
    source: matching.filter(
      (item: TrashItem): boolean => item.kind === 'source',
    ).length,
  };
  const visible = matching.filter(
    (item: TrashItem): boolean => kind === 'all' || item.kind === kind,
  );
  const chosen = visible.filter((item: TrashItem): boolean =>
    selected.has(itemKey(item)),
  );

  /** 선택한 복원 결과를 알리고, 다음 작업은 최신 목록에서 다시 고릅니다. */
  async function restore(targets: readonly TrashItem[]): Promise<void> {
    const outcome = await model.restoreMany(targets);
    if (!outcome) return;
    setSelected(new Set());
    const detail = [
      outcome.message,
      outcome.warnings ? '임시 파일 정리 문제가 있었습니다.' : '',
    ]
      .filter(Boolean)
      .join(' ');
    if (outcome.failed || outcome.unknown || outcome.notAttempted) {
      const counts = [
        outcome.restored && `복원 ${outcome.restored}개`,
        outcome.failed && `실패 ${outcome.failed}개`,
        outcome.unknown && `결과 미확인 ${outcome.unknown}개`,
        outcome.notAttempted && `미시도 ${outcome.notAttempted}개`,
      ].filter(Boolean);
      toast.error(counts.join(' · '), { description: detail });
    } else {
      toast.success(
        targets.length === 1
          ? `‘${trashTitle(targets[0])}’을 복원했습니다`
          : `${outcome.restored}개를 복원했습니다`,
        detail ? { description: detail } : undefined,
      );
    }
  }

  if (model.error && !model.page)
    return (
      <ErrorState
        title="휴지통을 불러오지 못했습니다"
        description={model.error}
        onRetry={model.refresh}
      />
    );
  if (!model.page) return <LoadingRows rows={4} />;
  if (items.length === 0 && model.page.incomplete)
    return (
      <ErrorState
        title="휴지통 항목을 모두 확인하지 못했습니다"
        description="보이지 않는 항목이 있을 수 있습니다. 다시 불러와 주세요."
        onRetry={model.refresh}
      />
    );
  if (items.length === 0)
    return (
      <div className="mt-3.5 grid place-items-center gap-2 rounded-lg border border-dashed py-16 text-center">
        <ClockIcon className="size-6 text-muted-foreground" />
        <p className="font-medium">휴지통이 비어 있습니다</p>
        <p className="text-sm text-muted-foreground">
          지운 문서와 원본은 30일 동안 여기에 남습니다.
        </p>
      </div>
    );
  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <div role="group" aria-label="종류로 거르기" className="flex gap-2">
          {(
            [
              ['all', '전체'],
              ['wiki', 'Wiki 문서'],
              ['source', '원본'],
            ] as const
          ).map(
            ([value, label]: readonly [KindFilter, string]): JSX.Element => (
              <button
                key={value}
                type="button"
                data-slot="filter-chip"
                aria-pressed={kind === value}
                onClick={(): void => setKind(value)}
                className={cn(
                  'focus-ring rounded-full border px-3 py-1 text-sm hover:bg-muted/60',
                  kind === value &&
                    'border-primary bg-primary-soft text-primary hover:bg-primary-soft',
                )}
              >
                {label} {counts[value]}
              </button>
            ),
          )}
        </div>
        <span className="ml-2 flex items-center gap-1 text-sm text-muted-foreground">
          <ClockIcon className="size-4" />
          지운 뒤 30일이 지나면 영구 삭제됩니다
        </span>
        <span className="ml-auto flex items-center gap-2 text-sm">
          {chosen.length > 0 ? (
            <span className="text-muted-foreground">
              {chosen.length}개 고름
            </span>
          ) : null}
          <Button
            size="sm"
            variant="outline"
            disabled={chosen.length === 0 || model.busy}
            aria-label="고른 항목 복원"
            onClick={(): void => {
              void restore(chosen);
            }}
          >
            <RotateCcwIcon />
            복원
          </Button>
        </span>
      </div>
      {model.page.incomplete ? (
        <p role="status" className="text-sm text-warning">
          일부 항목만 확인했습니다. 보이지 않는 항목이 있을 수 있습니다.
        </p>
      ) : null}
      {visible.length === 0 ? (
        <NoResults
          query={search.trim() || undefined}
          onClear={
            search.trim()
              ? onClearSearch
              : (): void => {
                  setKind('all');
                }
          }
          clearLabel={search.trim() ? '검색어 지우기' : '전체 보기'}
        />
      ) : (
        <ul
          aria-label="휴지통 항목"
          className={cn(
            'm-0 list-none overflow-hidden rounded-lg border p-0',
            model.loading && 'opacity-60',
          )}
        >
          {visible.map((item: TrashItem, index: number): JSX.Element => {
            const key = itemKey(item);
            const title = trashTitle(item);
            const left = daysLeft(item, now);
            const on = selected.has(key);
            return (
              <li
                key={key}
                className={cn(
                  'flex items-center gap-3 px-4 py-3',
                  index > 0 && 'border-t',
                  on && 'bg-primary-soft/20',
                )}
              >
                <Checkbox
                  checked={on}
                  aria-label={`${title} 고르기`}
                  onCheckedChange={(checked: boolean | 'indeterminate'): void =>
                    setSelected(
                      (previous: ReadonlySet<string>): Set<string> => {
                        const next = new Set(previous);
                        if (checked === true) next.add(key);
                        else next.delete(key);
                        return next;
                      },
                    )
                  }
                />
                {item.kind === 'wiki' ? (
                  <FileTextIcon className="size-4 text-muted-foreground" />
                ) : (
                  <FileType2Icon className="size-4 text-muted-foreground" />
                )}
                <span className="grid min-w-0 flex-1">
                  <span className="truncate font-medium">{title}</span>
                  <span className="text-xs text-muted-foreground">
                    {item.kind === 'wiki' ? 'Wiki 문서' : '원본'} ·{' '}
                    {deletedDay(item.deleted_at)} 지움
                  </span>
                </span>
                <span
                  className={cn(
                    'text-sm tabular-nums',
                    left <= 3
                      ? 'font-medium text-destructive'
                      : 'text-muted-foreground',
                  )}
                >
                  {left}일 남음
                </span>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={model.busy}
                  aria-label={`${title} 복원`}
                  onClick={(): void => {
                    void restore([item]);
                  }}
                >
                  <RotateCcwIcon />
                  복원
                </Button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
