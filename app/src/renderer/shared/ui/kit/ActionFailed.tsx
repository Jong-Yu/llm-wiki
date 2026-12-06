import type { JSX, ReactNode } from 'react';
import { RefreshCwIcon, TriangleAlertIcon } from 'lucide-react';
import { Alert, AlertActions, AlertDescription, AlertTitle } from './Alert';
import { Button } from './Button';

export type ActionFailedProps = {
  title: string;
  description: ReactNode;
  onRetry?: () => void;
  retryLabel?: string;
  secondary?: ReactNode;
};

/** 저장·생성 실패 — 입력은 남겨 두고 같은 자리에서 다시 시도합니다. */
export function ActionFailed({
  title,
  description,
  onRetry,
  retryLabel = '다시 시도',
  secondary,
}: ActionFailedProps): JSX.Element {
  return (
    <Alert data-slot="action-failed" variant="destructive">
      <TriangleAlertIcon />
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>{description}</AlertDescription>
      {onRetry || secondary ? (
        <AlertActions>
          {onRetry ? (
            <Button size="sm" variant="outline" onClick={onRetry}>
              <RefreshCwIcon />
              {retryLabel}
            </Button>
          ) : null}
          {secondary}
        </AlertActions>
      ) : null}
    </Alert>
  );
}
