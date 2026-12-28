import { useMemo } from 'react';
import type { JSX, ChangeEvent } from 'react';
import type { MapConcept } from '../model/ontologyMap.types';
import { ontologyTermLabel } from '../model/ontologyLabels';
import { documentDisplayName } from '@renderer/domains/documents';
import { Button as KitButton } from '@renderer/shared/ui/kit';
import styles from './OntologyMapWorkspace.module.scss';
import type { OntologyMapModel } from '../model/useOntologyMap';
import type { OntologyGraph } from '../model/ontologyMap.types';

type OntologyConceptIndexProps = {
  query: string;
  setQuery: (value: string) => void;
  hasNotices: boolean;
  workspaceNotices: JSX.Element | null;
  types: string[];
  concepts: MapConcept[];
  focus: MapConcept;
  relationPanelOpen: boolean;
  pickRelationConcept: (concept: MapConcept) => void;
  setIndexOpen: (value: boolean) => void;
  navigateTo: (
    values: Record<string, string | null>,
    replace?: boolean,
  ) => void;
  graph: OntologyGraph;
  model: OntologyMapModel;
};

/** 지도 왼쪽에서 개념을 종류별로 찾아 고릅니다. */
export function OntologyConceptIndex({
  query,
  setQuery,
  hasNotices,
  workspaceNotices,
  types,
  concepts,
  focus,
  relationPanelOpen,
  pickRelationConcept,
  setIndexOpen,
  navigateTo,
  graph,
  model,
}: OntologyConceptIndexProps): JSX.Element {
  const byType = new Map<string, MapConcept[]>();
  for (const concept of concepts) {
    const group = byType.get(concept.entity.type);
    if (group) group.push(concept);
    else byType.set(concept.entity.type, [concept]);
  }
  // 개념마다 관계 전체를 다시 세지 않도록 한 번에 셉니다. 자기 자신을 잇는 관계도 하나입니다.
  const degree = useMemo((): Map<string, number> => {
    const counts = new Map<string, number>();
    for (const { subject, object } of graph.assertions)
      for (const key of new Set([subject, object]))
        if (key !== null) counts.set(key, (counts.get(key) ?? 0) + 1);
    return counts;
  }, [graph.assertions]);
  return (
    <aside
      className={styles.explorer}
      id="ontology-concept-pane"
      aria-label="개념 탐색"
    >
      <div className={styles.search}>
        <label htmlFor="ontology-concept-search">개념 탐색</label>
        <input
          id="ontology-concept-search"
          type="search"
          placeholder="개념 이름 찾기"
          value={query}
          onChange={(event: ChangeEvent<HTMLInputElement>): void =>
            setQuery(event.target.value)
          }
        />
      </div>
      {hasNotices && (
        <div className={styles.mobileNotices}>{workspaceNotices}</div>
      )}
      <div className={styles.conceptScroll}>
        {types.map((type: string): JSX.Element => (
          <details key={type} open>
            <summary>
              {ontologyTermLabel(type)}
              <span>{byType.get(type)?.length ?? 0}</span>
            </summary>
            {(byType.get(type) ?? []).map(
              (concept: MapConcept): JSX.Element => (
                <button
                  type="button"
                  key={concept.key}
                  aria-current={concept.key === focus.key ? 'true' : undefined}
                  title={`${concept.entity.label} · ${concept.document}`}
                  onClick={(): void => {
                    if (relationPanelOpen) {
                      pickRelationConcept(concept);
                      setIndexOpen(false);
                      return;
                    }
                    navigateTo({
                      focus: concept.key,
                      view: null,
                      document: null,
                      claim: null,
                      concept: null,
                      mode: null,
                      saved: null,
                    });
                    setIndexOpen(false);
                  }}
                >
                  <span>
                    {concept.entity.label}
                    <small>{documentDisplayName(concept.document)}</small>
                  </span>
                  <small>연결 {degree.get(concept.key) ?? 0}개</small>
                </button>
              ),
            )}
          </details>
        ))}
        {concepts.length === 0 && (
          <p className={styles.noMatch}>
            일치하는 개념이 없습니다.
            <KitButton
              variant="link"
              size="sm"
              type="button"
              onClick={(): void => setQuery('')}
            >
              검색어 지우기
            </KitButton>
          </p>
        )}
      </div>
      <footer className={styles.conceptFoot}>
        {graph.concepts.length}개 개념 · {model.snapshot?.documents.length}개
        문서
        {model.snapshot?.nextCursor && (
          <KitButton
            variant="outline"
            size="sm"
            type="button"
            disabled={model.loading}
            onClick={model.loadMore}
          >
            다음 문서 범위 읽기
          </KitButton>
        )}
      </footer>
    </aside>
  );
}
