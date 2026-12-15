import type { ComponentProps, JSX } from 'react';
import { Toaster as Sonner } from 'sonner';

/** 저장 완료·복원 완료처럼 잠깐 알리면 되는 결과 */
export function Toaster(props: ComponentProps<typeof Sonner>): JSX.Element {
  return (
    <Sonner
      toastOptions={{
        classNames: {
          toast:
            'group rounded-lg! border! bg-popover! text-popover-foreground! shadow-md! font-sans!',
          description: 'text-muted-foreground!',
          actionButton:
            'bg-primary! text-primary-foreground! min-h-0! py-0! font-normal! leading-[22px]!',
        },
      }}
      {...props}
    />
  );
}
