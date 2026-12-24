import type { JSX } from 'react';
import { Link } from 'react-router';
import { ArrowRightIcon, CheckIcon, MapIcon } from 'lucide-react';
import { Button, buttonVariants } from '@renderer/shared/ui/kit';
import { cn } from '@renderer/shared/lib/cn';
import { documentDisplayName } from '@renderer/domains/documents';
import { awaitsJudgment } from '@renderer/domains/ontology';
import type {
  OntologyReviewDocument,
  OntologyReviewRow,
} from '../model/ontologyWorkspace';

/** 사람의 판단을 기다리는 현재 관계 수입니다(원문 근거가 있는 관계는 제외). */
export function pendingCount(item: OntologyReviewDocument): number {
  return item.current.filter((row: OntologyReviewRow): boolean =>
    awaitsJudgment(row.claim),
  ).length;
}

/** 할 일 목록의 관계 판단 수(페이지가 넘겨 줍니다 — 기능끼리 서로 가져오지 않음). */
export type RelationTodoCounts = {
  total: number;
  documents: { path: string; count: number }[];
};
export type UseRelationTodo = (active: boolean) => RelationTodoCounts | null;

/** 다음으로 판단할 문서입니다. */
export type ReviewNextDocument = {
  document: string;
  pending: number;
  /** 두 문서에 함께 나오는 개념(다음 문서를 읽었을 때만). */
  shared: string | null;
};

type OntologyReviewDoneProps = {
  document: string;
  rows: OntologyReviewRow[];
  next: ReviewNextDocument | null;
  /** 아직 판단하지 않은 관계 전체 수(시안 ‘할 일 전체 (9)’). 모르면 null. */
  totalPending: number | null;
  onNext: (document: string) => void;
  onMap: () => void;
};

/** 두 문서에 함께 나오는 개념 이름 중 첫째입니다(시안 ‘같은 개념 ‘경고 관리자’가 나옵니다’). */
export function sharedConcept(
  done: OntologyReviewRow[],
  next: OntologyReviewRow[],
): string | null {
  const mine = conceptLabels(done);
  for (const label of conceptLabels(next)) if (mine.has(label)) return label;
  return null;
}

/** 관계 이름표 ‘주체 → 관계 → 대상’에서 주체와 대상을 모읍니다. */
function conceptLabels(rows: OntologyReviewRow[]): Set<string> {
  const names = new Set<string>();
  for (const row of rows) {
    const parts = row.label.split(' → ');
    if (parts.length < 3) continue;
    names.add(parts[0]);
    // 속성은 대상 자리가 값이라 개념이 아닙니다.
    if (row.claim.value.object !== undefined)
      names.add(parts[parts.length - 1]);
  }
  return names;
}

/** 시안 OD-07: 한 문서의 관계를 모두 판단한 뒤 결과 수와 다음 문서를 보입니다. */
export function OntologyReviewDone({
  document,
  rows,
  next,
  totalPending,
  onNext,
  onMap,
}: OntologyReviewDoneProps): JSX.Element {
  const count = (decisions: string[]): number =>
    rows.filter((row: OntologyReviewRow): boolean =>
      decisions.includes(row.claim.decision),
    ).length;
  const summary = [
    ['승인', count(['accept', 'edit'])],
    ['보류', count(['defer'])],
    ['반려', count(['reject'])],
  ]
    .filter(([, value]: (string | number)[]): boolean => value !== 0)
    .map(([label, value]: (string | number)[]): string => `${label} ${value}`);
  return (
    <div className="mx-auto grid w-full max-w-form gap-5 pt-6">
      <div className="flex items-center gap-3">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-success-soft">
          <CheckIcon className="size-5 text-success" />
        </span>
        <div className="grid">
          <h3 className="m-0 text-xl font-semibold">
            이 문서의 관계를 모두 판단했습니다
          </h3>
          <p className="m-0 text-sm text-muted-foreground">
            {[documentDisplayName(document), ...summary].join(' · ')}
          </p>
        </div>
      </div>
      {next && (
        <button
          type="button"
          data-slot="review-next"
          className="flex items-center gap-4 rounded-xl border border-primary/40 bg-primary-soft/30 p-4 text-left hover:bg-primary-soft/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          onClick={(): void => onNext(next.document)}
        >
          <span className="grid flex-1 gap-1">
            <span className="text-xs text-muted-foreground">
              다음으로 판단할 문서
            </span>
            <span className="font-medium">
              {documentDisplayName(next.document)}
            </span>
            <span className="text-sm text-muted-foreground">
              {[
                `판단 대기 ${next.pending}`,
                ...(next.shared
                  ? [`같은 개념 ‘${next.shared}’가 나옵니다`]
                  : []),
              ].join(' · ')}
            </span>
          </span>
          <span className={cn(buttonVariants(), 'pointer-events-none')}>
            이어서 판단
            <ArrowRightIcon />
          </span>
        </button>
      )}
      <div className="flex gap-2">
        <Button variant="outline" type="button" onClick={onMap}>
          <MapIcon />
          판단 결과를 지도에서 보기
        </Button>
        <Button variant="ghost" asChild>
          <Link to="/review">
            할 일 전체{totalPending ? ` (${totalPending})` : ''}
          </Link>
        </Button>
      </div>
    </div>
  );
}
