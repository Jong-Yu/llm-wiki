import { sameAccessRevision } from '@contracts/connection.contract';
import type {
  ConnectRequest,
  AccountRequest,
  ConnectionBridge,
  ConnectionResult,
  RememberedAccount,
  WorkspaceCounts,
  SelectWorkspaceRequest,
} from '@contracts/connection.contract';

/** 서버 연결의 한정된 bridge만 노출하며 renderer에서 HTTP나 비밀 저장을 하지 않습니다. */
function getConnectionBridge(): ConnectionBridge {
  if (!window.wiki?.connection)
    throw new Error('데스크톱 앱에서 실행해 주세요.');
  return window.wiki.connection;
}

/** 변경 완료를 앱 프레임과 열린 화면에 알려 이전 계정 화면을 즉시 내립니다. */
async function changed(
  result: Promise<ConnectionResult>,
): Promise<ConnectionResult> {
  try {
    return await result;
  } finally {
    window.dispatchEvent(new Event('wiki-connection-changed'));
  }
}

/** 전환 요청이 적용되지 않고 같은 승인이 그대로 살아 있는 경우에만 열린 목록과 입력을 유지합니다. */
async function selectWorkspace(
  request: SelectWorkspaceRequest,
): Promise<ConnectionResult> {
  const bridge = getConnectionBridge();
  const before = await bridge.getState().catch((): null => null);
  let unchanged = false;
  try {
    const result = await bridge.selectWorkspace(request);
    if (
      !result.ok &&
      result.error.code === 'network_unavailable' &&
      before?.ok &&
      before.data.status === 'connected' &&
      before.data.selection &&
      before.data.connectionId === request.connectionId
    ) {
      const after = await bridge.getState().catch((): null => null);
      unchanged =
        !!after?.ok &&
        after.data.status === 'connected' &&
        after.data.connectionId === request.connectionId &&
        after.data.userId === before.data.userId &&
        sameAccessRevision(before.data, after.data) &&
        after.data.selection?.tenant === before.data.selection.tenant &&
        after.data.selection.profile === before.data.selection.profile;
    }
    return result;
  } finally {
    if (!unchanged) window.dispatchEvent(new Event('wiki-connection-changed'));
  }
}

/** renderer에 공개된 연결 명령만 타입 계약에 맞춰 전달합니다. */
export const connectionGateway: ConnectionBridge = {
  authenticate: async (request: AccountRequest): Promise<ConnectionResult> =>
    changed(getConnectionBridge().authenticate(request)),
  restoreSaved: async (): Promise<ConnectionResult> =>
    changed(getConnectionBridge().restoreSaved()),
  forgetSaved: async (): Promise<ConnectionResult> =>
    getConnectionBridge().forgetSaved(),
  forgetRecent: async (account: RememberedAccount): Promise<ConnectionResult> =>
    getConnectionBridge().forgetRecent(account),
  accountHint: async (): Promise<RememberedAccount | null> =>
    getConnectionBridge().accountHint?.() ?? null,
  workspaceCounts: async (): Promise<WorkspaceCounts> =>
    getConnectionBridge().workspaceCounts(),
  connect: async (request: ConnectRequest): Promise<ConnectionResult> =>
    getConnectionBridge().connect(request),
  getState: async (): Promise<ConnectionResult> =>
    getConnectionBridge().getState(),
  refreshAccess: async (): Promise<ConnectionResult> =>
    changed(getConnectionBridge().refreshAccess()),
  selectWorkspace,
  disconnect: async (): Promise<ConnectionResult> =>
    changed(getConnectionBridge().disconnect()),
};
