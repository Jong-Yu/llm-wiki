import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import type { KnowledgeChatModel } from '../model/useKnowledgeChat';

type AnswerScroll = {
  messages: RefObject<HTMLDivElement | null>;
  /** 위쪽을 읽고 있어 새 답변을 따라가지 않는 상태입니다. */
  awayFromLatest: boolean;
  rememberPosition: () => void;
  jumpToLatest: () => void;
};

/** 새 답변을 따라가되 위쪽을 읽는 동안에는 멈추고, 대화마다 읽던 위치를 기억합니다. */
export function useAnswerScroll(
  model: KnowledgeChatModel,
  active: boolean,
): AnswerScroll {
  const scrollPositions = useRef(
    new Map<string, { top: number; follow: boolean }>(),
  );
  const messages = useRef<HTMLDivElement>(null);
  const followAnswer = useRef(true);
  const [awayFromLatest, setAwayFromLatest] = useState(false);
  useLayoutEffect((): void => {
    const panel = messages.current;
    const id = model.thread.id;
    const positions = scrollPositions.current;
    const saved = positions.get(id);
    followAnswer.current = saved?.follow ?? true;
    setAwayFromLatest(saved ? !saved.follow : false);
    if (panel && saved) panel.scrollTop = saved.top;
  }, [model.thread.id]);
  useLayoutEffect((): void => {
    const saved = scrollPositions.current.get(model.thread.id);
    if (!model.loading && saved && messages.current && !saved.follow)
      messages.current.scrollTop = saved.top;
  }, [model.loading, model.thread.id]);
  const lastTurn = model.turns.at(-1)?.id;
  // 폴링이 같은 배열을 새로 만들어도 설명 본문이 바뀔 때만 읽던 위치를 따라갑니다.
  const commentaryContent = JSON.stringify(model.run?.local.commentaries ?? []);
  useEffect((): void => {
    if (active && followAnswer.current)
      messages.current?.scrollTo({ top: messages.current.scrollHeight });
  }, [
    lastTurn,
    model.phase,
    model.run?.local.phase,
    model.run?.local.preview,
    commentaryContent,
    model.submittedQuestion?.id,
    active,
  ]);
  return {
    messages,
    awayFromLatest,
    rememberPosition: (): void => {
      const panel = messages.current;
      if (!panel || model.loading) return;
      const near =
        panel.scrollHeight - panel.scrollTop - panel.clientHeight < 64;
      followAnswer.current = near;
      setAwayFromLatest(!near);
      scrollPositions.current.set(model.thread.id, {
        top: panel.scrollTop,
        follow: near,
      });
    },
    jumpToLatest: (): void => {
      followAnswer.current = true;
      setAwayFromLatest(false);
      messages.current?.scrollTo({ top: messages.current.scrollHeight });
    },
  };
}
