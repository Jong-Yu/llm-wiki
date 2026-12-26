import { useLayoutEffect, useRef, useState } from 'react';
import type { JSX } from 'react';
import { Link, useNavigate } from 'react-router';
import {
  FileTextIcon,
  RotateCcwIcon,
  SearchIcon,
  Trash2Icon,
} from 'lucide-react';
import { documentDisplayName } from '@renderer/domains/documents';
import { shortAgo } from '@renderer/shared/lib/shortAgo';
import { formatTimestamp } from '@renderer/shared/lib/formatTimestamp';
import type { RecentDocument } from '@renderer/shared/lib/recentDocuments';
import { Button } from '@renderer/shared/ui/kit';
import { cn } from '@renderer/shared/lib/cn';
import { useWorkspaceActivity } from '@renderer/shared/lib/workspaceActivity';
import {
  documentTitleKey,
  useRouteTitle,
} from '@renderer/shared/lib/routeTitle';
import { startLibrarySearch } from '../model/useDocumentLibrary';
import { useMissingDocument } from '../model/useMissingDocument';
import type { MissingTrashItem } from '../model/useMissingDocument';

type MissingDocumentProps = {
  path: string;
  /** 같은 주소를 복원한 뒤 문서를 다시 읽습니다. */
  onRestored: () => void;
};

function documentHref(path: string): string {
  return `/document?path=${encodeURIComponent(path)}`;
}

/** 파일 이름만 남긴 주소입니다(폴더가 있으면 함께 보여 주지 않습니다). */
function fileName(path: string): string {
  return path.split(/[\\/]/).at(-1) ?? path;
}

