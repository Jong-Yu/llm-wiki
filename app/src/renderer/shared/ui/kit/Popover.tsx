import type { ComponentProps, JSX } from 'react';
import { Popover as PopoverPrimitive } from 'radix-ui';
import { cn } from '../../lib/cn';
import { usePortalContainer } from './portal';

/** 시안 M-17 팝오버 — 문서 정보·버전 목록·위치 선택 */
export function Popover(
  props: ComponentProps<typeof PopoverPrimitive.Root>,
): JSX.Element {
  return <PopoverPrimitive.Root data-slot="popover" {...props} />;
}

export const PopoverTrigger = PopoverPrimitive.Trigger;
export const PopoverAnchor = PopoverPrimitive.Anchor;
export const PopoverClose = PopoverPrimitive.Close;

export type PopoverContentProps = ComponentProps<
  typeof PopoverPrimitive.Content
> & {
  container?: HTMLElement | null;
};

export function PopoverContent({
  className,
  align = 'start',
  sideOffset = 4,
  container,
  ...props
}: PopoverContentProps): JSX.Element {
  return (
    <PopoverPrimitive.Portal container={usePortalContainer(container)}>
      <PopoverPrimitive.Content
        data-slot="popover-content"
        align={align}
        sideOffset={sideOffset}
        className={cn(
          'z-50 w-80 rounded-lg border bg-popover p-4 text-popover-foreground shadow-md outline-none data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 data-[state=closed]:animate-out data-[state=closed]:fade-out-0',
          className,
        )}
        {...props}
      />
    </PopoverPrimitive.Portal>
  );
}
