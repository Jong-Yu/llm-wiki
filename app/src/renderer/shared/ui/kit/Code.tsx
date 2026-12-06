import type { ComponentProps, JSX } from 'react';
import { cn } from '../../lib/cn';

/** 글 안의 짧은 코드 — 경로·빈칸 이름·명령 */
export function Code({
  className,
  ...props
}: ComponentProps<'code'>): JSX.Element {
  return (
    <code
      data-slot="code"
      className={cn('rounded-sm bg-muted px-1 font-mono text-xs', className)}
      {...props}
    />
  );
}
