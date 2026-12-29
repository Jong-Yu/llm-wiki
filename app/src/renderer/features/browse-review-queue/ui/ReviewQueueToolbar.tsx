import type { SetStateAction } from 'react';
import type {
  TodoKind,
  ReviewQueuePage as ReviewQueueResult,
} from '../model/reviewQueue.types';
import { XIcon, SearchIcon, RefreshCwIcon } from 'lucide-react';
import type { TodoFilter } from '../model/reviewQueuePresentation';
import type { JSX, ChangeEvent } from 'react';
import { TodoTabs } from './TodoTabs';
import {
  ToggleGroup,
  ToggleGroupItem,
  Badge,
  InputGroup,
  Button,
} from '@renderer/shared/ui/kit';
import { todoKindLooks } from './todoKindLooks';
import { documentDisplayName } from '@renderer/domains/documents';
import { cn } from '@renderer/shared/lib/cn';

import type { Dispatch } from 'react';
import type { ReviewQueueModel } from '../model/useReviewQueue';

const todoKinds: readonly (TodoKind | 'all')[] = [
  'all',
  ...(Object.keys(todoKindLooks) as TodoKind[]),
];

type ReviewQueueToolbarProps = {
  unreadNews: boolean | undefined;
  page: ReviewQueueResult | null;
  kindCounts: Record<TodoKind | 'all', number>;
  todo: TodoFilter;
  setTodo: Dispatch<SetStateAction<TodoFilter>>;
  /** 주소로 고른 문서 경로입니다. */
  document: string | null;
  clearDocument: () => void;
  tooLong: boolean;
  searchErrorId: string;
  reload: () => void;
  model: ReviewQueueModel;
};

/** 할 일의 종류와 문서로 목록을 좁힙니다. */
export function ReviewQueueToolbar({
  unreadNews,
  page,
  kindCounts,
  todo,
  setTodo,
  document,
  clearDocument,
  tooLong,
  searchErrorId,
  reload,
  model,
}: ReviewQueueToolbarProps): JSX.Element {
  return (
    <>
      <TodoTabs
        tab="todo"
        unread={unreadNews}
        count={page ? kindCounts.all : null}
      />
      <div className="flex flex-wrap items-center gap-2">
        <ToggleGroup
          type="single"
          variant="outline"
          size="sm"
          aria-label="종류로 거르기"
          value={todo.kind}
          onValueChange={(value: string): void => {
            if (value) setTodo({ ...todo, kind: value as TodoKind | 'all' });
          }}
        >
          {todoKinds.map((kind: TodoKind | 'all'): JSX.Element => {
            const look = kind === 'all' ? null : todoKindLooks[kind];
            const KindIcon = look?.icon;
            return (
              <ToggleGroupItem key={kind} value={kind} data-todo-kind={kind}>
                {KindIcon && <KindIcon className={look.toggleTone} />}
                {look?.label ?? '전체'}
                <span className="tabular-nums text-muted-foreground">
                  {kindCounts[kind]}
                </span>
              </ToggleGroupItem>
            );
          })}
        </ToggleGroup>
        {document && (
          <Badge variant="outline" className="h-8 gap-2 pl-3 pr-1 text-sm">
            문서: {documentDisplayName(document)}
            <button
              type="button"
              data-slot="chip-remove"
              aria-label="문서 거르기 풀기"
              className="focus-ring rounded-sm p-0.5 hover:bg-muted"
              onClick={clearDocument}
            >
              <XIcon className="!size-3.5" />
            </button>
          </Badge>
        )}
        <div className="ml-auto flex items-center gap-2">
          <InputGroup
            icon={SearchIcon}
            type="search"
            aria-label="할 일 찾기"
            placeholder="개념 · 문서로 찾기"
            containerClassName={cn('h-8 w-64', tooLong && 'border-destructive')}
            aria-invalid={tooLong}
            aria-describedby={tooLong ? searchErrorId : undefined}
            trailing={
              todo.query && (
                <button
                  type="button"
                  aria-label="검색어 지우기"
                  className="focus-ring rounded-sm"
                  onClick={(): void => setTodo({ ...todo, query: '' })}
                >
                  <XIcon className="size-4" />
                </button>
              )
            }
            value={todo.query}
            onChange={(event: ChangeEvent<HTMLInputElement>): void =>
              setTodo({ ...todo, query: event.target.value })
            }
          />
          <Button
            variant="outline"
            size="icon-sm"
            onClick={reload}
            disabled={model.busy}
            aria-label="새로고침"
            title="새로고침"
          >
            <RefreshCwIcon className={cn(model.busy && 'animate-spin')} />
          </Button>
        </div>
        {tooLong && (
          <p
            id={searchErrorId}
            role="alert"
            className="w-full text-sm text-destructive"
          >
            검색어는 200자까지 입력할 수 있습니다.
          </p>
        )}
      </div>
    </>
  );
}
