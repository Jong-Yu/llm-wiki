import { useCallback, useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import type { ChatAccess } from '../api/knowledgeChat.api';
import { requestChat } from '../api/knowledgeChat.api';
import type { ChatThread } from './chatState';
import type { ChatMessage } from './chatTranscript';

const id = z.string().regex(/^[a-f0-9]{32}$/);
const summarySchema = z.object({
  id,
  status: z.enum(['empty', 'waiting', 'answered', 'failed']),
  updated_at: z.string(),
  last_answer_id: id.nullable(),
  unread: z.boolean(),
});
const pageSchema = z.object({
  items: z.array(z.unknown()),
  next_cursor: z.string().nullable(),
});
export type ConversationSummary = z.infer<typeof summarySchema>;
/** 대화 목록 점: 진행 중 · 확인 필요(새 답) · 실패. 없으면 점을 그리지 않습니다. */
export type ThreadMark = 'running' | 'unread' | 'failed' | null;

/** 기기의 대화와 서버 대화 상태를 합쳐 목록 점을 정합니다. */
export function threadMark(
  thread: ChatThread,
  summary: ConversationSummary | undefined,
): ThreadMark {
  if (!summary) return null;
  if (summary.status === 'failed') return 'failed';
  if (summary.status === 'waiting') {
    // 실행 기록은 끝난 뒤에도 남으므로 서버에 답이 없고 끝남 알림도 없을 때만 진행 중입니다.
    const notice = thread.runNotices.find(
      (item: ChatThread['runNotices'][number]): boolean =>
        item.runId === thread.runId &&
        item.questionTurnId === thread.questionTurnId,
    );
    if (notice) return notice.status === 'failed' ? 'failed' : null;
    return thread.runId ? 'running' : null;
  }
  return summary.unread ? 'unread' : null;
}

/** 진행 중 · 확인 필요를 위로 올리고 나머지는 기기 순서를 지킵니다. */
export function sortThreads(
  threads: readonly ChatThread[],
  mark: (thread: ChatThread) => ThreadMark,
): ChatThread[] {
  const rank = (thread: ChatThread): number => {
    const value = mark(thread);
    return value === 'running' ? 0 : value === 'unread' ? 1 : 2;
  };
  return threads
    .map((thread: ChatThread, index: number): [ChatThread, number] => [
      thread,
      index,
    ])
    .sort(
      (a: [ChatThread, number], b: [ChatThread, number]): number =>
        rank(a[0]) - rank(b[0]) || a[1] - b[1],
    )
    .map((pair: [ChatThread, number]): ChatThread => pair[0]);
}

type ConversationStatus = {
  summaries: ReadonlyMap<string, ConversationSummary>;
  mark: (thread: ChatThread) => ThreadMark;
};

/**
 * 서버의 대화 상태(답 기다림·답함·실패)와 읽음 표시를 읽습니다.
 * 고른 대화에 새 답이 있으면 읽음으로 남기고, 읽기 실패는 점만 비워 두고 대화는 그대로 씁니다.
 */
export function useConversationStatus(
  access: ChatAccess,
  threads: readonly ChatThread[],
  selected: ChatThread | null,
  /** 고른 대화의 기록이 바뀌면(새 답) 다시 읽습니다. */
  revision: string,
  historyOpen: boolean,
  visibleMessages: readonly ChatMessage[],
): ConversationStatus {
  const [summaries, setSummaries] = useState<
    ReadonlyMap<string, ConversationSummary>
  >(new Map());
  const live = useRef(true);
  const loading = useRef(false);
  const queued = useRef(false);
  const marking = useRef(new Set<string>());
  const changes = threads
    .map(
      (thread: ChatThread): string =>
        `${thread.conversationId ?? ''}:${thread.runId ?? ''}:${thread.runNotices.length}`,
    )
    .join('|')
    .concat(`#${revision}`);
  const load = useCallback(async (): Promise<void> => {
    const found = new Map<string, ConversationSummary>();
    let cursor: string | null = null;
    try {
      do {
        const value = pageSchema.parse(
          await requestChat({
            ...access.session,
            operation: 'conversations',
            input: { limit: 50, cursor },
          }),
        );
        for (const item of value.items) {
          const parsed = summarySchema.safeParse(item);
          if (parsed.success) found.set(parsed.data.id, parsed.data);
        }
        cursor = value.next_cursor;
      } while (cursor && live.current && !queued.current);
      if (live.current && !queued.current) setSummaries(found);
    } catch {
      /* 상태 점은 보조 정보라 읽지 못해도 대화는 그대로 씁니다. */
    }
  }, [access.session]);
  // 조회 중 바뀐 대화와 목록 열기는 끝난 뒤 한 번만 다시 읽습니다.
  const refresh = useCallback(async (): Promise<void> => {
    if (loading.current) {
      queued.current = true;
      return;
    }
    loading.current = true;
    do {
      queued.current = false;
      await load();
    } while (live.current && queued.current);
    loading.current = false;
  }, [load]);
  useEffect((): (() => void) => {
    live.current = true;
    return (): void => {
      live.current = false;
    };
  }, []);
  const scheduleRefresh = useCallback((): void => {
    queueMicrotask((): void => {
      if (live.current) void refresh();
    });
  }, [refresh]);
  useEffect(scheduleRefresh, [scheduleRefresh, changes]);
  useEffect((): void => {
    if (historyOpen) scheduleRefresh();
  }, [historyOpen, scheduleRefresh]);
  const current = selected?.conversationId
    ? summaries.get(selected.conversationId)
    : undefined;
  // 목록이 본문보다 먼저 갱신되거나 이전 답변 판본을 보고 있으면 읽음 처리를 미룹니다.
  const displayed = visibleMessages.some(
    (message: ChatMessage): boolean =>
      message.kind === 'answer' && message.turn.id === current?.last_answer_id,
  );
  useEffect((): void => {
    if (!displayed || !current?.unread || !current.last_answer_id) return;
    const key = `${current.id}:${current.last_answer_id}`;
    if (marking.current.has(key)) return;
    marking.current.add(key);
    const answer = current.last_answer_id;
    void requestChat({
      ...access.session,
      operation: 'conversationRead',
      input: { record_id: current.id, answer_id: answer },
    })
      .then((): void => {
        if (!live.current) return;
        setSummaries(
          (
            previous: ReadonlyMap<string, ConversationSummary>,
          ): ReadonlyMap<string, ConversationSummary> =>
            new Map([...previous, [current.id, { ...current, unread: false }]]),
        );
      })
      .catch((): void => {
        marking.current.delete(key);
      });
  }, [access.session, current, displayed]);
  const mark = useCallback(
    (thread: ChatThread): ThreadMark =>
      threadMark(
        thread,
        thread.conversationId
          ? summaries.get(thread.conversationId)
          : undefined,
      ),
    [summaries],
  );
  const waiting = threads.some(
    (thread: ChatThread): boolean =>
      thread.id !== selected?.id && mark(thread) === 'running',
  );
  useEffect((): (() => void) | undefined => {
    if (!waiting) return;
    const timer = setInterval((): void => {
      if (!loading.current) void refresh();
    }, 2000);
    return (): void => clearInterval(timer);
  }, [refresh, waiting]);
  return { summaries, mark };
}
