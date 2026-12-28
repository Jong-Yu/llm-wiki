import type { SetStateAction } from 'react';
import type { RegistrationUnit } from '../model/registrationUnits';
import type { NotificationDetail } from '../model/notificationView';
import type { JSX } from 'react';
import {
  Alert,
  AlertTitle,
  AlertDescription,
  AlertActions,
  Button,
} from '@renderer/shared/ui/kit';
import { TriangleAlertIcon, InfoIcon, RefreshCwIcon } from 'lucide-react';
import { Link } from 'react-router';
import { LineComparison } from '@renderer/shared/ui/LineComparison';
import { contentText } from '../model/notificationView';

import type { Dispatch } from 'react';
import type { Phase } from '../model/useNotificationWorkflow';
import type { WorkflowModel } from '../model/useNotificationWorkflow';

type RegistrationAlertsProps = {
  /** 다른 변경과 겹친 구간입니다. 겹치지 않았으면 없습니다. */
  conflictUnit: RegistrationUnit | undefined;
  error: string | null;
  canRewrite: boolean;
  compareConflict: boolean;
  setCompareConflict: Dispatch<SetStateAction<boolean>>;
  displayedContent: (unit: RegistrationUnit) => string;
  setInputError: Dispatch<SetStateAction<string | null>>;
  scope: {
    userId: string;
    tenant: string;
    profileId: string;
    policyRevision: string;
    accessRevision?: string | undefined;
  } & { connectionId: string } & { canPrepare: boolean };
  confirming: boolean;
  phase: Phase;
  model: WorkflowModel;
  detail: NotificationDetail;
};

/** 다른 변경과의 충돌, 권한 없음, 저장 확인 중을 알리고 최신 내용과 비교합니다. */
export function RegistrationAlerts({
  conflictUnit,
  error,
  canRewrite,
  compareConflict,
  setCompareConflict,
  displayedContent,
  setInputError,
  scope,
  confirming,
  phase,
  model,
  detail,
}: RegistrationAlertsProps): JSX.Element {
  return (
    <div className="max-h-[40%] shrink-0 overflow-auto px-4 py-3">
      {conflictUnit ? (
        <Alert variant="destructive">
          <TriangleAlertIcon />
          <AlertTitle>다른 변경이 먼저 등록할 내용을 수정했습니다</AlertTitle>
          <AlertDescription>
            {error ?? '편집 중 다른 변경이 저장되었습니다.'} 내 입력은 그대로
            남아 있습니다.
            {canRewrite && (
              <p>
                다시 작성하면 이 문서의 모든 구간 초안을 이 기기에서 지우고 최신
                내용을 엽니다. 필요한 입력은 먼저 복사해 주세요.
              </p>
            )}
          </AlertDescription>
          <AlertActions>
            <Button
              size="sm"
              aria-expanded={compareConflict}
              onClick={(): void => setCompareConflict(!compareConflict)}
            >
              {compareConflict ? '비교 닫기' : '최신 내용과 비교'}
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={(): void => {
                void navigator.clipboard
                  .writeText(displayedContent(conflictUnit))
                  .catch((): void =>
                    setInputError(
                      '입력을 복사하지 못했습니다. 등록할 내용을 직접 복사해 주세요.',
                    ),
                  );
              }}
            >
              내 입력 복사
            </Button>
          </AlertActions>
        </Alert>
      ) : !scope.canPrepare ? (
        <Alert>
          <InfoIcon />
          <AlertTitle>등록할 내용 수정 권한이 없습니다</AlertTitle>
          <AlertDescription>
            읽기만 할 수 있습니다. 설정에서 권한을 확인해 주세요.
          </AlertDescription>
          <AlertActions>
            <Button variant="outline" size="sm" asChild>
              <Link to="/settings">설정 열기</Link>
            </Button>
          </AlertActions>
        </Alert>
      ) : (
        <Alert variant="warning">
          <InfoIcon />
          <AlertTitle>
            {confirming
              ? '등록할 내용 저장 결과를 서버에서 확인하고 있습니다'
              : '등록할 내용의 저장 결과를 확인해야 합니다'}
          </AlertTitle>
          <AlertActions>
            <Button
              size="sm"
              disabled={!!phase}
              variant="outline"
              onClick={(): void => {
                void model.load();
              }}
            >
              <RefreshCwIcon
                className={confirming ? 'animate-spin' : undefined}
              />
              {confirming ? '확인하는 중' : '결과 다시 확인'}
            </Button>
          </AlertActions>
        </Alert>
      )}
      {compareConflict && conflictUnit && (
        <LineComparison
          key={conflictUnit.key}
          left={contentText(detail, conflictUnit) ?? ''}
          right={displayedContent(conflictUnit)}
          leftTitle="최신 내용"
          rightTitle="내 입력"
        />
      )}
    </div>
  );
}
