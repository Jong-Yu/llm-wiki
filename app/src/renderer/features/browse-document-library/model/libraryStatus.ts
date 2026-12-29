import type { GraphStatus } from '@contracts/documents.contract';
import type { LibraryRow } from './documentLibrary.types';
import type { SourceAnalysisView } from './useSourceAnalysis';

type StateFilter = GraphStatus | 'all' | 'running' | 'attention';
type LibraryState = GraphStatus | SourceAnalysisView['kind'];
type BadgeVariant = 'success' | 'warning' | 'info' | 'destructive' | 'neutral';
type LibraryStatus = { label: string; state: LibraryState; path: string };
/** 목록 한 줄의 필터·배지·버튼이 함께 읽는 값입니다. Wiki 문서만 있는 줄에는 view가 없습니다. */
export type LibraryEntry = {
  row: LibraryRow;
  view: SourceAnalysisView | null;
  status: LibraryStatus;
};
type LibraryBadge = {
  label: string;
  variant: BadgeVariant;
  spin: boolean;
  needsAi: boolean;
};

const statusLabels: Record<GraphStatus, string> = {
  ready: '등록 완료',
  stale: '관계 다시 추출 필요',
  missing: '관계 추출 필요',
  unknown: '확인 불가',
};
const sourceAnalysisLabels: Record<SourceAnalysisView['kind'], string> = {
  none: '등록 대기',
  unknown: '상태 확인 중',
  pending: 'Wiki 생성 대기',
  running: '분석 중',
  complete: '등록 완료',
  attention: '실패 확인 필요',
};
const statusVariants: Record<LibraryState, BadgeVariant> = {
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
export const libraryFilters: { value: StateFilter; label: string }[] = [
  { value: 'all', label: '전체 상태' },
  { value: 'running', label: '진행 중' },
  { value: 'attention', label: '확인 필요' },
  { value: 'ready', label: '등록 완료' },
  { value: 'stale', label: '관계 다시 추출 필요' },
  { value: 'missing', label: '관계 추출 필요' },
];

/** 원본 처리와 현재 Wiki의 상태를 하나로 보여 주되 다른 PC의 미조회 상태는 단정하지 않습니다. */
export function libraryStatus(
  { item, extraction }: LibraryRow,
  view: SourceAnalysisView | null,
): LibraryStatus {
  const saved = { label: statusLabels[extraction], state: extraction };
  if (item.kind === 'wiki')
    return {
      ...saved,
      path: `/ontology?${new URLSearchParams({ path: item.document })}`,
    };
  const path =
    view?.progressPath ??
    `/source?${new URLSearchParams({ sourceId: item.sourceId, version: item.sourceVersion })}`;
  const linked = (item.linkedDocuments?.length ?? 0) > 0;
  if (!view || (linked && (view.kind === 'none' || view.kind === 'complete')))
    return { ...saved, path };
  return {
    label: view.label ?? sourceAnalysisLabels[view.kind],
    state: view.kind,
    path,
  };
}

/** 고른 상태 필터에 맞는 줄인지 판단합니다. AI 연결 여부는 필터에 쓰지 않습니다. */
export function matchesFilter(filter: string, state: LibraryState): boolean {
  if (filter === 'all') return true;
  if (filter === 'running') return state === 'running' || state === 'pending';
  if (filter === 'attention')
    return ['attention', 'unknown', 'stale', 'missing'].includes(state);
  if (filter === 'ready') return state === 'ready' || state === 'complete';
  return state === filter;
}

/** 행 상태 칩입니다. AI 연결이 없으면 원본 행은 진행 대신 연결 필요를 보입니다(시안 DL-06). */
export function libraryBadge(
  { row, status }: LibraryEntry,
  aiRequired: boolean,
): LibraryBadge {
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
  };
}
