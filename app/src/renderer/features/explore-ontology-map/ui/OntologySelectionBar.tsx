import { useEffect, useId, useRef } from 'react';
import type { JSX } from 'react';
import { X } from 'lucide-react';
import type { OntologyMapConcept } from '@contracts/ontologyExploration.contract';
import { documentDisplayName } from '@renderer/domains/documents';
import { cn } from '@renderer/shared/lib/cn';
import { conceptKey } from '../model/buildOntologyGraph';

type OntologySelectionBarProps = {
  concepts: OntologyMapConcept[];
  focusKey: string | null;
  onFocus: (key: string) => void;
  onRemove: (key: string) => void;
};

/** 지도 왼쪽 위 ‘중심’ 자리에 함께 보는 개념을 놓고 바로 중심을 바꾸거나 뺍니다(시안 OE-02). */
export function OntologySelectionBar({
  concepts,
  focusKey,
  onFocus,
  onRemove,
}: OntologySelectionBarProps): JSX.Element {
  const viewport = useRef<HTMLUListElement>(null);
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const labelId = useId();

  /** 현재 중심이 바뀐 경우만 그 개념을 띠 안에서 드러냅니다. */
  useEffect((): void => {
    if (!focusKey) return;
    buttons.current
      .get(focusKey)
      ?.parentElement?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [focusKey]);

  /** 뺀 개념 옆으로 키보드 초점을 옮겨 탐색을 이어 갑니다. */
  function removeConcept(key: string, index: number): void {
    const adjacent = concepts[index + 1] ?? concepts[index - 1];
    onRemove(key);
    if (!adjacent) return;
    const adjacentKey = conceptKey(adjacent.document, adjacent.entity_id);
    requestAnimationFrame((): void =>
      buttons.current.get(adjacentKey)?.focus(),
    );
  }

  return (
    <nav
      className="min-w-0 max-w-[min(520px,60vw)]"
      aria-label={`함께 보는 개념 ${concepts.length}개`}
    >
      <ul
        ref={viewport}
        className="m-0 flex list-none items-center gap-1 overflow-x-auto p-0 [scrollbar-width:none]"
      >
        {concepts.map(
          (concept: OntologyMapConcept, index: number): JSX.Element => {
            const key = conceptKey(concept.document, concept.entity_id);
            const current = key === focusKey;
            const documentName = documentDisplayName(concept.document);
            const sameDocumentName = concepts.some(
              (item: OntologyMapConcept): boolean =>
                item.document !== concept.document &&
                item.name === concept.name &&
                documentDisplayName(item.document) === documentName,
            );
            const sourceLabel = sameDocumentName
              ? concept.document
              : documentName;
            const documentId = `${labelId}-${index}`;
            return (
              <li
                key={key}
                className={cn(
                  'flex shrink-0 items-center rounded-md',
                  concepts.length > 1 && 'border',
                  concepts.length > 1 &&
                    current &&
                    'border-primary/50 bg-primary-soft',
                )}
              >
                <button
                  data-slot="map-control"
                  type="button"
                  className={cn(
                    'max-w-48 truncate rounded-sm px-1.5 py-0.5 text-left hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                    current ? 'font-medium' : 'text-muted-foreground',
                  )}
                  ref={(element: HTMLButtonElement | null): void => {
                    if (element) buttons.current.set(key, element);
                    else buttons.current.delete(key);
                  }}
                  aria-current={current ? 'true' : undefined}
                  aria-label={`${concept.name} 지도 중심으로 이동`}
                  aria-describedby={documentId}
                  onClick={(): void => onFocus(key)}
                  title={`${concept.name} · ${sourceLabel}`}
                >
                  {concept.name}
                  <span id={documentId} className="sr-only">
                    {sourceLabel}
                  </span>
                </button>
                {/* 하나만 볼 때는 막대 끝 ×(중심 풀기)만 둡니다(시안 OE-02). */}
                {concepts.length > 1 && (
                  <button
                    data-slot="map-control"
                    type="button"
                    className="flex size-6 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    aria-label={`${concept.name} 함께 보기에서 빼기`}
                    aria-describedby={documentId}
                    title={`${concept.name} 함께 보기에서 빼기`}
                    onClick={(): void => removeConcept(key, index)}
                  >
                    <X className="size-3.5" aria-hidden="true" />
                  </button>
                )}
              </li>
            );
          },
        )}
      </ul>
    </nav>
  );
}
