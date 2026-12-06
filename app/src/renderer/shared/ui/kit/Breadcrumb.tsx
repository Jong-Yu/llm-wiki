import type { ComponentProps, JSX } from 'react';
import { ChevronRightIcon } from 'lucide-react';
import { Slot } from 'radix-ui';
import { cn } from '../../lib/cn';

/** 시안 M-13 위치 표시 */
export function Breadcrumb(props: ComponentProps<'nav'>): JSX.Element {
  return <nav data-slot="breadcrumb" aria-label="위치" {...props} />;
}

export function BreadcrumbList({
  className,
  ...props
}: ComponentProps<'ol'>): JSX.Element {
  return (
    <ol
      data-slot="breadcrumb-list"
      className={cn(
        'flex flex-wrap items-center gap-2 text-base text-muted-foreground',
        className,
      )}
      {...props}
    />
  );
}

export function BreadcrumbItem({
  className,
  ...props
}: ComponentProps<'li'>): JSX.Element {
  return (
    <li
      data-slot="breadcrumb-item"
      className={cn('inline-flex items-center gap-2', className)}
      {...props}
    />
  );
}

export type BreadcrumbLinkProps = ComponentProps<'a'> & {
  /** 라우터 링크 같은 자식 요소에 모양만 입힙니다. */
  asChild?: boolean;
};

export function BreadcrumbLink({
  className,
  asChild = false,
  ...props
}: BreadcrumbLinkProps): JSX.Element {
  const classes = cn(
    'focus-ring rounded-sm transition-colors hover:text-foreground',
    className,
  );
  if (asChild)
    return (
      <Slot.Root data-slot="breadcrumb-link" className={classes} {...props} />
    );
  return <a data-slot="breadcrumb-link" className={classes} {...props} />;
}

export function BreadcrumbPage({
  className,
  ...props
}: ComponentProps<'span'>): JSX.Element {
  return (
    <span
      data-slot="breadcrumb-page"
      aria-current="page"
      className={cn('font-medium text-foreground', className)}
      {...props}
    />
  );
}

export function BreadcrumbSeparator(): JSX.Element {
  return (
    <li data-slot="breadcrumb-separator" role="presentation" aria-hidden="true">
      <ChevronRightIcon className="size-3.5" />
    </li>
  );
}
