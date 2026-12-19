import type { ComponentProps, JSX } from 'react';
import { cva } from 'class-variance-authority';
import type { VariantProps } from 'class-variance-authority';
import { Toggle as TogglePrimitive } from 'radix-ui';
import { cn } from '../../lib/cn';

/** 눌림 상태가 있는 단추(필터 칩·보기 전환) */
export const toggleVariants = cva(
  'focus-ring inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-md text-sm font-medium transition-colors hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-50 data-[state=on]:bg-primary-soft data-[state=on]:text-primary [&_svg]:size-4 [&_svg]:shrink-0',
  {
    variants: {
      variant: {
        default: 'bg-transparent text-muted-foreground',
        outline:
          'border border-input/60 bg-background text-foreground shadow-sm data-[state=on]:border-primary/40',
        // 시안 보기 전환(지도 · 구조, 관계 방향): 테두리 상자 안 회색 눌림입니다.
        segmented:
          'h-auto rounded-sm px-2 py-1 font-normal text-foreground data-[state=on]:bg-accent data-[state=on]:font-medium data-[state=on]:text-foreground',
      },
      size: {
        default: 'h-9 px-3',
        sm: 'h-8 px-3',
        icon: 'size-9',
        'icon-sm': 'size-8',
      },
    },
    // 시안 분절 전환은 높이를 정하지 않고 px-2 py-1만 씁니다. 크기 값(h-8 px-3)이 덮지 않게 뒤에 다시 둡니다.
    compoundVariants: [{ variant: 'segmented', class: 'h-auto px-2 py-1' }],
    defaultVariants: { variant: 'default', size: 'default' },
  },
);

export type ToggleProps = ComponentProps<typeof TogglePrimitive.Root> &
  VariantProps<typeof toggleVariants>;

export function Toggle({
  className,
  variant,
  size,
  ...props
}: ToggleProps): JSX.Element {
  return (
    <TogglePrimitive.Root
      data-slot="toggle"
      className={cn(toggleVariants({ variant, size }), className)}
      {...props}
    />
  );
}
