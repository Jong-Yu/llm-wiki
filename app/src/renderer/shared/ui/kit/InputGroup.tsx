import type { ComponentProps, ElementType, JSX, ReactNode } from 'react';
import { cn } from '../../lib/cn';

export type InputGroupProps = ComponentProps<'input'> & {
  /** 입력칸 앞에 놓을 아이콘(lucide 아이콘 등) */
  icon?: ElementType<{ className?: string }>;
  /** 입력칸 뒤에 놓을 단추 등 */
  trailing?: ReactNode;
  /** 바깥 테두리 상자의 class */
  containerClassName?: string;
};

/** 입력 묶음 — 앞 아이콘·입력·뒤 단추를 한 테두리 안에 둡니다. 테두리 · 글자 크기는 시안 Input(border-input/60 · text-base)과 같습니다. */
export function InputGroup({
  icon: LeadingIcon,
  trailing,
  containerClassName,
  className,
  ...props
}: InputGroupProps): JSX.Element {
  return (
    <div
      data-slot="input-group"
      className={cn(
        'flex h-9 items-center gap-2 rounded-md border border-input/60 bg-background px-3 shadow-sm focus-within:ring-2 focus-within:ring-ring/40',
        containerClassName,
      )}
    >
      {LeadingIcon ? (
        <LeadingIcon className="size-4 shrink-0 text-muted-foreground" />
      ) : null}
      <input
        data-slot="input-group-input"
        className={cn(
          'h-full min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted-foreground',
          className,
        )}
        {...props}
      />
      {trailing}
    </div>
  );
}
