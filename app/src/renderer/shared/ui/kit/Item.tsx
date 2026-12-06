import type { ComponentProps, JSX } from 'react';
import { cn } from '../../lib/cn';

/** 시안 M-09 누르는 목록 행 — 아이콘·제목·보조 줄·오른쪽 행동 */
export function ItemGroup({
  className,
  ...props
}: ComponentProps<'div'>): JSX.Element {
  return (
    <div
      data-slot="item-group"
      role="list"
      className={cn('flex flex-col divide-y rounded-lg border', className)}
      {...props}
    />
  );
}

export type ItemProps = ComponentProps<'div'> & { selected?: boolean };

export function Item({
  className,
  selected = false,
  ...props
}: ItemProps): JSX.Element {
  return (
    <div
      data-slot="item"
      role="listitem"
      data-selected={selected || undefined}
      className={cn(
        'flex items-center gap-3 px-4 py-3 transition-colors hover:bg-muted/50 data-[selected]:bg-primary-soft/60',
        className,
      )}
      {...props}
    />
  );
}

export function ItemMedia({
  className,
  ...props
}: ComponentProps<'div'>): JSX.Element {
  return (
    <div
      data-slot="item-media"
      className={cn(
        'flex size-8 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground [&_svg]:size-4',
        className,
      )}
      {...props}
    />
  );
}

export function ItemContent({
  className,
  ...props
}: ComponentProps<'div'>): JSX.Element {
  return (
    <div
      data-slot="item-content"
      className={cn('grid min-w-0 flex-1 gap-0.5', className)}
      {...props}
    />
  );
}

export function ItemTitle({
  className,
  ...props
}: ComponentProps<'div'>): JSX.Element {
  return (
    <div
      data-slot="item-title"
      className={cn('truncate text-base font-medium', className)}
      {...props}
    />
  );
}

export function ItemDescription({
  className,
  ...props
}: ComponentProps<'div'>): JSX.Element {
  return (
    <div
      data-slot="item-description"
      className={cn('truncate text-sm text-muted-foreground', className)}
      {...props}
    />
  );
}

export function ItemActions({
  className,
  ...props
}: ComponentProps<'div'>): JSX.Element {
  return (
    <div
      data-slot="item-actions"
      className={cn('ml-auto flex shrink-0 items-center gap-2', className)}
      {...props}
    />
  );
}
