import type { ComponentProps, JSX } from 'react';
import { cn } from '../../lib/cn';

/** 시안 B-14 뼈대 */
export function Skeleton({
  className,
  ...props
}: ComponentProps<'div'>): JSX.Element {
  return (
    <div
      data-slot="skeleton"
      className={cn('animate-pulse rounded-md bg-muted', className)}
      {...props}
    />
  );
}
