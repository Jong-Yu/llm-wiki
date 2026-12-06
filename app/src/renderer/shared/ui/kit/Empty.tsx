import type { ComponentProps, JSX } from 'react';
import { cn } from '../../lib/cn';

/** 시안 M-04 빈 상태 — 가운데 아이콘·제목·설명·행동 */
export function Empty({
  className,
  ...props
}: ComponentProps<'div'>): JSX.Element {
  return (
    <div
      data-slot="empty"
      className={cn(
        'flex min-h-60 flex-col items-center justify-center gap-4 rounded-xl border border-dashed p-8 text-center',
        className,
      )}
      {...props}
    />
  );
}

export type EmptyMediaProps = ComponentProps<'div'> & {
  variant?: 'icon' | 'destructive';
};

export function EmptyMedia({
  className,
  variant = 'icon',
  ...props
}: EmptyMediaProps): JSX.Element {
  return (
    <div
      data-slot="empty-media"
      className={cn(
        'flex size-12 items-center justify-center rounded-xl [&_svg]:size-6',
        variant === 'destructive'
          ? 'bg-destructive-soft text-destructive'
          : 'bg-muted text-muted-foreground',
        className,
      )}
      {...props}
    />
  );
}

export function EmptyHeader({
  className,
  ...props
}: ComponentProps<'div'>): JSX.Element {
  return (
    <div
      data-slot="empty-header"
      className={cn('grid max-w-96 gap-1', className)}
      {...props}
    />
  );
}

export function EmptyTitle({
  className,
  ...props
}: ComponentProps<'h3'>): JSX.Element {
  return (
    <h3
      data-slot="empty-title"
      className={cn('text-md font-semibold', className)}
      {...props}
    />
  );
}

export function EmptyDescription({
  className,
  ...props
}: ComponentProps<'div'>): JSX.Element {
  return (
    <div
      data-slot="empty-description"
      className={cn('text-sm text-muted-foreground', className)}
      {...props}
    />
  );
}

export function EmptyContent({
  className,
  ...props
}: ComponentProps<'div'>): JSX.Element {
  return (
    <div
      data-slot="empty-content"
      className={cn(
        'flex flex-wrap items-center justify-center gap-2',
        className,
      )}
      {...props}
    />
  );
}
