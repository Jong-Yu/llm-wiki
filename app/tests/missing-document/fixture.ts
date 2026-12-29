import assert from 'node:assert/strict';
import { join } from 'node:path';
import { ConnectionService } from '@main/backend/ConnectionService';
import { WorkspaceApiService } from '@main/backend/WorkspaceApiService';
import { parseWorkspaceRequest } from '@contracts/workspace.contract';
import type { WorkspaceResult } from '@contracts/workspace.contract';
import type { ConnectionResult } from '@contracts/connection.contract';
import type {
  DocumentListItem,
  DocumentListRequest,
  DocumentListResult,
} from '@contracts/documents.contract';
import { assignTestWorkspace } from '../poc-ui/assignment';

export type Fixture = {
  state: () => ConnectionResult;
  listDocuments: (request: DocumentListRequest) => Promise<DocumentListResult>;
  execute: (request: unknown) => Promise<WorkspaceResult>;
  wiki: () => Promise<string[]>;
};

/** 새 임시 서버에 비슷한 이름의 문서와 휴지통 문서를 만들고 실제 main 서비스를 노출합니다. */
export async function createFixture(
  root: string,
  project: string,
  serverUrl: string,
): Promise<Fixture> {
  const connection = new ConnectionService();
  const signup = await connection.authenticate({
    name: '찾을 수 없음 검증',
    serverUrl,
    mode: 'signup',
  });
  assert(signup.ok && signup.data.status === 'connected');
  await assignTestWorkspace(project, join(root, 'fixture'), signup.data.userId);
  const refreshed = await connection.refreshAccess();
  assert(refreshed.ok && refreshed.data.status === 'connected');
  const local = connection.localContext();
  assert(local);
  const scope = {
    userId: local.active.userId,
    tenant: local.selection.tenant,
    profileId: local.selection.profile,
    policyRevision: local.active.policyRevision,
    accessRevision: local.active.accessRevision,
  };
  const api = new WorkspaceApiService(connection);
  const revisions = new Map<string, string>();
  for (const document of [
    '온도-센서-인터페이스.md',
    '배터리-관리-시스템.md',
    '온도센서-인터페이스.md',
  ]) {
    const saved = await api.execute({
      connectionId: local.active.connectionId,
      expectedScope: scope,
      operation: 'saveDocument',
      input: {
        document,
        content: `# ${document}\n검증 본문입니다.\n`,
        expected_revision: null,
      },
    });
    assert(saved.ok, saved.ok ? '' : JSON.stringify(saved.error));
    revisions.set(
      document,
      (saved.data.data as { revision: string }).revision,
    );
  }
  // 찾던 주소는 휴지통으로 옮겨 ‘같은 주소가 휴지통에 있음’을 만듭니다.
  const trashed = await api.execute({
    connectionId: local.active.connectionId,
    expectedScope: scope,
    operation: 'trashDocument',
    input: {
      document: '온도센서-인터페이스.md',
      expected_revision: revisions.get('온도센서-인터페이스.md')!,
    },
  });
  assert(trashed.ok, trashed.ok ? '' : JSON.stringify(trashed.error));
  return {
    state: (): ConnectionResult => connection.getState(),
    listDocuments: (request: DocumentListRequest): Promise<DocumentListResult> =>
      connection.listDocuments(request),
    execute: (request: unknown): Promise<WorkspaceResult> =>
      api.execute(parseWorkspaceRequest(request)),
    wiki: async (): Promise<string[]> => {
      const read = (): Promise<DocumentListResult> =>
        connection.listDocuments({
          connectionId: local.active.connectionId,
          limit: 50,
          cursor: null,
        });
      let value = await read();
      // 화면이 같은 연결로 목록을 새로 읽으면 앞선 요청은 취소됩니다.
      while (!value.ok && value.error.code === 'superseded')
        value = await read();
      assert(value.ok, value.ok ? '' : JSON.stringify(value.error));
      return value.data.items
        .filter(
          (item: DocumentListItem): item is Extract<DocumentListItem, { kind: 'wiki' }> =>
            item.kind === 'wiki',
        )
        .map((item: Extract<DocumentListItem, { kind: 'wiki' }>): string => item.document);
    },
  };
}
