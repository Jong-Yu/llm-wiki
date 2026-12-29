import { questionSaveUncertain } from '@contracts/questionRuns.contract';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import type { Dispatch, RefObject, SetStateAction } from 'react';
import type {
  QuestionDetail,
  QuestionSession,
} from '@contracts/questionRuns.contract';
import { chatRunsApi } from '../api/knowledgeChat.api';
import { mergeChatRunLocal } from './chatRunFeedback';
import { chatRunActive } from './chatState';
import type { ChatRecovery, ChatThread } from './chatState';

type ChatRunPollingOptions = {
  session: QuestionSession;
  state: ChatRecovery;
  stateRef: RefObject<ChatRecovery>;
  thread: ChatThread;
  run: QuestionDetail | null;
  ready: boolean;
  busy: boolean;
  invalidScope: boolean;
  alive: RefObject<boolean>;
  locked: RefObject<boolean>;
  readSerial: RefObject<number>;
  refresh: () => Promise<void>;
  rememberRun: (detail: QuestionDetail) => void;
  setRun: Dispatch<SetStateAction<QuestionDetail | null>>;
};

/** 실행 중인 질문을 다시 읽고, 끝난 실행의 저장 여부를 자동으로 확인하는 중인지 알려 줍니다. */
export function useChatRunPolling({
  session,
  state,
  stateRef,
  thread,
  run,
  ready,
  busy,
  invalidScope,
  alive,
  locked,
  readSerial,
  refresh,
  rememberRun,
  setRun,
}: ChatRunPollingOptions): boolean {
  const refreshFromEffect = useEffectEvent(refresh);
  const rememberFromEffect = useEffectEvent(rememberRun);
  const activeRunId = run?.id;
  const activeRun = chatRunActive(run);
  // 빠른 로컬 조회가 실패를 먼저 알리면 서버 조회가 없으므로 여기서도 기록합니다.
  useEffect((): void => {
    if (run && ready && !invalidScope) rememberFromEffect(run);
  }, [run, ready, invalidScope]);
  // 서버가 아직 대기 중인 것으로 보일 때 로컬 제출이 먼저 끝나면 주기 조회가 끊어집니다.
  // 같은 제출의 영수증과 대화만 한 번 더 읽고, 실제 저장 미확인은 수동 확인으로 남깁니다.
  const finishedRequest =
    run &&
    run.id === thread.runId &&
    !activeRun &&
    (run.status === 'queued' || run.status === 'running') &&
    run.local.status === 'exited' &&
    run.local.requestId &&
    questionSaveUncertain(run)
      ? run.local.requestId
      : null;
  const checkedReceipt = useRef<string | null>(null);
  // 자동으로 다시 읽는 동안에는 저장 미확인으로 단정하지 않습니다.
  const [settledRequest, setSettledRequest] = useState<string | null>(null);
  const settling =
    finishedRequest !== null &&
    finishedRequest !== settledRequest &&
    !state.pending &&
    !thread.startUnconfirmed;
  useEffect((): void => {
    if (
      !finishedRequest ||
      checkedReceipt.current === finishedRequest ||
      !ready ||
      busy ||
      invalidScope ||
      state.pending ||
      thread.startUnconfirmed
    )
      return;
    checkedReceipt.current = finishedRequest;
    void refreshFromEffect().finally((): void => {
      if (alive.current) setSettledRequest(finishedRequest);
    });
  }, [
    finishedRequest,
    ready,
    busy,
    invalidScope,
    state.pending,
    thread.startUnconfirmed,
    alive,
  ]);

  useEffect((): (() => void) | undefined => {
    if (!activeRunId || busy || invalidScope || !activeRun) return;
    let reading = false;
    // 본문 갱신으로 타이머를 다시 만들지 않아 저장 영수증 조회가 밀리지 않습니다.
    const timer = setInterval((): void => {
      if (reading) return;
      reading = true;
      void refreshFromEffect().finally((): void => {
        reading = false;
      });
    }, 1500);
    return (): void => clearInterval(timer);
  }, [activeRunId, activeRun, busy, invalidScope]);

  useEffect((): (() => void) | undefined => {
    if (!activeRunId || busy || invalidScope || !activeRun) return;
    const runId = activeRunId;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const threadId = state.activeId;
    /** 서버 재조회와 별도로 현재 프로세스의 생성 중 본문만 빠르게 받습니다. */
    async function readLocal(): Promise<void> {
      const serial = readSerial.current;
      try {
        const result = await chatRunsApi.readLocal({
          ...session,
          questionRunId: runId,
        });
        if (
          disposed ||
          !alive.current ||
          locked.current ||
          serial !== readSerial.current ||
          stateRef.current.activeId !== threadId ||
          !result.ok ||
          !result.data ||
          result.data.runId !== activeRunId
        )
          return;
        const data = result.data;
        setRun((current: QuestionDetail | null): QuestionDetail | null =>
          mergeChatRunLocal(current, data.runId, data.local),
        );
      } catch {
        // 로컬 전달 실패는 서버의 정상 답변 확인·기존 오류 경로를 바꾸지 않습니다.
      } finally {
        if (!disposed)
          timer = setTimeout((): void => {
            void readLocal();
          }, 250);
      }
    }
    timer = setTimeout((): void => {
      void readLocal();
    }, 250);
    return (): void => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [
    activeRunId,
    activeRun,
    busy,
    invalidScope,
    session,
    state.activeId,
    alive,
    locked,
    readSerial,
    stateRef,
    setRun,
  ]);

  return settling;
}
