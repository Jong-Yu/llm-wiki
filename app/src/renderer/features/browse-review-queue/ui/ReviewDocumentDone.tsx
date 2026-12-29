import type { JSX } from 'react';
import { Link } from 'react-router';
import { ArrowRightIcon, CheckIcon } from 'lucide-react';
import { documentDisplayName } from '@renderer/domains/documents';
import { Button } from '@renderer/shared/ui/kit';
import type { RelationTodo } from '../model/useRelationTodo';

type ReviewDocumentDoneProps = {
  document: string;
  todo: RelationTodo;
  /** 다음 문서의 판단을 이어서 엽니다. */
  onContinue: (document: string) => void;
  onShowAll: () => void;
};

/** 문서의 관계를 모두 판단했을 때 다음 문서와 결과 보기를 안내합니다. */
export function ReviewDocumentDone({
  document,
  todo,
  onContinue,
  onShowAll,
}: ReviewDocumentDoneProps): JSX.Element {
  const next = todo.documents[0];
  return (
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
            {documentDisplayName(document)}
          </p>
        </div>
      </div>
      {next ? (
        <button
          type="button"
          data-slot="list-row"
          className="focus-ring flex items-center gap-3 rounded-lg border p-3 text-left hover:bg-accent"
          onClick={(): void => onContinue(next.path)}
        >
          <span className="grid min-w-0 flex-1 gap-0.5">
            <span className="text-xs text-muted-foreground">
              다음으로 판단할 문서
            </span>
            <span className="truncate font-medium">
              {documentDisplayName(next.path)}
            </span>
            <span className="text-xs text-muted-foreground">
              판단 대기 {next.count}
            </span>
          </span>
          <span className="flex shrink-0 items-center gap-1 text-sm font-medium text-primary">
            이어서 판단
            <ArrowRightIcon className="size-4" aria-hidden="true" />
          </span>
        </button>
      ) : todo.total === 0 ? (
        <p className="text-sm text-muted-foreground">
          판단할 관계가 남은 다른 문서가 없습니다.
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" size="sm" asChild>
          <Link
            to={`/ontology?path=${encodeURIComponent(document)}&document=${encodeURIComponent(document)}`}
          >
            판단 결과를 지도에서 보기
          </Link>
        </Button>
        <Button variant="ghost" size="sm" onClick={onShowAll}>
          할 일 전체 ({todo.total})
        </Button>
      </div>
    </div>
  );
}
