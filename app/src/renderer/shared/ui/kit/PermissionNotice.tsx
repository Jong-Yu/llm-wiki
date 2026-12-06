import type { JSX } from 'react';
import { LockIcon } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from './Alert';

export type PermissionNoticeProps = {
  /** 막힌 행동(예: 편집) */
  what: string;
  who?: string;
};

/** 권한 없음 — 화면 맨 위 한 상자. 입력은 흐리게 두지 않고 잠급니다. */
export function PermissionNotice({
  what,
  who = '작업 공간 관리자',
}: PermissionNoticeProps): JSX.Element {
  return (
    <Alert data-slot="permission-notice" role="status" className="bg-muted/60">
      <LockIcon />
      <AlertTitle>{what} 권한이 없습니다</AlertTitle>
      <AlertDescription>
        읽기만 할 수 있습니다 · 권한은 {who}에게
      </AlertDescription>
    </Alert>
  );
}
