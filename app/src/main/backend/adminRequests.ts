import type { AdminCall } from '@contracts/admin.contract';
import { apiFailure } from './readApi';
import type { ApiFailure } from './readApi';

type AdminRoute = { path: string; body?: Record<string, unknown> };

/** 화면의 동작 이름을 서버의 고정 주소로만 바꿉니다. 주소에 들어가는 값은 계약에서 이미 검사했습니다. */
export function adminRoute(request: AdminCall): AdminRoute {
  switch (request.operation) {
    case 'overview':
      return { path: 'admin/overview' };
    case 'history': {
      const query = new URLSearchParams({ limit: String(request.input.limit) });
      if (request.input.workspaceId)
        query.set('workspace_id', request.input.workspaceId);
      if (request.input.userId) query.set('user_id', request.input.userId);
      return { path: `admin/history?${query.toString()}` };
    }
    case 'createWorkspace':
      return {
        path: 'admin/workspaces',
        body: {
          expected_revision: request.input.expectedRevision,
          workspace_id: request.input.workspaceId,
          display_name: request.input.displayName,
        },
      };
    case 'renameWorkspace':
      return {
        path: `admin/workspaces/${request.input.workspaceId}/rename`,
        body: {
          expected_revision: request.input.expectedRevision,
          display_name: request.input.displayName,
        },
      };
    case 'setMembership':
      return {
        path: 'admin/memberships',
        body: {
          expected_revision: request.input.expectedRevision,
          user_id: request.input.userId,
          workspace_id: request.input.workspaceId,
          permissions: request.input.permissions,
        },
      };
    case 'removeMembership':
      return {
        path: 'admin/memberships/remove',
        body: {
          expected_revision: request.input.expectedRevision,
          user_id: request.input.userId,
          workspace_id: request.input.workspaceId,
        },
      };
    case 'requestAccess':
      return { path: 'access-requests', body: { note: request.input.note } };
    case 'myRequest':
      return { path: 'access-requests/me' };
  }
}

/** 서버의 고정 오류 코드만 사람이 읽을 문구로 바꿉니다. 서버 문구는 그대로 옮기지 않습니다. */
export function adminFailure(
  failure: ApiFailure,
  operation: AdminCall['operation'],
): ApiFailure {
  const { code, status, traceId } = failure.error;
  const message = ((): string => {
    if (status === 401) return '로그인 상태를 확인한 뒤 다시 열어 주세요.';
    if (status === 403) return '관리자만 열 수 있습니다.';
    if (
      status === 404 &&
      (operation === 'overview' || operation === 'myRequest')
    )
      return '이 서버는 아직 관리자 영역을 지원하지 않습니다.';
    if (code === 'conflict')
      return '다른 관리자가 먼저 바꿨습니다. 새로 불러온 뒤 다시 해 주세요.';
    if (code === 'workspace_exists') return '같은 ID의 공간이 이미 있습니다.';
    if (code === 'workspace_name_exists')
      return '같은 이름의 공간이 이미 있습니다.';
    if (code === 'workspace_folder_in_use')
      return '같은 ID의 자료 폴더가 이미 있어 만들 수 없습니다. 다른 ID를 써 주세요.';
    if (code === 'renotify_too_soon')
      return '다시 알리기는 10분 뒤에 할 수 있습니다.';
    if (code === 'already_assigned')
      return '이미 공간에 배정되었습니다. 지금 확인을 눌러 주세요.';
    if (status === 404)
      return '사용자나 공간을 찾을 수 없습니다. 새로 불러와 주세요.';
    if (status === 422) return '입력한 내용을 확인해 주세요.';
    return failure.error.message;
  })();
  return apiFailure(code, message, status, traceId);
}
