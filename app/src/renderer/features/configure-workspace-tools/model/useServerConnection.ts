import { useEffect, useRef, useState } from 'react';
import type {
  AccountRequest,
  ConnectionResult,
  ConnectionSnapshot,
  RememberedAccount,
  SelectWorkspaceRequest,
} from '@contracts/connection.contract';
import { connectionGateway } from '@renderer/platform/connection';
import { describeToolsConnectionFailure } from './workspaceToolsState';
import type { ToolsFailure } from './workspaceToolsState';

type ConnectionOperation =
  | 'read'
  | 'refresh'
  | 'connect'
  | 'select'
  | 'restore'
  | 'disconnect'
  | 'forget-recent';
export type ServerConnection = {
  connection: ConnectionSnapshot | null;
  connectionPending: ConnectionOperation | null;
  connectionError: ToolsFailure | null;
  clearConnectionError: () => void;
  connect: (request: AccountRequest) => Promise<void>;
  select: (request: SelectWorkspaceRequest) => Promise<void>;
  refresh: () => Promise<void>;
  restore: () => Promise<void>;
  disconnect: () => Promise<void>;
  /** 최근 계정 목록에서 한 계정을 뺍니다. */
  forgetRecent: (account: RememberedAccount) => Promise<void>;
};

/** 서버 연결 요청을 한 번에 하나씩 보내고 화면을 떠난 뒤 도착하는 결과를 버립니다. 비밀은 상태에 보관하지 않습니다. */
export function useServerConnection(): ServerConnection {
  const [connection, setConnection] = useState<ConnectionSnapshot | null>(null);
  const [connectionPending, setConnectionPending] =
    useState<ConnectionOperation | null>('read');
  const [connectionError, setConnectionError] = useState<ToolsFailure | null>(
    null,
  );
  const generation = useRef(0);
  const connectionBusy = useRef(true);
  const connectionRequestVersion = useRef(0);

  useEffect((): (() => void) => {
    const request = ++generation.current;
    const current = (): boolean => generation.current === request;
    const connectionVersion = connectionRequestVersion.current;
    const connectionCurrent = (): boolean =>
      current() && connectionVersion === connectionRequestVersion.current;
    void connectionGateway
      .getState()
      .then(
        (result: ConnectionResult): void => {
          if (!connectionCurrent()) return;
          if (result.ok) setConnection(result.data);
          else setConnectionError(describeToolsConnectionFailure(result.error));
        },
        (): void => {
          if (connectionCurrent())
            setConnectionError({
              title: '연결 상태를 읽지 못했습니다',
              detail: '데스크톱 앱의 연결 상태를 다시 확인해 주세요.',
            });
        },
      )
      .finally((): void => {
        if (connectionCurrent()) {
          connectionBusy.current = false;
          setConnectionPending(null);
        }
      });
    const changed = (): void => {
      const version = connectionRequestVersion.current;
      void connectionGateway
        .getState()
        .then((result: ConnectionResult): void => {
          if (
            current() &&
            version === connectionRequestVersion.current &&
            result.ok
          )
            setConnection(result.data);
        })
        // 읽지 못하면 지금 보이는 연결 상태를 그대로 둡니다.
        .catch((): void => {});
    };
    window.addEventListener('wiki-connection-changed', changed);
    return (): void => {
      generation.current += 1;
      window.removeEventListener('wiki-connection-changed', changed);
    };
  }, []);

  /** 실패 후 main 상태를 다시 읽되 실패한 주소 초안을 성공 상태로 대체하지 않습니다. */
  async function runConnection(
    operation: ConnectionOperation,
    execute: () => Promise<ConnectionResult>,
  ): Promise<void> {
    // 재확인이 늦어도 명시 로그아웃은 기다리지 않습니다. 이전 결과는 버립니다.
    if (connectionBusy.current && operation !== 'disconnect') return;
    connectionBusy.current = true;
    const request = generation.current;
    const version = ++connectionRequestVersion.current;
    const current = (): boolean =>
      generation.current === request &&
      version === connectionRequestVersion.current;
    setConnectionPending(operation);
    setConnectionError(null);
    try {
      const result = await execute();
      if (!current()) return;
      if (result.ok) setConnection(result.data);
      else {
        setConnectionError(describeToolsConnectionFailure(result.error));
        const latest = await connectionGateway.getState();
        if (current() && latest.ok) setConnection(latest.data);
      }
    } catch {
      if (current())
        setConnectionError({
          title: '연결 결과를 확인하지 못했습니다',
          detail: '‘연결 다시 확인’을 눌러 주세요.',
        });
    } finally {
      if (current()) {
        connectionBusy.current = false;
        setConnectionPending(null);
      }
    }
  }

  return {
    connection,
    connectionPending,
    connectionError,
    clearConnectionError: (): void => {
      if (!connectionBusy.current) setConnectionError(null);
    },
    connect: (request: AccountRequest): Promise<void> =>
      runConnection('connect', (): Promise<ConnectionResult> =>
        connectionGateway.authenticate(request),
      ),
    select: (request: SelectWorkspaceRequest): Promise<void> =>
      runConnection('select', (): Promise<ConnectionResult> =>
        connectionGateway.selectWorkspace(request),
      ),
    refresh: (): Promise<void> =>
      runConnection('refresh', connectionGateway.refreshAccess),
    restore: (): Promise<void> =>
      runConnection('restore', connectionGateway.restoreSaved),
    disconnect: (): Promise<void> =>
      runConnection('disconnect', connectionGateway.disconnect),
    forgetRecent: (account: RememberedAccount): Promise<void> =>
      runConnection('forget-recent', (): Promise<ConnectionResult> =>
        connectionGateway.forgetRecent(account),
      ),
  };
}
