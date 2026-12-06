import type { JSX, ReactNode } from 'react';
import { TriangleAlertIcon } from 'lucide-react';
import { Alert, AlertActions, AlertDescription, AlertTitle } from './Alert';

export type ConflictNoticeProps = {
  who?: string;
  what?: string;
  /** 최신 내용과 비교·내 입력 복사 같은 행동 단추 */
  actions: ReactNode;
};

/** 다른 변경과 충돌 — 내 입력은 남기고 최신 내용과 비교한 뒤 저장하도록 안내합니다. */
export function ConflictNotice({
  who = '다른 사람이',
  what = '본문',
  actions,
}: ConflictNoticeProps): JSX.Element {
  return (
    <Alert data-slot="conflict-notice" variant="destructive">
      <TriangleAlertIcon />
      <AlertTitle>
        {who} 먼저 {what}을 수정했습니다
      </AlertTitle>
      <AlertDescription>
        내 입력은 그대로 남아 있습니다. 최신 내용과 비교한 뒤 저장하세요.
      </AlertDescription>
      <AlertActions>{actions}</AlertActions>
    </Alert>
  );
}
