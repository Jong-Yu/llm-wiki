export type AdminTab = 'workspaces' | 'users' | 'waiting' | 'history';

/** 관리자 목록의 탭 주소입니다. */
export function adminListPath(tab: AdminTab): string {
  return `/admin?tab=${tab}`;
}

/** 공간 상세 주소입니다. 창은 뒤에 `&member=`·`&rename=1`을 붙여 엽니다. */
export function adminWorkspacePath(id: string): string {
  return `/admin?workspace=${encodeURIComponent(id)}`;
}

/** 사람 상세 주소입니다. 창은 뒤에 `&assign=`을 붙여 엽니다. */
export function adminUserPath(id: string): string {
  return `/admin?user=${encodeURIComponent(id)}`;
}
