import { createElement } from 'react';
import type { JSX } from 'react';
import { cn } from '@renderer/shared/lib/cn';
import { typeColor, typeIcon } from '../model/ontologyMapStyle';

type OntologyTypeLabelProps = {
  type: string;
  label: string;
  className?: string;
};

/** 개념 유형을 색·아이콘·이름으로 함께 보입니다. */
export function OntologyTypeLabel({
  type,
  label,
  className,
}: OntologyTypeLabelProps): JSX.Element {
  return (
    <span
      className={cn('flex items-center gap-2 text-xs font-medium', className)}
      style={{ color: typeColor(type) }}
    >
      {createElement(typeIcon(type), {
        'aria-hidden': true,
        className: 'size-3.5',
      })}
      {label}
    </span>
  );
}
