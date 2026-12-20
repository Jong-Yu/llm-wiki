import type { JSX } from 'react';
import { CircleQuestionMarkIcon, RefreshCwIcon } from 'lucide-react';
import { Alert, AlertActions, AlertDescription, AlertTitle } from './Alert';
import { Button } from './Button';
import { Spinner } from './Spinner';

export type SaveUnknownProps = {
  what?: string;
  actionLabel?: string;
  /** 서버에 결과를 묻는 중 */
  checking?: boolean;
  /** 끊긴 사정을 덧붙일 때(기본: 응답이 끊겼습니다.) */
  description?: string;
  /** 없으면 물어볼 길이 없는 경우라 단추를 두지 않습니다. */
  onCheck?: () => void;
};

/** 응답이 끊겨 저장 여부를 모를 때 — 같은 제목·말투·단추로 결과를 다시 묻습니다. */
export function SaveUnknown({
  what = '저장',
  actionLabel = '저장 결과 확인',
  checking = false,
  description = '응답이 끊겼습니다.',
  onCheck,
}: SaveUnknownProps): JSX.Element {
  return (
    <Alert data-slot="save-unknown" variant="warning">
      <CircleQuestionMarkIcon />
      <AlertTitle>
        {checking
          ? `${what} 결과를 서버에서 확인하고 있습니다`
          : `${what} 결과를 확인하지 못했습니다`}
      </AlertTitle>
      {checking ? null : <AlertDescription>{description}</AlertDescription>}
      {(onCheck || checking) && (
        <AlertActions>
          <Button
            size="sm"
            variant="outline"
            disabled={checking}
            onClick={onCheck}
          >
            {checking ? <Spinner /> : <RefreshCwIcon />}
            {checking ? '확인하는 중' : actionLabel}
          </Button>
        </AlertActions>
      )}
    </Alert>
  );
}
