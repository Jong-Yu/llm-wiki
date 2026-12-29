import {
  EllipsisIcon,
  FileTextIcon,
  FileType2Icon,
  Link2Icon,
  LoaderCircleIcon,
  Trash2Icon,
} from 'lucide-react';
import type { JSX, MouseEvent } from 'react';
import { Link } from 'react-router';
import type { DocumentListItem } from '@contracts/documents.contract';
import { documentDisplayName } from '@renderer/domains/documents';
import {
  Badge,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  TableCell,
  TableRow,
} from '@renderer/shared/ui/kit';
import { libraryBadge } from '../model/libraryStatus';
import type { LibraryEntry } from '../model/libraryStatus';
import styles from './DocumentLibrary.module.scss';

type DocumentLibraryRowProps = {
  entry: LibraryEntry;
  selected: boolean;
  aiRequired: boolean;
  trashBusy: boolean;
  onOpenDocument: (document: string) => void;
  onOpenSource: (
    sourceId: string,
    sourceVersion: string,
    document?: string,
  ) => void;
  /** 다른 화면에서 돌아올 때 초점을 되돌릴 제어를 기억합니다. */
  onRemember: (event: MouseEvent<HTMLElement>) => void;
  onTrash: (item: DocumentListItem) => void;
};

/** 문서 한 줄의 이름·상태·행동입니다. 원본은 연결된 Wiki가 하나일 때 그 문서를 바로 엽니다. */
export function DocumentLibraryRow({
  entry,
  selected,
  aiRequired,
  trashBusy,
  onOpenDocument,
  onOpenSource,
  onRemember,
  onTrash,
}: DocumentLibraryRowProps): JSX.Element {
  const { view } = entry;
  const { item } = entry.row;
  const title =
    item.kind === 'wiki'
      ? documentDisplayName(
          item.document,
          typeof item.metadata?.title === 'string'
            ? item.metadata.title
            : undefined,
        )
      : documentDisplayName(item.title);
  const badge = libraryBadge(entry, aiRequired);
  const linked = item.kind === 'source' ? (item.linkedDocuments ?? []) : [];
  const showProgress = !!view?.progressPath && view.kind !== 'complete';
  const open = (): void => {
    if (item.kind === 'wiki') onOpenDocument(item.document);
    else if (linked.length === 1) onOpenDocument(linked[0].document);
    else onOpenSource(item.sourceId, item.sourceVersion);
  };
  const openLabel =
    item.kind === 'wiki' || linked.length === 1
      ? '열기'
      : linked.length > 1
        ? '문서 보기'
        : '원본 보기';
  return (
    <TableRow data-state={selected ? 'selected' : undefined}>
      <TableCell>
        <div className="flex items-center gap-3">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
            {item.kind === 'source' ? (
              <FileType2Icon className="size-4" />
            ) : (
              <FileTextIcon className="size-4" />
            )}
          </span>
          <div className="grid min-w-0">
            <button
              type="button"
              data-slot="row-title"
              className="focus-ring truncate rounded-sm text-left font-medium hover:underline"
              onClick={(event: MouseEvent<HTMLButtonElement>): void => {
                onRemember(event);
                open();
              }}
            >
              {title}
            </button>
            <span className="truncate text-sm text-muted-foreground">
              {item.kind === 'source'
                ? `${item.format.toUpperCase()} 원본${view?.pageCount ? ` · ${view.pageCount}쪽` : ''}`
                : // 시안 DL-01: ‘Wiki 문서 · 버전 N’. 버전을 셀 수 없으면 파일 이름을 보입니다.
                  item.versionCount
                  ? `Wiki 문서 · 버전 ${item.versionCount}`
                  : `Wiki 문서 · ${item.document.split('/').at(-1) ?? ''}`}
              {linked.length > 1 ? ` · Wiki ${linked.length}개` : ''}
            </span>
          </div>
        </div>
      </TableCell>
      <TableCell data-label="상태">
        <Link
          className="focus-ring inline-flex rounded-full"
          to={entry.status.path}
          state={{ workflowReturnTo: '/documents' }}
          aria-label={`${title} · ${badge.label} · 진행 상세`}
          onClick={(event: MouseEvent<HTMLAnchorElement>): void =>
            onRemember(event)
          }
        >
          <Badge variant={badge.variant}>
            {badge.spin && <LoaderCircleIcon className="animate-spin" />}
            {badge.label}
          </Badge>
        </Link>
      </TableCell>
      <TableCell data-label="행동">
        <div className={`flex justify-end gap-1 ${styles.rowActions}`}>
          {badge.needsAi ? (
            <Button size="sm" variant="outline" asChild>
              <Link to="/settings?section=ai">
                <Link2Icon />
                AI 연결
              </Link>
            </Button>
          ) : showProgress ? (
            <Button size="sm" variant="ghost" asChild>
              <Link
                to={entry.status.path}
                state={{ workflowReturnTo: '/documents' }}
                onClick={(event: MouseEvent<HTMLAnchorElement>): void =>
                  onRemember(event)
                }
                aria-label={`${title} 진행 보기`}
              >
                진행 보기
              </Link>
            </Button>
          ) : (
            <Button
              size="sm"
              variant="ghost"
              aria-label={`${title} ${openLabel}`}
              onClick={(event: MouseEvent<HTMLButtonElement>): void => {
                onRemember(event);
                open();
              }}
            >
              {openLabel}
            </Button>
          )}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={`${title} 더보기`}
              >
                <EllipsisIcon />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {item.kind === 'source' && (
                <DropdownMenuItem
                  onSelect={(): void =>
                    onOpenSource(
                      item.sourceId,
                      item.sourceVersion,
                      linked.length === 1 ? linked[0].document : undefined,
                    )
                  }
                >
                  <FileType2Icon />
                  원본 보기
                </DropdownMenuItem>
              )}
              <DropdownMenuItem
                disabled={trashBusy}
                onSelect={(): void => onTrash(item)}
              >
                <Trash2Icon />
                휴지통으로 이동
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </TableCell>
    </TableRow>
  );
}
