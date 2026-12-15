import { createContext, useContext } from 'react';
import type { ComponentProps, JSX } from 'react';
import type { VariantProps } from 'class-variance-authority';
import { ToggleGroup as ToggleGroupPrimitive } from 'radix-ui';
import { cn } from '../../lib/cn';
import { toggleVariants } from './Toggle';

type ToggleStyle = VariantProps<typeof toggleVariants>;

const ToggleGroupStyle = createContext<ToggleStyle>({
  size: 'sm',
  variant: 'default',
});

export type ToggleGroupProps = ComponentProps<
  typeof ToggleGroupPrimitive.Root
> &
  ToggleStyle;

/** 시안 M-16 구간 선택 — aria-pressed 단추 묶음·필터 칩을 이 하나로 */
export function ToggleGroup({
  className,
  variant = 'default',
  size = 'sm',
  children,
  ...props
}: ToggleGroupProps): JSX.Element {
  return (
    <ToggleGroupPrimitive.Root
      data-slot="toggle-group"
      className={cn(
        'inline-flex items-center gap-1',
        variant === 'segmented' && 'gap-0 rounded-md border p-0.5',
        variant === 'outline' &&
          'gap-0 rounded-md shadow-sm [&>*]:rounded-none [&>*]:shadow-none [&>*:first-child]:rounded-l-md [&>*:last-child]:rounded-r-md [&>*:not(:first-child)]:-ml-px',
        className,
      )}
      {...props}
    >
      <ToggleGroupStyle value={{ variant, size }}>{children}</ToggleGroupStyle>
    </ToggleGroupPrimitive.Root>
  );
}

export type ToggleGroupItemProps = ComponentProps<
  typeof ToggleGroupPrimitive.Item
> &
  ToggleStyle;

export function ToggleGroupItem({
  className,
  variant,
  size,
  ...props
}: ToggleGroupItemProps): JSX.Element {
  const group = useContext(ToggleGroupStyle);
  return (
    <ToggleGroupPrimitive.Item
      data-slot="toggle-group-item"
      className={cn(
        toggleVariants({
          variant: variant ?? group.variant,
          size: size ?? group.size,
        }),
        className,
      )}
      {...props}
    />
  );
}