/** 시안 F-2: 찾던 것일 만한 문서(비슷한 이름·휴지통)를 먼저, 최근 연 문서를 그 아래에 둡니다. */
export function MissingDocument({
  path,
  onRestored,
}: MissingDocumentProps): JSX.Element {
  const navigate = useNavigate();
  const active = useWorkspaceActivity();
  const activeRef = useRef(active);
  useLayoutEffect((): void => {
    activeRef.current = active;
  }, [active]);
  const model = useMissingDocument(path, onRestored);
  // 시안 NF-01: 머리글은 ‘문서 › 찾을 수 없음’입니다.
  useRouteTitle(documentTitleKey(path), '찾을 수 없음');
  const [restoring, setRestoring] = useState<string | null>(null);
  const [restoreError, setRestoreError] = useState('');
  const stem = documentDisplayName(path);
  const candidates = model.hints?.similar ?? [];
  const searching = model.loading && !model.hints;

  async function restore(item: MissingTrashItem): Promise<void> {
    setRestoring(item.document);
    setRestoreError('');
    const outcome = await model.trash.restoreMany([item]);
    setRestoring(null);
    if (!outcome) return;
    if (outcome.restored === 0) {
      setRestoreError(outcome.message || '복원하지 못했습니다.');
      return;
    }
    // 보관된 화면에서 끝난 복원은 현재 보고 있는 주소를 바꾸지 않습니다.
    if (!item.sameAddress && activeRef.current)
      void navigate(documentHref(item.document));
  }

  function search(): void {
    startLibrarySearch(stem);
    void navigate('/documents');
  }

  return (
    <section
      className="mx-auto grid w-full max-w-form gap-5 pt-6"
      aria-labelledby="missing-document-title"
    >
      <div className="grid gap-1">
        <h1
          id="missing-document-title"
          tabIndex={-1}
          className="m-0 text-xl font-semibold"
        >
          ‘{fileName(path)}’ 문서를 찾을 수 없습니다
        </h1>
        <p className="m-0 text-sm text-muted-foreground">
          이름이 바뀌었거나 휴지통으로 옮겨졌을 수 있습니다.
        </p>
      </div>
      <section className="grid gap-2" aria-labelledby="missing-candidates">
        <h2
          id="missing-candidates"
          className="m-0 text-sm font-medium text-muted-foreground"
        >
          혹시 이 문서인가요?{' '}
          <span className="font-normal">
            · 주소의 파일 이름 ‘{stem}’로 찾음
          </span>
        </h2>
        {searching ? (
          <p className="m-0 text-sm text-muted-foreground" role="status">
            비슷한 문서를 찾고 있습니다…
          </p>
        ) : model.error ? (
          <p className="m-0 text-sm text-destructive" role="alert">
            {model.error}
          </p>
        ) : candidates.length === 0 && model.trashed.length === 0 ? (
          <p className="m-0 text-sm text-muted-foreground">
            {model.hints?.incomplete
              ? '문서 목록 앞쪽 200개에서는 비슷한 이름을 찾지 못했습니다. 문서 찾기로 전체를 찾아보세요.'
              : '이름이 비슷한 문서가 없습니다.'}
          </p>
        ) : null}
        <ul className="m-0 grid list-none gap-2 p-0">
          {candidates.map((candidate: string, index: number): JSX.Element => (
            <li key={candidate}>
              <Link
                to={documentHref(candidate)}
                className={cn(
                  'focus-ring flex items-center gap-3 rounded-lg border border-border p-3 text-left text-foreground no-underline hover:bg-accent',
                  index === 0 &&
                    'border-primary/50 bg-primary-soft/40 hover:bg-primary-soft',
                )}
              >
                <FileTextIcon className="size-5 shrink-0 text-muted-foreground" />
                <span className="grid min-w-0 flex-1">
                  <span className="truncate font-medium">
                    {documentDisplayName(
                      candidate,
                      model.hints?.titles.get(candidate),
                    )}
                  </span>
                  <span className="truncate text-xs text-muted-foreground">
                    이름이 비슷함 · {candidate}
                  </span>
                </span>
                <span
                  className={cn(
                    'rounded-md px-3 py-1 text-sm font-medium',
                    index === 0
                      ? 'bg-primary text-primary-foreground'
                      : 'border border-border',
                  )}
                >
                  열기
                </span>
              </Link>
            </li>
          ))}
          {model.trashed.map((item: MissingTrashItem): JSX.Element => (
            <li
              key={item.document}
              className="flex items-center gap-3 rounded-lg border border-border p-3"
            >
              <Trash2Icon className="size-5 shrink-0 text-muted-foreground" />
              <span className="grid min-w-0 flex-1">
                <span className="truncate font-medium">
                  {documentDisplayName(item.document, item.title)}
                </span>
                <span className="truncate text-xs text-muted-foreground">
                  {item.sameAddress
                    ? '같은 주소가 휴지통에 있음'
                    : `이름이 비슷한 문서가 휴지통에 있음 · ${item.document}`}{' '}
                  · {formatTimestamp(item.deleted_at)} 옮김
                </span>
              </span>
              <Button
                size="sm"
                variant="outline"
                disabled={model.trash.busy}
                onClick={(): void => void restore(item)}
              >
                <RotateCcwIcon />
                {restoring === item.document ? '복원 중…' : '복원'}
              </Button>
            </li>
          ))}
        </ul>
        {restoreError && (
          <p className="m-0 text-sm text-destructive" role="alert">
            {restoreError}
          </p>
        )}
      </section>
      {model.recent.length > 0 && (
        <section className="grid gap-1" aria-labelledby="missing-recent">
          <h2
            id="missing-recent"
            className="m-0 text-sm font-medium text-muted-foreground"
          >
            최근 연 문서
          </h2>
          <ul className="m-0 grid list-none gap-1 p-0">
            {model.recent
              .slice(0, 5)
              .map((entry: RecentDocument): JSX.Element => (
                <li key={entry.document}>
                  <Link
                    to={documentHref(entry.document)}
                    className="focus-ring flex items-center gap-3 rounded-md px-3 py-2 text-left text-sm text-foreground no-underline hover:bg-accent"
                  >
                    <FileTextIcon className="size-4 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1 truncate">
                      {documentDisplayName(
                        entry.document,
                        model.hints?.titles.get(entry.document),
                      )}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      <time
                        dateTime={entry.openedAt}
                        title={formatTimestamp(entry.openedAt)}
                      >
                        {shortAgo(entry.openedAt)}
                      </time>
                    </span>
                  </Link>
                </li>
              ))}
          </ul>
        </section>
      )}
      <div className="flex gap-2 border-0 border-t border-solid border-border pt-4">
        <Button variant="outline" onClick={search}>
          <SearchIcon />
          문서 찾기
        </Button>
        <Button variant="ghost" asChild>
          <Link to="/documents" className="text-foreground no-underline">
            문서 목록
          </Link>
        </Button>
      </div>
    </section>
  );
}
