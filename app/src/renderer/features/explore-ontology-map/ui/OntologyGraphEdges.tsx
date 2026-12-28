import type {
  OntologyLayout,
  LayoutNode,
  LayoutEdge,
} from '../model/buildOntologyLayout';
import type { MapEdge } from '../model/ontologyMap.types';
import type { JSX, ReactNode } from 'react';
import {
  origins,
  originStroke,
  originIcons,
  originChip,
  originLabels,
} from '../model/ontologyMapStyle';
import type { Origin } from '../model/ontologyMapStyle';
import { cn } from '@renderer/shared/lib/cn';

type OntologyGraphEdgesProps = {
  layout: OntologyLayout;
  marker: string;
  states: Map<string, { on: boolean; show: boolean }>;
  hoverEdge: string | null;
  selectedKey: string | null;
  enterEdge: (key: string) => void;
  leaveEdge: () => void;
  onSelectAssertion: (assertion: MapEdge) => void;
  renderConcept: (node: LayoutNode) => JSX.Element;
  edgePopover: ((edge: MapEdge) => ReactNode) | undefined;
};

/** 개념 사이의 관계선과 이름표, 고른 선 아래의 판단 칸을 그립니다. */
export function OntologyGraphEdges({
  layout,
  marker,
  states,
  hoverEdge,
  selectedKey,
  enterEdge,
  leaveEdge,
  onSelectAssertion,
  renderConcept,
  edgePopover,
}: OntologyGraphEdgesProps): JSX.Element {
  return (
    <>
      <svg
        className="pointer-events-none absolute inset-0 size-full overflow-visible"
        viewBox={`0 0 ${layout.width} ${layout.height}`}
      >
        <defs>
          {origins.map((origin: Origin): JSX.Element => (
            <marker
              key={origin}
              id={`${marker}-${origin}`}
              viewBox="0 0 10 10"
              refX="9"
              refY="5"
              markerWidth="7"
              markerHeight="7"
              orient="auto"
            >
              <path d="M0 0L10 5L0 10z" fill={originStroke[origin]} />
            </marker>
          ))}
        </defs>
        {layout.edges.map((edge: LayoutEdge): JSX.Element => {
          const state = states.get(edge.key);
          const on = state?.on ?? true;
          const strong = hoverEdge === edge.key || selectedKey === edge.key;
          return (
            <g key={edge.key}>
              <path
                d={edge.path}
                fill="none"
                stroke={originStroke[edge.assertion.origin]}
                strokeOpacity={on ? (edge.far ? 0.55 : 1) : 0.15}
                strokeWidth={strong ? 3 : 2}
                strokeDasharray={
                  edge.assertion.origin === 'candidate' ? '6 4' : undefined
                }
                markerEnd={`url(#${marker}-${edge.assertion.origin})`}
              />
              <path
                d={edge.path}
                fill="none"
                stroke="transparent"
                strokeWidth={14}
                className="pointer-events-auto cursor-pointer"
                data-hit="true"
                onMouseEnter={(): void => enterEdge(edge.key)}
                onMouseLeave={leaveEdge}
                onClick={(): void => onSelectAssertion(edge.assertion)}
              />
            </g>
          );
        })}
      </svg>
      {layout.nodes.map(renderConcept)}
      {layout.edges.map((edge: LayoutEdge): JSX.Element => {
        const state = states.get(edge.key);
        const show = state?.show ?? true;
        const selected = selectedKey === edge.key;
        const origin = edge.assertion.origin;
        const OriginIcon = originIcons[origin];
        return (
          <div
            key={edge.key}
            className={cn(
              'absolute -translate-x-1/2 -translate-y-1/2',
              selected ? 'z-20' : 'z-10',
              !show && 'invisible',
              state?.on === false && 'opacity-20',
            )}
            style={{
              left: edge.pill.x + edge.pill.width / 2,
              top: edge.pill.y + edge.pill.height / 2,
            }}
          >
            <button
              data-slot="edge-pill"
              type="button"
              className={cn(
                'flex max-w-40 items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-xs font-medium shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                originChip[origin],
                (selected || hoverEdge === edge.key) && 'ring-2 ring-ring/40',
              )}
              aria-pressed={selected}
              tabIndex={show ? 0 : -1}
              title={
                edge.assertion.description ??
                `${edge.assertion.label} · ${originLabels[origin]}`
              }
              aria-label={edge.assertion.description ?? edge.assertion.label}
              onClick={(): void => onSelectAssertion(edge.assertion)}
              onMouseEnter={(): void => enterEdge(edge.key)}
              onMouseLeave={leaveEdge}
            >
              <OriginIcon className="size-3 shrink-0" aria-hidden="true" />
              <span className="truncate">{edge.assertion.label}</span>
            </button>
            {selected && edgePopover && (
              <div className="absolute left-1/2 top-full z-30 mt-2 grid w-64 -translate-x-1/2 gap-2 rounded-lg border bg-popover p-3 text-sm text-popover-foreground shadow-lg">
                {edgePopover(edge.assertion)}
              </div>
            )}
          </div>
        );
      })}
    </>
  );
}
