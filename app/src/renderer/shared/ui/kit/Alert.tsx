import type { ComponentProps, JSX } from 'react';
import { cva } from 'class-variance-authority';
import type { VariantProps } from 'class-variance-authority';
import { cn } from '../../lib/cn';

/** 시안 M-02 안내 상자 · M-03 맨 글자 안내 — 한 부품 5변형 */
const alertVariants = cva(
  'relative grid w-full grid-cols-[0_1fr] items-start gap-y-1 rounded-lg border px-4 py-3 text-sm has-[>svg]:grid-cols-[16px_1fr] has-[>svg]:gap-x-3 [&>svg]:mt-0.5 [&>svg]:size-4',
  {
    variants: {
      variant: {
        default: 'bg-card text-card-foreground [&>svg]:text-muted-foreground',
        info: 'border-info/25 bg-info-soft text-foreground [&>svg]:text-info',
        success:
          'border-success/25 bg-success-soft text-foreground [&>svg]:text-success',
        warning:
          'border-warning/30 bg-warning-soft text-foreground [&>svg]:text-warning',
        destructive:
          'border-destructive/30 bg-destructive-soft text-foreground [&>svg]:text-destructive',
      },
    },
    defaultVariants: { variant: 'default' },
  },
);

export type AlertProps = ComponentProps<'div'> &
  VariantProps<typeof alertVariants>;

export function Alert({
  className,
  variant,
  role = 'alert',
  ...props
}: AlertProps): JSX.Element {
  return (
    <div
      data-slot="alert"
      role={role}
      className={cn(alertVariants({ variant }), className)}
      {...props}
    />
  );
}

export function AlertTitle({
  className,
  ...props
}: ComponentProps<'div'>): JSX.Element {
  return (
    <div
      data-slot="alert-title"
      className={cn('col-start-2 font-semibold leading-5', className)}
      {...props}
    />
  );
}

export function AlertDescription({
  className,
  ...props
}: ComponentProps<'div'>): JSX.Element {
  return (
    <div
      data-slot="alert-description"
      className={cn(
        'col-start-2 grid gap-1 text-sm text-muted-foreground [&_p]:leading-5',
        className,
      )}
      {...props}
    />
  );
}

export function AlertActions({
  className,
  ...props
}: ComponentProps<'div'>): JSX.Element {
  return (
    <div
      data-slot="alert-actions"
      className={cn('col-start-2 mt-2 flex flex-wrap gap-2', className)}
      {...props}
    />
  );
}
