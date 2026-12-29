import type { JSX, ReactNode } from 'react';
import { TriangleAlertIcon } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from './Alert';

type ActionFailedProps = {
  title: string;
  description: ReactNode;
};

/** 저장·생성 실패 — 입력은 남겨 두고 같은 자리에서 알립니다. */
export function ActionFailed({
  title,
  description,
}: ActionFailedProps): JSX.Element {
  return (
    <Alert data-slot="action-failed" variant="destructive">
      <TriangleAlertIcon />
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>{description}</AlertDescription>
    </Alert>
  );
}
