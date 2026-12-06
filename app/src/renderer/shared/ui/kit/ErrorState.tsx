import type { ElementType, JSX, ReactNode } from 'react';
import {
  RefreshCwIcon,
  ServerCrashIcon,
  TriangleAlertIcon,
} from 'lucide-react';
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

export type AppErrorProps = {
  title: string;
  /** 접어 두는 기술 정보(서버 오류 원문 등) */
  detail: string;
  onRetry?: () => void;
  onReport?: () => void;
};

/** 서버 오류 원문 대신 사람 말과 접힌 기술 정보를 보여 줍니다. */
export function AppError({
  title,
  detail,
  onRetry,
  onReport,
}: AppErrorProps): JSX.Element {
  return (
    <ErrorState
      icon={ServerCrashIcon}
      title={title}
      onRetry={onRetry}
      description={
        <>
          앱 안에서 요청을 처리하지 못했습니다. 잠시 뒤 다시 시도하고, 계속되면
          오류 보고로 알려 주세요.
          <details className="mt-2 text-left">
            <summary className="cursor-pointer text-xs">기술 정보</summary>
            <code className="mt-1 block rounded-sm bg-muted p-2 text-xs break-all">
              {detail}
            </code>
          </details>
        </>
      }
      secondary={
        onReport ? (
          <Button variant="outline" onClick={onReport}>
            오류 보고
          </Button>
        ) : null
      }
    />
  );
}
