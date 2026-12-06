import type { ComponentProps, JSX } from 'react';
import { cn } from '../../lib/cn';

/** 시안 B-05 여러 줄 입력칸 */
export function Textarea({
  className,
  ...props
}: ComponentProps<'textarea'>): JSX.Element {
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        'focus-ring flex min-h-20 w-full rounded-md border border-input/60 bg-background px-3 py-2 text-base shadow-sm placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50 aria-[invalid=true]:border-destructive',
        className,
      )}
      {...props}
    />
  );
}
