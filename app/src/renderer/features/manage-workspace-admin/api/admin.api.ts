import type { z } from 'zod';
import {
  adminCallSchema,
  adminChangeSchema,
  adminHistorySchema,
  adminOverviewSchema,
  myAccessRequestSchema,
} from '@contracts/admin.contract';
import type {
  AdminCall,
  AdminChange,
  AdminHistory,
  AdminOverview,
  AdminPermission,
  MyAccessRequest,
} from '@contracts/admin.contract';
import type { ConnectionResult } from '@contracts/connection.contract';
import { connectionGateway } from '@renderer/platform/connection';
import { callAdmin } from '@renderer/platform/admin';

/** 관리 요청 실패입니다. code는 서버의 고정 코드(conflict 등)이고 message는 main이 고른 문구입니다. */
export class AdminError extends Error {
  readonly code: string;
  readonly status: number | undefined;
  constructor(code: string, message: string, status?: number) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

/** 지금 로그인 연결의 ID와 관리자 표시를 읽습니다. 관리자인지는 서버가 매 요청 다시 확인합니다. */
export async function readAdminConnection(): Promise<{
  connectionId: string;
  isAdmin: boolean;
  userId: string;
}> {
  const state: ConnectionResult = await connectionGateway.getState();
  if (!state.ok || state.data.status !== 'connected')
    throw new AdminError('not_connected', '로그인한 뒤 다시 열어 주세요.');
  return {
    connectionId: state.data.connectionId,
    isAdmin: state.data.isAdmin === true,
    userId: state.data.userId,
  };
}

type WithoutConnection<T> = T extends unknown ? Omit<T, 'connectionId'> : never;

/** 연결 ID를 붙여 main에 보내고, 실패는 AdminError로 바꿉니다. */
async function call<T>(
  request: WithoutConnection<AdminCall>,
  schema: z.ZodType<T>,
): Promise<T> {
  const { connectionId } = await readAdminConnection();
  // 화면 입력도 보내기 전에 계약으로 한 번 더 확인합니다.
  const checked = adminCallSchema.safeParse({ ...request, connectionId });
  if (!checked.success)
    throw new AdminError('invalid_request', '입력한 내용을 확인해 주세요.');
  const result = await callAdmin(checked.data);
  if (!result)
    throw new AdminError(
      'unsupported',
      '관리자 영역을 지원하는 최신 앱에서 열어 주세요.',
    );
  if (!result.ok)
    throw new AdminError(
      result.error.code,
      result.error.message,
      result.error.status,
    );
  const parsed = schema.safeParse(result.data);
  if (!parsed.success)
    throw new AdminError(
      'invalid_response',
      '서버 응답을 확인하지 못했습니다. 새로 불러와 주세요.',
    );
  return parsed.data;
}

/** 공간·사용자·소속·배정 요청 전체와 정책 판본을 읽습니다. */
export function readAdminOverview(): Promise<AdminOverview> {
  return call({ operation: 'overview' }, adminOverviewSchema);
}

/** 관리 변경 기록(최근 먼저)을 읽습니다. 공간이나 사용자로 거를 수 있습니다. */
export function readAdminHistory(filter: {
  workspaceId?: string;
  userId?: string;
}): Promise<AdminHistory> {
  return call(
    {
      operation: 'history',
      input: {
        workspaceId: filter.workspaceId ?? null,
        userId: filter.userId ?? null,
        limit: 100,
      },
    },
    adminHistorySchema,
  );
}

/** 빈 공간을 만듭니다. 읽어 둔 판본이 지금과 다르면 서버가 conflict로 거절합니다. */
export function createWorkspace(
  expectedRevision: string,
  workspaceId: string,
  displayName: string,
): Promise<AdminChange> {
  return call(
    {
      operation: 'createWorkspace',
      input: { expectedRevision, workspaceId, displayName },
    },
    adminChangeSchema,
  );
}

/** 공간 이름만 바꿉니다. ID와 자료 폴더는 그대로입니다. */
export function renameWorkspace(
  expectedRevision: string,
  workspaceId: string,
  displayName: string,
): Promise<AdminChange> {
  return call(
    {
      operation: 'renameWorkspace',
      input: { expectedRevision, workspaceId, displayName },
    },
    adminChangeSchema,
  );
}

/** 사람을 공간에 넣거나 권한을 바꿉니다. 서버가 읽기를 늘 함께 붙입니다. */
export function setMembership(
  expectedRevision: string,
  userId: string,
  workspaceId: string,
  permissions: AdminPermission[],
): Promise<AdminChange> {
  return call(
    {
      operation: 'setMembership',
      input: { expectedRevision, userId, workspaceId, permissions },
    },
    adminChangeSchema,
  );
}

/** 공간에서 사람을 뺍니다. 계정과 그 사람의 자료는 남습니다. */
export function removeMembership(
  expectedRevision: string,
  userId: string,
  workspaceId: string,
): Promise<AdminChange> {
  return call(
    {
      operation: 'removeMembership',
      input: { expectedRevision, userId, workspaceId },
    },
    adminChangeSchema,
  );
}

/** 배정 대기 중인 본인이 관리자에게 배정을 요청하거나 다시 알립니다. */
export function requestAccess(note: string): Promise<MyAccessRequest> {
  return call(
    { operation: 'requestAccess', input: { note } },
    myAccessRequestSchema,
  );
}

/** 본인 배정 요청 상태와 관리자 수를 읽습니다. */
export function readMyAccessRequest(): Promise<MyAccessRequest> {
  return call({ operation: 'myRequest' }, myAccessRequestSchema);
}
