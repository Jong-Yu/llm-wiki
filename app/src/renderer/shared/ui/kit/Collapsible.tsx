import type { ComponentProps, JSX } from 'react';
import { Collapsible as CollapsiblePrimitive } from 'radix-ui';

/** 시안 M-07 접기·펼치기 — <details> 대신 */
export function Collapsible(
  props: ComponentProps<typeof CollapsiblePrimitive.Root>,
): JSX.Element {
  return <CollapsiblePrimitive.Root data-slot="collapsible" {...props} />;
}

export function CollapsibleTrigger(
  props: ComponentProps<typeof CollapsiblePrimitive.Trigger>,
): JSX.Element {
  return (
    <CollapsiblePrimitive.Trigger data-slot="collapsible-trigger" {...props} />
  );
}

export function CollapsibleContent(
  props: ComponentProps<typeof CollapsiblePrimitive.Content>,
): JSX.Element {
  return (
    <CollapsiblePrimitive.Content data-slot="collapsible-content" {...props} />
  );
}
