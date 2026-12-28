import type { LayoutNode } from '../model/buildOntologyLayout';
import type { MapConcept } from '../model/ontologyMap.types';
import type { KeyboardEvent, JSX } from 'react';
import type { LucideIcon } from 'lucide-react';
import { cn } from '@renderer/shared/lib/cn';
import { rectangleStyle } from '../model/ontologyMapStyle';
import { ontologyTermLabel } from '../model/ontologyLabels';
import { Network, FileText } from 'lucide-react';

import type { RefObject } from 'react';

type OntologyConceptCardProps = {
  node: LayoutNode;
  nodeElements: RefObject<Map<string, HTMLButtonElement>>;
  picked: boolean;
  dim: boolean;
  hoverNode: string | null;
  clickConcept: (concept: MapConcept) => void;
  doubleClickConcept: (concept: MapConcept) => void;
  keyConcept: (
    event: KeyboardEvent<HTMLButtonElement>,
    concept: MapConcept,
  ) => void;
  enterNode: (key: string) => void;
  leaveNode: () => void;
  color: string;
  TypeIcon: LucideIcon;
  attributeRows: (node: LayoutNode) => [string, string][];
  relationTotal: number;
  conceptDocuments: ReadonlyMap<string, number>;
};

/** 지도 위의 개념 카드 한 장입니다. 한 번 누르면 정보를, 두 번 누르면 중심 이동을 요청합니다. */
export function OntologyConceptCard({
  node,
  nodeElements,
  picked,
  dim,
  hoverNode,
  clickConcept,
  doubleClickConcept,
  keyConcept,
  enterNode,
  leaveNode,
  color,
  TypeIcon,
  attributeRows,
  relationTotal,
  conceptDocuments,
}: OntologyConceptCardProps): JSX.Element {
  return (
    <button
      key={node.key}
      ref={(element: HTMLButtonElement | null): void => {
        if (element) nodeElements.current.set(node.key, element);
        else nodeElements.current.delete(node.key);
      }}
      type="button"
      className={cn(
        'absolute flex flex-col overflow-hidden rounded-lg border bg-card p-0 text-left text-foreground shadow-sm transition-opacity focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        (node.topic || picked) &&
          'border-primary shadow-md ring-2 ring-primary/30',
        dim && 'opacity-30',
        !dim &&
          node.far &&
          !picked &&
          hoverNode !== node.key &&
          'opacity-60 hover:opacity-100 focus-visible:opacity-100',
      )}
      style={rectangleStyle(node)}
      aria-pressed={picked}
      data-topic={node.topic || undefined}
      data-distance={node.topic ? 0 : node.far ? 2 : 1}
      onClick={(): void => clickConcept(node.concept)}
      onDoubleClick={(): void => doubleClickConcept(node.concept)}
      onKeyDown={(event: KeyboardEvent<HTMLButtonElement>): void =>
        keyConcept(event, node.concept)
      }
      onMouseEnter={(): void => enterNode(node.key)}
      onMouseLeave={leaveNode}
      onFocus={(): void => enterNode(node.key)}
      onBlur={leaveNode}
      title={`${node.concept.entity.label} · ${node.concept.document}`}
    >
      <span
        className="flex h-7 shrink-0 items-center gap-2 px-3 text-xs font-medium"
        style={{
          color,
          backgroundColor: `color-mix(in srgb, ${color} 12%, transparent)`,
        }}
      >
        <TypeIcon className="size-3.5" aria-hidden="true" />
        <span className="truncate">
          {ontologyTermLabel(node.concept.entity.type)}
        </span>
      </span>
      <strong className="flex min-h-0 flex-1 items-center truncate px-3 font-semibold">
        <span className="truncate">{node.concept.entity.label}</span>
      </strong>
      {/* 시안 카드: 속성 이름 · 값 줄(카드 높이에 들어가는 만큼) */}
      {attributeRows(node).map(
        ([name, value]: [string, string], index: number): JSX.Element => (
          <span
            key={`${name}:${index}`}
            className="flex h-6 shrink-0 items-center justify-between gap-2 border-t px-3 text-xs"
          >
            <span className="truncate text-muted-foreground">{name}</span>
            <span className="truncate font-mono">{value}</span>
          </span>
        ),
      )}
      <span className="flex h-7 shrink-0 items-center gap-3 border-t bg-muted/30 px-3 text-xs text-muted-foreground">
        <span className="flex items-center gap-1">
          <Network className="size-3" aria-hidden="true" />
          관계 {relationTotal}
        </span>
        <span className="flex items-center gap-1">
          <FileText className="size-3" aria-hidden="true" />
          문서 {conceptDocuments.get(node.concept.entity.label) ?? 1}
        </span>
      </span>
    </button>
  );
}
