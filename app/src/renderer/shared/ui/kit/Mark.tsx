import type { ComponentProps, JSX } from 'react';
import { cn } from '../../lib/cn';

export type MarkProps = ComponentProps<'mark'> & {
  tone?: 'primary' | 'warning' | 'success';
};

const toneClass: Record<NonNullable<MarkProps['tone']>, string> = {
  primary: 'bg-primary-soft text-foreground',
  warning: 'bg-warning-soft text-foreground',
  success: 'bg-success-soft text-foreground',
};

/** 칠한 글자 — 찾은 낱말·인용 문장·바뀐 값 */
export function Mark({
  tone = 'primary',
  className,
  ...props
}: MarkProps): JSX.Element {
  return (
    <mark
      data-slot="mark"
      className={cn('rounded-sm px-0.5', toneClass[tone], className)}
      {...props}
    />
  );
}
