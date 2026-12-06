import type { ComponentProps, JSX } from 'react';
import { cn } from '../../lib/cn';

/** 시안 B-18 제목 글자 — 화면마다 정하던 h1~h4 크기를 4단계로. H1은 화면 이동 뒤 초점을 받습니다. */
export function H1({
  className,
  tabIndex = -1,
  ...props
}: ComponentProps<'h1'>): JSX.Element {
  return (
    <h1
      data-slot="h1"
      tabIndex={tabIndex}
      className={cn('text-2xl font-semibold tracking-tight', className)}
      {...props}
    />
  );
}

export function H2({ className, ...props }: ComponentProps<'h2'>): JSX.Element {
  return (
    <h2
      data-slot="h2"
      className={cn('text-xl font-semibold', className)}
      {...props}
    />
  );
}

export function H3({ className, ...props }: ComponentProps<'h3'>): JSX.Element {
  return (
    <h3
      data-slot="h3"
      className={cn('text-md font-semibold', className)}
      {...props}
    />
  );
}

export function H4({ className, ...props }: ComponentProps<'h4'>): JSX.Element {
  return (
    <h4
      data-slot="h4"
      className={cn('text-base font-semibold', className)}
      {...props}
    />
  );
}

export function Muted({
  className,
  ...props
}: ComponentProps<'p'>): JSX.Element {
  return (
    <p
      data-slot="muted"
      className={cn('text-sm text-muted-foreground', className)}
      {...props}
    />
  );
}
