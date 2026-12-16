import type { JSX } from 'react';
import { Link } from 'react-router';
import { ArrowRightIcon, CheckIcon, MapIcon } from 'lucide-react';
import { Button } from '@renderer/shared/ui/kit';
import { documentDisplayName } from '@renderer/domains/documents';
import type {
  OntologyReviewDocument,
  OntologyReviewRow,
} from '../model/ontologyWorkspace';

/** 아직 판단하지 않은 현재 관계 수입니다. */
export function pendingCount(item: OntologyReviewDocument): number {
  return item.current.filter(
    (row: OntologyReviewRow): boolean => row.claim.decision === 'unreviewed',
  ).length;
}

type OntologyReviewDoneProps = {
  document: string;
  rows: OntologyReviewRow[];
  next: string | null;
  nextPending: number;
  onNext: (document: string) => void;
  onMap: () => void;
};

/** 시안 OD-07: 한 문서의 관계를 모두 판단한 뒤 결과 수와 다음 문서를 보입니다. */
export function OntologyReviewDone({
  document,
  rows,
  next,
  nextPending,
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
          <p className="m-0 text-xl font-semibold">
            이 문서의 관계를 모두 판단했습니다
          </p>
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
          onClick={(): void => onNext(next)}
        >
          <span className="grid flex-1 gap-1">
            <span className="text-xs text-muted-foreground">
              다음으로 판단할 문서
            </span>
            <span className="font-medium">{documentDisplayName(next)}</span>
            <span className="text-sm text-muted-foreground">
              판단 대기 {nextPending}
            </span>
          </span>
          <span className="inline-flex h-9 items-center gap-2 rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground">
            이어서 판단
            <ArrowRightIcon className="size-4" />
          </span>
        </button>
      )}
      <div className="flex gap-2">
        <Button variant="outline" type="button" onClick={onMap}>
          <MapIcon />
          판단 결과를 지도에서 보기
        </Button>
        <Button variant="ghost" asChild>
          <Link to="/review">할 일 전체</Link>
        </Button>
      </div>
    </div>
  );
}
