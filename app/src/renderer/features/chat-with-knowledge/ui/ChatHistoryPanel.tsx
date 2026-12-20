import type { KeyboardEvent, Ref, JSX } from 'react';
import { MessageSquare, PanelLeftClose, Plus, X } from 'lucide-react';
import type { ChatThread } from '../model/chatState';
import { shortAgo } from '@renderer/shared/lib/shortAgo';
import type {
  ConversationSummary,
  ThreadMark,
} from '../model/useConversationStatus';
import { cn } from '@renderer/shared/lib/cn';
import { Button } from '@renderer/shared/ui/kit';
import styles from './KnowledgeChat.module.scss';

const MARK_LABELS: Record<NonNullable<ThreadMark>, string> = {
  running: '진행 중',
  unread: '새 답 확인 필요',
  failed: '답을 만들지 못함',
};
const MARK_TONE: Record<NonNullable<ThreadMark>, string> = {
  running: 'text-primary',
  unread: 'text-warning',
  failed: 'text-destructive',
};
const MARK_DOT: Record<NonNullable<ThreadMark>, string> = {
  running: 'bg-primary',
  unread: 'bg-warning',
  failed: 'bg-destructive',
};

type ChatHistoryPanelProps = {
  panelRef: Ref<HTMLElement>;
  visible: boolean;
  narrow: boolean;
  disabled: boolean;
  threads: ChatThread[];
  summaries?: ReadonlyMap<string, ConversationSummary>;
  /** 대화 상태 점(진행 중 · 확인 필요 · 실패)입니다. */
  mark?: (thread: ChatThread) => ThreadMark;
  selected: string | null;
  onClose: () => void;
  onNew: () => void;
  onSelect: (id: string) => void;
};
/** 시안 CH-21·22: 이 기기의 대화 목록. 진행 중 · 확인 필요를 위에 묶고 줄마다 상태를 씁니다. */
export function ChatHistoryPanel({
  panelRef,
  visible,
  narrow,
  disabled,
  threads,
  summaries,
  mark,
  selected,
  onClose,
  onNew,
  onSelect,
}: ChatHistoryPanelProps): JSX.Element {
  const marked = threads.filter((item: ChatThread): boolean => !!mark?.(item));
  const rest = threads.filter((item: ChatThread): boolean => !mark?.(item));
  const row = (item: ChatThread): JSX.Element => {
    const hasDraft = Boolean(item.draft.trim());
    // 첫 질문을 아직 보내지 않은 초안끼리도 목록에서 구별할 수 있게 합니다.
    const title =
      !item.conversationId && hasDraft
        ? Array.from(
            item.draft.trim().slice(0, 120).split(/\r?\n/u, 1)[0] ?? '',
          )
            .slice(0, 60)
            .join('')
        : item.title;
    const updated = item.conversationId
      ? summaries?.get(item.conversationId)?.updated_at
      : undefined;
    const state = mark?.(item) ?? null;
    return (
      <button
        type="button"
        data-slot="chat-history-item"
        key={item.id}
        title={title}
        aria-pressed={item.id === selected}
        disabled={disabled}
        className="flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-2 text-left hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 aria-pressed:bg-accent"
        onClick={(): void => onSelect(item.id)}
      >
        <span className="flex w-4 shrink-0 justify-center">
          {state && (
            <span
              className={cn('size-2 rounded-full', MARK_DOT[state])}
              role="img"
              aria-label={MARK_LABELS[state]}
            />
          )}
        </span>
        <span className="grid min-w-0 flex-1">
          <span className={cn('truncate text-sm', state && 'font-medium')}>
            {title}
          </span>
          {(state || hasDraft || updated) && (
            <span
              className={cn(
                'truncate text-xs',
                state ? MARK_TONE[state] : 'text-muted-foreground',
              )}
            >
              {state ? MARK_LABELS[state] : hasDraft ? '작성 중' : ''}
              {(state || hasDraft) && updated ? ' · ' : null}
              {updated && <time dateTime={updated}>{shortAgo(updated)}</time>}
            </span>
          )}
        </span>
      </button>
    );
  };
  return (
    <aside
      ref={panelRef}
      tabIndex={-1}
      hidden={!visible}
      className={cn(styles.historyPanel, 'grid content-start gap-2 !p-3')}
      aria-label="대화 목록"
      id="chat-history"
      onKeyDown={(event: KeyboardEvent<HTMLElement>): void => {
        if (
          event.key !== 'Escape' ||
          event.nativeEvent.isComposing ||
          event.defaultPrevented
        )
          return;
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}
    >
      <div className="flex items-center gap-2">
        <h2 className="m-0 flex-1 px-1 text-sm font-semibold">대화 목록</h2>
        {/* 창 크기를 바꾸어도 같은 단추가 초점을 유지해야 Esc로 목록을 닫을 수 있습니다. */}
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={narrow ? '대화로 돌아가기' : '대화 목록 닫기'}
          data-close-history=""
          title="대화 목록 닫기"
          onClick={onClose}
        >
          {narrow ? <X /> : <PanelLeftClose />}
          {narrow && <span className="sr-only">대화로</span>}
        </Button>
      </div>
      <Button
        variant="outline"
        className="justify-start"
        disabled={disabled}
        onClick={onNew}
      >
        <Plus />새 대화
      </Button>
      {threads.length === 0 ? (
        <div className="grid justify-items-center gap-1 rounded-lg border border-dashed p-6 text-center">
          <MessageSquare
            className="size-5 text-muted-foreground"
            aria-hidden="true"
          />
          <p className="m-0 text-sm font-medium">아직 대화가 없습니다</p>
          <p className="m-0 text-xs text-muted-foreground">
            질문을 보내면 대화가 여기에 쌓입니다.
          </p>
        </div>
      ) : (
        <>
          {marked.length > 0 && (
            <p className="m-0 px-2 pt-2 text-xs font-medium text-muted-foreground">
              진행 중 · 확인 필요
            </p>
          )}
          {marked.map(row)}
          {marked.length > 0 && rest.length > 0 && (
            <p className="m-0 px-2 pt-2 text-xs font-medium text-muted-foreground">
              지난 대화
            </p>
          )}
          {rest.map(row)}
        </>
      )}
    </aside>
  );
}
