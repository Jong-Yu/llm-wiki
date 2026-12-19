import type { ComponentProps, JSX } from 'react';
import { cn } from '@renderer/shared/lib/cn';

/** 시안 AI Elements Trace — 생각·도구·단계가 같은 한 줄 모양을 씁니다. */
export function Trace({
  className,
  ...props
}: ComponentProps<'div'>): JSX.Element {
  return (
    <div
      data-slot="trace"
      className={cn('flex w-full min-w-0 flex-col gap-1 text-sm', className)}
      {...props}
    />
  );
}

export function TraceLine({
  className,
  status,
  ...props
}: ComponentProps<'span'> & {
  status?: 'running' | 'error' | 'pending';
}): JSX.Element {
  return (
    <span
      data-slot="trace-line"
      data-status={status}
      className={cn(
        'group/line flex w-fit max-w-full min-w-0 items-center gap-2 text-muted-foreground transition-colors data-[status=error]:text-destructive data-[status=pending]:opacity-60',
        className,
      )}
      {...props}
    />
  );
}

export function TraceIcon({
  className,
  ...props
}: ComponentProps<'span'>): JSX.Element {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'flex size-4 shrink-0 items-center justify-center [&_svg]:size-4',
        className,
      )}
      {...props}
    />
  );
}

export function TraceTitle({
  className,
  ...props
}: ComponentProps<'span'>): JSX.Element {
  return (
    <span
      data-slot="trace-title"
      className={cn(
        'min-w-0 truncate group-data-[status=running]/line:shimmer',
        className,
      )}
      {...props}
    />
  );
}
