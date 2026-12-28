import type { AdminCall, AdminCallResult } from '@contracts/admin.contract';

/** 관리자 영역·배정 요청 bridge만 공개하고 인증 정보는 main에 둡니다. 웹 시험 화면이면 null입니다. */
export async function callAdmin(
  request: AdminCall,
): Promise<AdminCallResult | null> {
  if (!window.wiki?.admin) return null;
  return window.wiki.admin.call(request);
}
