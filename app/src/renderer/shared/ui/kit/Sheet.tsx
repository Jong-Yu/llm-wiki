import type { ComponentProps, JSX } from 'react';
import { XIcon } from 'lucide-react';
import { Dialog as SheetPrimitive } from 'radix-ui';
import { cn } from '../../lib/cn';
import { usePortalContainer } from './portal';

/** 옆에서 나오는 패널 — 근거 패널·대화 목록·좁은 배치의 메뉴 */
export function Sheet(
  props: ComponentProps<typeof SheetPrimitive.Root>,
): JSX.Element {
  return <SheetPrimitive.Root data-slot="sheet" {...props} />;
}

export const SheetTrigger = SheetPrimitive.Trigger;
export const SheetClose = SheetPrimitive.Close;

export type SheetContentProps = ComponentProps<
  typeof SheetPrimitive.Content
> & {
  side?: 'left' | 'right';
  container?: HTMLElement | null;
};

export function SheetContent({
  className,
  children,
  side = 'right',
  container,
  ...props
}: SheetContentProps): JSX.Element {
  return (
    <SheetPrimitive.Portal container={usePortalContainer(container)}>
      <SheetPrimitive.Overlay
        data-slot="sheet-overlay"
        className="fixed inset-0 z-40 bg-black/30 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=closed]:animate-out data-[state=closed]:fade-out-0"
      />
      <SheetPrimitive.Content
        data-slot="sheet-content"
        className={cn(
          'fixed inset-y-0 z-50 flex w-96 max-w-[90%] flex-col gap-4 bg-background p-6 text-foreground shadow-lg data-[state=open]:animate-in data-[state=open]:duration-200 data-[state=closed]:animate-out',
          side === 'right'
            ? 'right-0 border-l data-[state=open]:slide-in-from-right data-[state=closed]:slide-out-to-right'
            : 'left-0 border-r data-[state=open]:slide-in-from-left data-[state=closed]:slide-out-to-left',
          className,
        )}
        {...props}
      >
        {children}
        <SheetPrimitive.Close
          data-slot="sheet-close"
          className="focus-ring absolute top-4 right-4 rounded-sm text-muted-foreground hover:text-foreground"
        >
          <XIcon className="size-4" />
          <span className="sr-only">닫기</span>
        </SheetPrimitive.Close>
      </SheetPrimitive.Content>
    </SheetPrimitive.Portal>
  );
}

export function SheetHeader({
  className,
  ...props
}: ComponentProps<'div'>): JSX.Element {
  return (
    <div
      data-slot="sheet-header"
      className={cn('grid gap-1 pr-6', className)}
      {...props}
    />
  );
}

export function SheetTitle({
  className,
  ...props
}: ComponentProps<typeof SheetPrimitive.Title>): JSX.Element {
  return (
    <SheetPrimitive.Title
      data-slot="sheet-title"
      className={cn('text-md font-semibold', className)}
      {...props}
    />
  );
}

export function SheetDescription({
  className,
  ...props
}: ComponentProps<typeof SheetPrimitive.Description>): JSX.Element {
  return (
    <SheetPrimitive.Description
      data-slot="sheet-description"
      className={cn('text-sm text-muted-foreground', className)}
      {...props}
    />
  );
}
