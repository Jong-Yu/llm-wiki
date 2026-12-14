import type { Ref, JSX } from 'react';
import { ArrowLeft, MessageSquare, PanelLeftClose, Plus } from 'lucide-react';
import type { ChatThread } from '../model/chatState';
import type { ThreadMark } from '../model/useConversationStatus';
import { cn } from '@renderer/shared/lib/cn';
import { Button, Hint } from '@renderer/shared/ui/kit';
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
    const state = mark?.(item) ?? null;
    return (
      <button
        type="button"
        data-slot="chat-history-item"
        key={item.id}
        title={item.title}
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
            {item.title}
          </span>
          {(state || hasDraft) && (
            <span
              className={cn(
                'truncate text-xs',
                state ? MARK_TONE[state] : 'text-muted-foreground',
              )}
            >
              {state ? MARK_LABELS[state] : '작성 중'}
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
    >
      <div className="flex items-center gap-2">
        <h2 className="m-0 flex-1 px-1 text-sm font-semibold">대화 목록</h2>
        {narrow ? (
          <Button
            variant="ghost"
            size="sm"
            aria-label="대화로 돌아가기"
            onClick={onClose}
          >
            <ArrowLeft />
            대화로
          </Button>
        ) : (
          <Hint label="대화 목록 닫기">
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="대화 목록 닫기"
              onClick={onClose}
            >
              <PanelLeftClose />
            </Button>
          </Hint>
        )}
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
