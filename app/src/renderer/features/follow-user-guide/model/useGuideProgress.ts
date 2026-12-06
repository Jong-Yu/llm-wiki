import { useState } from 'react';
import { useAiConnection } from '@renderer/platform/aiConnection';
import {
  guideProgress,
  guideProgressKey,
  parseGuideProgress,
} from './guideScenes';
import type { GuideProgress } from './guideScenes';

export type GuideProgressModel = {
  progress: GuideProgress;
  toggle: (id: string, done: boolean) => void;
};

function readStoredProgress(): string[] {
  try {
    return parseGuideProgress(window.localStorage.getItem(guideProgressKey));
  } catch {
    return [];
  }
}

/**
 * 따라 하기 진행입니다. 서버 계정·AI 연결은 앱이 확인하고, 나머지는 이 PC에 남긴 ‘했어요’로 셉니다.
 * 앱 안의 가이드는 로그인 뒤에만 열리므로 서버 계정 장면은 끝난 것으로 봅니다.
 */
export function useGuideProgress(): GuideProgressModel {
  const [done, setDone] = useState<string[]>(readStoredProgress);
  const connection = useAiConnection();
  const progress = guideProgress(done, {
    server: true,
    ai: connection.status === 'connected',
  });
  function toggle(id: string, value: boolean): void {
    const next = value
      ? [...new Set([...done, id])]
      : done.filter((item: string): boolean => item !== id);
    setDone(next);
    try {
      window.localStorage.setItem(guideProgressKey, JSON.stringify(next));
    } catch {
      // 저장하지 못해도 이번 화면에서는 체크를 보입니다.
    }
  }
  return { progress, toggle };
}
