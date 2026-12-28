import type {
  MapAssertion,
  OntologyFailure,
  MapConcept,
  MapEdge,
} from '../model/ontologyMap.types';
import type { ontologyWorkspaceView } from '../model/ontologyWorkspace';
import type { DocumentKnowledge } from '@contracts/knowledge.contract';
import type { JSX } from 'react';
import { OntologyAssertionDetails } from './OntologyAssertionDetails';
import { Button as KitButton } from '@renderer/shared/ui/kit';
import { Tabs } from '@renderer/shared/ui/Tabs';
import { OntologyReviewHistory } from './OntologyReviewHistory';
import { OntologyConceptDetails } from './OntologyConceptDetails';
import styles from './OntologyMapWorkspace.module.scss';
import type { OntologyMapModel } from '../model/useOntologyMap';
import type { OntologyGraph } from '../model/ontologyMap.types';

type OntologySelectionDetailsProps = {
  selectedAssertion: MapAssertion | null;
  candidate: boolean;
  policy: boolean;
  loadingBasis: boolean;
  model: OntologyMapModel;
  beginCorrection: (assertion: MapAssertion) => void;
  beginReview: (
    assertion: MapAssertion,
    action?: 'accept' | 'edit' | 'reject' | null,
  ) => void;
  detailTab: 'history' | 'information';
  setDetailTab: (tab: string) => void;
  basisError: OntologyFailure | null;
  selection: ReturnType<typeof ontologyWorkspaceView>['selection'];
  graph: OntologyGraph;
  documents: DocumentKnowledge[];
  workspaceActive: boolean;
  inspectorVisible: boolean;
  invalidate: () => void;
  selectAssertion: (
    assertion: MapAssertion,
    nextMode?: 'edit' | 'review' | null,
    tab?: 'history' | null,
  ) => void;
  overview: boolean;
  focus: MapConcept;
  moveFocus: (concept: MapConcept) => void;
};

/** 고른 관계·속성이나 개념의 상세와 판단 단추를 보입니다. */
export function OntologySelectionDetails({
  selectedAssertion,
  candidate,
  policy,
  loadingBasis,
  model,
  beginCorrection,
  beginReview,
  detailTab,
  setDetailTab,
  basisError,
  selection,
  graph,
  documents,
  workspaceActive,
  inspectorVisible,
  invalidate,
  selectAssertion,
  overview,
  focus,
  moveFocus,
}: OntologySelectionDetailsProps): JSX.Element {
  return (
    <>
      {selectedAssertion && (
        <>
          <OntologyAssertionDetails
            assertion={selectedAssertion}
            section="summary"
          />
          <div className={styles.inspectorActions}>
            {!candidate &&
              !policy &&
              !selectedAssertion.claim?.authored_event_id && (
                <KitButton
                  variant="outline"
                  size="sm"
                  type="button"
                  disabled={
                    loadingBasis ||
                    !model.snapshot?.scope.permissions.includes(
                      'ontology_review',
                    )
                  }
                  onClick={(): void => {
                    beginCorrection(selectedAssertion);
                  }}
                >
                  원문 근거 정정
                </KitButton>
              )}
            <KitButton
              variant="default"
              size="sm"
              type="button"

              disabled={loadingBasis || !selectedAssertion.claim}
              onClick={(): void => {
                beginReview(selectedAssertion);
              }}
            >
              검토·전문가 판단
            </KitButton>
          </div>
          <Tabs
            label="선택 관계 내용"
            value={detailTab}
            onValueChange={setDetailTab}
            items={[
              {
                id: 'information',
                label: '관계 정보',
                content: (
                  <OntologyAssertionDetails
                    assertion={selectedAssertion}
                    section="information"
                  />
                ),
              },
              {
                id: 'history',
                label: '검토 기록',
                content: (
                  <OntologyReviewHistory
                    key={
                      selectedAssertion.key +
                      selectedAssertion.knowledge.stateRevision
                    }
                    assertion={selectedAssertion}
                  />
                ),
              },
            ]}
          />

          {basisError && (
            <div role="alert" className={styles.error}>
              {basisError.message}
            </div>
          )}
        </>
      )}
      {selection?.kind === 'concept' && (
        <OntologyConceptDetails
          concept={selection.value}
          assertions={graph.assertions}
          knowledge={
            documents.find(
              (item: DocumentKnowledge): boolean =>
                item.document === selection.value.document,
            ) ?? null
          }
          scope={model.snapshot?.scope ?? null}
          active={workspaceActive && inspectorVisible}
          onScopeInvalidated={invalidate}
          onSelectAssertion={(edge: MapEdge): void => {
            const assertion = graph.assertions.find(
              (item: MapAssertion): boolean => item.key === edge.key,
            );
            if (assertion) selectAssertion(assertion);
          }}
          onMove={
            !overview && selection.value.key === focus.key
              ? undefined
              : moveFocus
          }
        />
      )}
    </>
  );
}
