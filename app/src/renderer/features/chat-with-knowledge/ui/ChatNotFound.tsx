import type { ChatThread } from '../model/chatState';
import type { JSX } from 'react';
import { MessageSquare } from 'lucide-react';
import { shortAgo } from '@renderer/shared/lib/shortAgo';
import { Button as KitButton } from '@renderer/shared/ui/kit';

export type RecentThread = ChatThread & { updated: string };

type ChatNotFoundProps = {
  navigationError: string;
  recentThreads: RecentThread[];
  selectThread: (id: string) => void;
  startNewChat: () => void;
};

/** 주소의 대화를 찾지 못했을 때 이유와 최근 대화를 보입니다(시안 NF-02). */
export function ChatNotFound({
  navigationError,
  recentThreads,
  selectThread,
  startNewChat,
}: ChatNotFoundProps): JSX.Element {
  return (
    <section
      className="mx-auto grid w-full max-w-form gap-5 px-6 pt-10"
      role="alert"
      aria-labelledby="missing-chat-title"
    >
      <div className="grid gap-1">
        <h1 id="missing-chat-title" className="m-0 text-xl font-semibold">
          이 대화를 찾을 수 없습니다
        </h1>
        <p className="m-0 text-sm text-muted-foreground">{navigationError}</p>
      </div>
      {recentThreads.length > 0 && (
        <div className="grid gap-1">
          <h2 className="m-0 text-sm font-medium text-muted-foreground">
            최근 대화
          </h2>
          <ul className="m-0 grid list-none gap-0.5 p-0">
            {recentThreads.map((item: RecentThread): JSX.Element => (
              <li key={item.id}>
                <button
                  type="button"
                  data-slot="recent-chat"
                  className="focus-ring flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-md border-0 bg-transparent px-2 py-1.5 text-left text-sm text-foreground hover:bg-muted"
                  onClick={(): void => selectThread(item.id)}
                >
                  <MessageSquare
                    className="size-4 shrink-0 text-muted-foreground"
                    aria-hidden="true"
                  />
                  <span className="min-w-0 flex-1 truncate">{item.title}</span>
                  {item.updated && (
                    <time
                      className="shrink-0 text-xs text-muted-foreground"
                      dateTime={item.updated}
                    >
                      {shortAgo(item.updated)}
                    </time>
                  )}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="flex gap-2 border-t pt-4">
        <KitButton variant="outline" onClick={startNewChat}>
          새 대화
        </KitButton>
      </div>
    </section>
  );
}
