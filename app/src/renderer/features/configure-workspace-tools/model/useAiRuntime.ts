import { useEffect, useRef, useState } from 'react';
import type {
  RuntimeRequest,
  RuntimeSnapshot,
} from '@contracts/runtime.contract';
import { useAiConnection } from '@renderer/platform/aiConnection';
import { executeRuntime } from '@renderer/platform/runtime';
import type { ToolsFailure } from './workspaceToolsState';

type AiRuntime = {
  runtime: RuntimeSnapshot | null;
  runtimePending: RuntimeRequest['operation'] | null;
  runtimeError: ToolsFailure | null;
  runRuntime: (request: RuntimeRequest) => Promise<void>;
};
const FAILURE_TITLES: Partial<Record<RuntimeRequest['operation'], string>> = {
  'restore-path': '이전 위치로 되돌리지 못했습니다',
  'save-path': '설정을 저장하지 못했습니다',
  save: '설정을 저장하지 못했습니다',
  'connect-cli': 'AI 연결을 완료하지 못했습니다',
  'check-cli-login': 'AI 연결을 완료하지 못했습니다',
  diagnose: 'CLI 준비 상태를 확인하지 못했습니다',
};

/** 이 PC의 AI 프로그램 설정을 읽고 바꾸며, 로그인을 기다리는 동안에는 2초마다 다시 읽습니다. */
export function useAiRuntime(): AiRuntime {
  const [runtime, setRuntime] = useState<RuntimeSnapshot | null>(null);
  const [runtimePending, setRuntimePending] = useState<
    RuntimeRequest['operation'] | null
  >('read');
  const [runtimeError, setRuntimeError] = useState<ToolsFailure | null>(null);
  const generation = useRef(0);
  const runtimeBusy = useRef(true);
  const runtimeRequestVersion = useRef(0);
  const loginStatus = runtime?.cliConnection?.status;
  const loginProvider = runtime?.settings.provider;

  useEffect((): (() => void) => {
    const request = ++generation.current;
    const current = (): boolean => generation.current === request;
    void useAiConnection
      .readSnapshot()
      .then(
        (result: RuntimeSnapshot): void => {
          if (current()) setRuntime(result);
        },
        (): void => {
          if (current())
            setRuntimeError({
              title: '실행 환경을 읽지 못했습니다',
              detail: '다시 읽기를 눌러 현재 설정을 확인해 주세요.',
            });
        },
      )
      .finally((): void => {
        if (current()) {
          runtimeBusy.current = false;
          setRuntimePending(null);
        }
      });
    return (): void => {
      generation.current += 1;
    };
  }, []);

  useEffect((): (() => void) | undefined => {
    if (loginStatus !== 'waiting_login' && loginStatus !== 'checking') return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    /** main의 로그인 진행만 읽고 사용자 명령 뒤에 도착한 이전 응답은 버립니다. */
    async function poll(): Promise<void> {
      const version = runtimeRequestVersion.current;
      if (!runtimeBusy.current) {
        try {
          const result = await useAiConnection.readSnapshot();
          if (
            !disposed &&
            runtimeRequestVersion.current === version &&
            result.settings.provider === loginProvider
          ) {
            setRuntime(result);
          }
        } catch {
          if (!disposed && runtimeRequestVersion.current === version)
            setRuntimeError({
              title: '로그인 상태를 새로 읽지 못했습니다',
              detail:
                '로그인을 마치면 자동으로 다시 확인합니다. 계속 안 되면 ‘취소’ 뒤 다시 로그인해 주세요.',
            });
        }
      }
      if (!disposed)
        timer = setTimeout((): void => {
          void poll();
        }, 2000);
    }
    timer = setTimeout((): void => {
      void poll();
    }, 2000);
    return (): void => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [loginStatus, loginProvider]);

  /** 저장 오류와 진단 실패를 분리하고 선택한 경로·제공자를 실패 후에도 보존합니다. */
  async function runRuntime(request: RuntimeRequest): Promise<void> {
    if (runtimeBusy.current) return;
    runtimeBusy.current = true;
    runtimeRequestVersion.current += 1;
    const version = generation.current;
    const current = (): boolean => generation.current === version;
    setRuntimePending(request.operation);
    setRuntimeError(null);
    try {
      const result =
        request.operation === 'read'
          ? await useAiConnection.readSnapshot()
          : await executeRuntime(request);
      if (request.operation !== 'read' && !result.pathOptions)
        useAiConnection.update(result);
      if (current()) setRuntime(result);
    } catch (failure: unknown) {
      if (current())
        setRuntimeError({
          title:
            FAILURE_TITLES[request.operation] ??
            '실행 환경 요청을 완료하지 못했습니다',
          detail:
            failure instanceof Error
              ? failure.message
              : request.operation === 'save'
                ? '선택한 CLI와 경로는 유지됩니다. 실행 환경 경로와 저장소 상태를 확인한 뒤 다시 저장해 주세요.'
                : '현재 선택은 유지됩니다. 경로와 설치 상태를 확인한 뒤 다시 시도해 주세요.',
        });
    } finally {
      if (current()) {
        runtimeBusy.current = false;
        setRuntimePending(null);
      }
    }
  }

  return { runtime, runtimePending, runtimeError, runRuntime };
}
