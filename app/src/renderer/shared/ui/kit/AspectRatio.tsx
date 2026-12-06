import type { ComponentProps, JSX } from 'react';
import { cn } from '../../lib/cn';

export type AspectRatioProps = ComponentProps<'div'> & { ratio?: number };

/** 비율 틀 — 템플릿 첫 장·쪽 그림·화면 예시 */
export function AspectRatio({
  ratio = 4 / 3,
  className,
  style,
  ...props
}: AspectRatioProps): JSX.Element {
  return (
    <div
      data-slot="aspect-ratio"
      className={cn('relative w-full overflow-hidden', className)}
      style={{ ...style, aspectRatio: String(ratio) }}
      {...props}
    />
  );
}
