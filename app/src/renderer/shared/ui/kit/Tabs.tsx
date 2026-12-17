import type { ComponentProps, JSX } from 'react';
import { Tabs as TabsPrimitive } from 'radix-ui';
import { cn } from '../../lib/cn';

/** 시안 M-01 탭 — 화면 구간 전환은 밑줄형(line), 작은 묶음 전환은 알약형(pill) */
export function Tabs({
  className,
  ...props
}: ComponentProps<typeof TabsPrimitive.Root>): JSX.Element {
  return (
    <TabsPrimitive.Root data-slot="tabs" className={className} {...props} />
  );
}

export type TabsListProps = ComponentProps<typeof TabsPrimitive.List> & {
  variant?: 'line' | 'pill';
};

export function TabsList({
  className,
  variant = 'line',
  ...props
}: TabsListProps): JSX.Element {
  return (
    <TabsPrimitive.List
      data-slot="tabs-list"
      data-variant={variant}
      className={cn(
        'group/tabs',
        variant === 'line'
          ? 'flex h-10 items-end gap-4 border-b'
          : 'inline-flex h-9 items-center gap-1 rounded-lg bg-muted p-1',
        className,
      )}
      {...props}
    />
  );
}

export function TabsTrigger({
  className,
  ...props
}: ComponentProps<typeof TabsPrimitive.Trigger>): JSX.Element {
  return (
    <TabsPrimitive.Trigger
      data-slot="tabs-trigger"
      className={cn(
        'focus-ring inline-flex items-center justify-center gap-2 whitespace-nowrap text-base font-medium text-muted-foreground transition-colors hover:text-foreground disabled:pointer-events-none disabled:opacity-50 data-[state=active]:text-foreground [&_svg]:size-4',
        'group-data-[variant=line]/tabs:-mb-px group-data-[variant=line]/tabs:h-10 group-data-[variant=line]/tabs:border-b-2 group-data-[variant=line]/tabs:border-transparent group-data-[variant=line]/tabs:px-1 group-data-[variant=line]/tabs:data-[state=active]:border-primary',
        'group-data-[variant=pill]/tabs:h-7 group-data-[variant=pill]/tabs:rounded-md group-data-[variant=pill]/tabs:px-3 group-data-[variant=pill]/tabs:text-sm group-data-[variant=pill]/tabs:data-[state=active]:bg-background group-data-[variant=pill]/tabs:data-[state=active]:shadow-sm',
        className,
      )}
      {...props}
    />
  );
}

export function TabsContent({
  className,
  ...props
}: ComponentProps<typeof TabsPrimitive.Content>): JSX.Element {
  return (
    <TabsPrimitive.Content
      data-slot="tabs-content"
      // 화면 쪽 grid·flex 클래스가 HTML hidden을 이기지 않도록 닫힌 탭은 숨깁니다.
      className={cn('focus-ring mt-6 data-[state=inactive]:hidden', className)}
      {...props}
    />
  );
}
