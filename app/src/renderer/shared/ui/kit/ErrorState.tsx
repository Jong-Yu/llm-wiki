import type { ElementType, JSX, ReactNode } from 'react';
import { RefreshCwIcon, TriangleAlertIcon } from 'lucide-react';
import { cn } from '../../lib/cn';
import { Button } from './Button';
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from './Empty';

export type ErrorStateProps = {
  title: string;
  description?: ReactNode;
  /** 있으면 '새로고침' 단추를 보여 줍니다. */
  onRetry?: () => void;
  retryLabel?: string;
  /** 다시 시도 옆의 부가 행동 */
  secondary?: ReactNode;
  icon?: ElementType;
  className?: string;
};

/** 불러오기 실패 — 가운데 경고·제목·원인·[새로고침][부가 행동] */
export function ErrorState({
  title,
  description,
  onRetry,
  retryLabel = '새로고침',
  secondary,
  icon: Icon = TriangleAlertIcon,
  className,
}: ErrorStateProps): JSX.Element {
  return (
    <Empty
      data-slot="error-state"
      role="alert"
      className={cn(
        'border-solid border-destructive/20 bg-destructive-soft/40',
        className,
      )}
    >
      <EmptyMedia variant="destructive">
        <Icon />
      </EmptyMedia>
      <EmptyHeader>
        <EmptyTitle>{title}</EmptyTitle>
        {description ? (
          <EmptyDescription>{description}</EmptyDescription>
        ) : null}
      </EmptyHeader>
      {onRetry || secondary ? (
        <EmptyContent>
          {onRetry ? (
            <Button onClick={onRetry}>
              <RefreshCwIcon />
              {retryLabel}
            </Button>
          ) : null}
          {secondary}
        </EmptyContent>
      ) : null}
    </Empty>
  );
}
