import type { ComponentProps, JSX } from 'react';
import { cn } from '../../lib/cn';

/** 단축키 글자 */
export function Kbd({
  className,
  ...props
}: ComponentProps<'kbd'>): JSX.Element {
  return (
    <kbd
      data-slot="kbd"
      className={cn(
        'inline-flex h-5 min-w-5 items-center justify-center rounded-sm border bg-muted px-1 font-sans text-xs text-muted-foreground',
        className,
      )}
      {...props}
    />
  );
}
