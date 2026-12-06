import type { ComponentProps, JSX } from 'react';
import { HoverCard as HoverCardPrimitive } from 'radix-ui';
import { cn } from '../../lib/cn';
import { usePortalContainer } from './portal';

/** 올려 두면 뜨는 짧은 설명 카드 — 관계 이름·개념 미리보기 */
export function HoverCard(
  props: ComponentProps<typeof HoverCardPrimitive.Root>,
): JSX.Element {
  return <HoverCardPrimitive.Root data-slot="hover-card" {...props} />;
}

export const HoverCardTrigger = HoverCardPrimitive.Trigger;

export function HoverCardContent({
  className,
  align = 'start',
  sideOffset = 4,
  ...props
}: ComponentProps<typeof HoverCardPrimitive.Content>): JSX.Element {
  return (
    <HoverCardPrimitive.Portal container={usePortalContainer()}>
      <HoverCardPrimitive.Content
        data-slot="hover-card-content"
        align={align}
        sideOffset={sideOffset}
        className={cn(
          'z-50 w-64 rounded-lg border bg-popover p-4 text-popover-foreground shadow-md outline-none data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 data-[state=closed]:animate-out data-[state=closed]:fade-out-0',
          className,
        )}
        {...props}
      />
    </HoverCardPrimitive.Portal>
  );
}
