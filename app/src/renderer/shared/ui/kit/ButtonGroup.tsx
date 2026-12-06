import type { ComponentProps, JSX } from 'react';
import { cn } from '../../lib/cn';

/** 단추 묶음 — 붙어 있는 단추들(떠 있는 도구 줄·둘 중 하나 행동) */
export function ButtonGroup({
  className,
  role = 'group',
  ...props
}: ComponentProps<'div'>): JSX.Element {
  return (
    <div
      data-slot="button-group"
      role={role}
      className={cn(
        'inline-flex items-center gap-1 rounded-lg border bg-popover p-1 shadow-sm [&>button]:h-7',
        className,
      )}
      {...props}
    />
  );
}
