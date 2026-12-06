import type { ComponentProps, JSX } from 'react';
import { GripVerticalIcon } from 'lucide-react';
import { Group, Panel, Separator } from 'react-resizable-panels';
import { cn } from '../../lib/cn';

/** 원본·등록할 내용 나란히 보기처럼 폭을 끌어 바꾸는 영역 */
export function ResizablePanelGroup({
  className,
  ...props
}: ComponentProps<typeof Group>): JSX.Element {
  return (
    <Group
      data-slot="resizable-panel-group"
      className={cn('flex size-full', className)}
      {...props}
    />
  );
}

export function ResizablePanel(
  props: ComponentProps<typeof Panel>,
): JSX.Element {
  return <Panel data-slot="resizable-panel" {...props} />;
}

export function ResizableHandle({
  className,
  ...props
}: ComponentProps<typeof Separator>): JSX.Element {
  return (
    <Separator
      data-slot="resizable-handle"
      className={cn(
        'focus-ring relative flex w-px items-center justify-center bg-border',
        className,
      )}
      {...props}
    >
      <div className="z-10 flex h-6 w-3 items-center justify-center rounded-sm border bg-border">
        <GripVerticalIcon className="size-3" />
      </div>
    </Separator>
  );
}
