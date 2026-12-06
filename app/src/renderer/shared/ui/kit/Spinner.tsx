import type { JSX } from 'react';
import { LoaderCircleIcon } from 'lucide-react';
import { cn } from '../../lib/cn';

export type SpinnerProps = { className?: string; label?: string };

/** 시안 B-15 회전 표시 */
export function Spinner({
  className,
  label = '진행 중',
}: SpinnerProps): JSX.Element {
  return (
    <LoaderCircleIcon
      data-slot="spinner"
      role="status"
      aria-label={label}
      className={cn('size-4 animate-spin text-muted-foreground', className)}
    />
  );
}
