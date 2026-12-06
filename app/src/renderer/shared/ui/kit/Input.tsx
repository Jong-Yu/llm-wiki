import type { ComponentProps, JSX } from 'react';
import { cn } from '../../lib/cn';

/** 시안 B-04 입력칸 */
export function Input({
  className,
  type,
  ...props
}: ComponentProps<'input'>): JSX.Element {
  return (
    <input
      data-slot="input"
      type={type}
      className={cn(
        'focus-ring flex h-9 w-full min-w-0 rounded-md border border-input/60 bg-background px-3 text-base shadow-sm transition-colors placeholder:text-muted-foreground file:border-0 file:bg-transparent file:text-sm file:font-medium disabled:cursor-not-allowed disabled:opacity-50 aria-[invalid=true]:border-destructive',
        className,
      )}
      {...props}
    />
  );
}
