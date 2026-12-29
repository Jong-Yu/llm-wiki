import type { JSX, ReactNode, RefObject } from 'react';
import { Link } from 'react-router';
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  FileTextIcon,
  RefreshCwIcon,
} from 'lucide-react';
import { documentDisplayName } from '@renderer/domains/documents';
import { shortAgo } from '@renderer/shared/lib/shortAgo';
import { Badge, Button } from '@renderer/shared/ui/kit';
import {
  reviewQueueKindLabel,
  todoKind,
} from '../model/reviewQueuePresentation';
import type { ReviewQueueItem } from '../model/reviewQueue.types';
import { ReviewState } from './ReviewState';
import { todoKindLooks } from './todoKindLooks';

type ReviewQueueDetailProps = {
  item: ReviewQueueItem;
  narrow: boolean;
  notices?: ReactNode;
  preview?: ReactNode;
  headingRef: RefObject<HTMLHeadingElement | null>;
  onClose: () => void;
};

/** 판단 칸이 없는 항목(내용 확인 · 추출 상태 등)의 오른쪽 칸입니다. */
export function ReviewQueueDetail({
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
        <Badge variant={todoKindLooks[kind].badge}>
          {reviewQueueKindLabel(item.kind)}
        </Badge>
        <ReviewState item={item} />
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
      {item.href && item.actionLabel && (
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
