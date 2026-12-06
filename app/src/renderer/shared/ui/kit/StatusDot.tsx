import type { JSX, ReactNode } from 'react';
import { cn } from '../../lib/cn';

export type StatusDotTone =
  | 'success'
  | 'warning'
  | 'destructive'
  | 'info'
  | 'primary'
  | 'neutral';

const toneClass: Record<StatusDotTone, string> = {
  success: 'bg-success',
  warning: 'bg-warning',
  destructive: 'bg-destructive',
  info: 'bg-info',
  primary: 'bg-primary',
  neutral: 'bg-muted-foreground/50',
};

export type StatusDotProps = {
  tone?: StatusDotTone;
  /** 진행 중인 상태는 깜박입니다. */
  pulse?: boolean;
  label?: ReactNode;
  className?: string;
};

/** 상태 점 — 색과 글자를 함께 보여 줍니다(AI 상태·대화 상태·저장 안 함). */
export function StatusDot({
  tone = 'neutral',
  pulse = false,
  label,
  className,
}: StatusDotProps): JSX.Element {
  return (
    <span
      data-slot="status-dot"
      className={cn('inline-flex items-center gap-2 text-sm', className)}
    >
      <span
        aria-hidden="true"
        className={cn(
          'size-2 shrink-0 rounded-full',
          toneClass[tone],
          pulse && 'animate-pulse',
        )}
      />
      {label}
    </span>
  );
}
