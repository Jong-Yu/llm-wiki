import { useCallback, useEffect, useRef, useState } from 'react';
import { readTodo } from '../api/reviewQueue.api';

// 메뉴 배지는 화면 전환마다 공간 전체를 다시 훑지 않도록 5분마다와 자료 변경 때만 다시 셉니다.
const refreshInterval = 5 * 60 * 1000;

/** 메뉴의 ‘할 일’ 배지 숫자입니다. 셀 수 없으면(연결 전·권한 없음·실패) null로 숨깁니다. */
export function useTodoCount(): number | null {
  const [count, setCount] = useState<number | null>(null);
  const generation = useRef(0);
  const read = useCallback(async (): Promise<void> => {
    const request = ++generation.current;
    try {
      // 전체 수는 쪽 크기와 무관하므로 항목은 하나만 받습니다.
      const { todo } = await readTodo(
        { kind: 'all', document: null, text: '' },
        null,
        1,
      );
      if (request === generation.current) setCount(todo.kind_counts.all);
    } catch {
      if (request === generation.current) setCount(null);
    }
  }, []);
  useEffect((): (() => void) => {
    queueMicrotask((): void => {
      void read();
    });
    const refresh = (): void => {
      void read();
    };
    const timer = window.setInterval(refresh, refreshInterval);
    window.addEventListener('wiki-connection-changed', refresh);
    window.addEventListener('wiki-data-changed', refresh);
    return (): void => {
      generation.current += 1;
      window.clearInterval(timer);
      window.removeEventListener('wiki-connection-changed', refresh);
      window.removeEventListener('wiki-data-changed', refresh);
    };
  }, [read]);
  return count;
}
