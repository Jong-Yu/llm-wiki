import type { BrowserWindow } from 'electron';
import {
  ADMIN_CHANNELS,
  adminCallResultSchema,
  adminCallSchema,
} from '@contracts/admin.contract';
import type {
  AdminBridge,
  AdminCall,
  AdminCallResult,
} from '@contracts/admin.contract';
import type { ConnectionService } from '@main/backend/ConnectionService';
import { createIpcRegistrar } from './registerIpcHandlers';
import type { IpcContracts } from './registerIpcHandlers';

const contracts = {
  call: {
    channel: ADMIN_CHANNELS.call,
    request: adminCallSchema,
    result: adminCallResultSchema,
  },
} satisfies IpcContracts<AdminBridge, typeof ADMIN_CHANNELS>;

/** 허용된 앱 창의 관리자 영역·배정 요청만 현재 로그인 연결에 전달합니다. 관리자 확인은 서버가 합니다. */
export function registerAdminHandlers(
  getWindow: () => BrowserWindow | null,
  rendererLocation: string,
  service: Pick<ConnectionService, 'adminCall'>,
): void {
  const { validated } = createIpcRegistrar(getWindow, rendererLocation, {
    invalidRequest: '입력한 내용을 확인해 주세요.',
    unexpected: {
      code: 'admin_unavailable',
      message: '관리 요청 결과를 확인하지 못했습니다. 새로 불러와 주세요.',
    },
  });
  validated(contracts.call, (request: AdminCall): Promise<AdminCallResult> =>
    service.adminCall(request),
  );
}
