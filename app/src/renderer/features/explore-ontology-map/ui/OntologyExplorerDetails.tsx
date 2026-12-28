import type { SetStateAction } from 'react';
import type {
  OntologyMapConcept,
  OntologyMapSourceAnchor,
  OntologyMapEdge,
} from '@contracts/ontologyExploration.contract';
import type { DocumentKnowledge } from '@contracts/knowledge.contract';
import type {
  OntologyFailure,
  MapAssertion,
  MapConcept,
} from '../model/ontologyMap.types';
import type { JSX } from 'react';
import { typeColor, typeIcon } from './OntologyGraphCanvas';
import { ontologyTermLabel } from '../model/ontologyLabels';
import { Button } from '@renderer/shared/ui/kit';
import { X } from 'lucide-react';
import { SkeletonText } from '@renderer/shared/ui/Skeleton';
import { OntologyConceptDetails } from './OntologyConceptDetails';
import { matchesExplorationProjection as matchesProjection } from '../model/useOntologyExploration';
import { OntologyAssertionDetails } from './OntologyAssertionDetails';
import { Link } from 'react-router';

import type { Dispatch } from 'react';
import type { OntologyExplorationModel } from '../model/useOntologyExploration';

export type Selection =
  | { kind: 'concept'; concept: OntologyMapConcept }
  | { kind: 'anchor'; anchor: OntologyMapSourceAnchor }
  | {
      kind: 'assertion';
      owner: OntologyMapConcept;
      assertionKey: string;
      attribute: boolean;
    }
  | { kind: 'edge'; edge: OntologyMapEdge };

export type DetailState = {
  key: string;
  knowledge: DocumentKnowledge | null;
  error: OntologyFailure | null;
  loading: boolean;
};

/** 선택 문서의 기존 상세·편집·검토 주소로만 이동합니다. */
export function taskUrl(
  document: string,
  assertion?: MapAssertion,
  mode?: 'edit' | 'review',
): string {
  const params = new URLSearchParams({
    path: document,
    document,
    view: 'detail',
    from: 'map',
  });
  if (assertion)
    params.set('claim', assertion.claim?.claim_id ?? assertion.key);
  if (mode) params.set('mode', mode);
  else if (assertion) params.set('tab', 'history');
  return `/ontology?${params.toString()}`;
}

type OntologyExplorerDetailsProps = {
  selectionTitle: string;
  selectionKicker: string | null;
  selection: Selection;
  closeDetail: () => void;
  conceptSummary: string | null;
  setSelection: Dispatch<SetStateAction<Selection | null>>;
  fullConcept: MapConcept | undefined;
  relationActions: JSX.Element | null;
  shownDetail: DetailState | null;
  loadedAssertions: MapAssertion[];
  knowledge: DocumentKnowledge | null | undefined;
  model: OntologyExplorationModel;
  active: boolean;
  workspaceActive: boolean;
  setDetail: Dispatch<SetStateAction<DetailState | null>>;
  loadedEdges: OntologyMapEdge[];
  setSearchOpen: Dispatch<SetStateAction<boolean>>;
  focus: MapConcept;
  move: (concept: MapConcept) => void;
  documentLinks: JSX.Element | null;
  fullAssertion: MapAssertion | undefined;
};

/** 고른 개념·관계의 상세 판입니다. 머리는 유형·이름·관계 수 세 줄입니다(시안 OE-04). */
export function OntologyExplorerDetails({
  selectionTitle,
  selectionKicker,
  selection,
  closeDetail,
  conceptSummary,
  setSelection,
  fullConcept,
  relationActions,
  shownDetail,
  loadedAssertions,
  knowledge,
  model,
  active,
  workspaceActive,
  setDetail,
  loadedEdges,
  setSearchOpen,
  focus,
  move,
  documentLinks,
  fullAssertion,
}: OntologyExplorerDetailsProps): JSX.Element {
  return (
    <aside
      className="flex w-96 shrink-0 flex-col border-l bg-background"
      aria-label={selectionTitle}
    >
      <header className="grid gap-1 border-b p-4">
        {selectionKicker ? (
          <span
            className="flex items-center gap-2 text-xs font-medium"
            style={{ color: typeColor(selectionKicker) }}
          >
            {((): JSX.Element => {
              const KickerIcon = typeIcon(selectionKicker);
              return <KickerIcon className="size-3.5" aria-hidden="true" />;
            })()}
            {ontologyTermLabel(selectionKicker)}
          </span>
        ) : (
          <span className="text-xs font-medium text-muted-foreground">
            {selectionTitle}
          </span>
        )}
        <div className="flex items-center gap-2">
          <h2 className="m-0 min-w-0 flex-1 truncate text-lg font-semibold">
            {selection.kind === 'concept'
              ? selection.concept.name
              : selection.kind === 'assertion'
                ? selection.owner.name
                : selectionTitle}
          </h2>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="상세 닫기"
            onClick={closeDetail}
          >
            <X />
          </Button>
        </div>
        {conceptSummary && (
          <p className="m-0 text-xs text-muted-foreground">{conceptSummary}</p>
        )}
      </header>
      <div className="grid min-h-0 flex-1 content-start gap-4 overflow-y-auto p-4 text-sm">
        {selection.kind === 'assertion' && (
          <Button
            variant="ghost"
            size="sm"
            className="justify-self-start"
            onClick={(): void =>
              setSelection({
                kind: 'concept',
                concept: selection.owner,
              })
            }
          >
            개념 정보로 돌아가기
          </Button>
        )}
        {!fullConcept && relationActions}
        {shownDetail?.loading && (
          <div role="status" aria-label="선택한 항목의 상세 불러오는 중">
            <SkeletonText lines={5} />
          </div>
        )}
        {shownDetail?.error && <p role="alert">{shownDetail.error.message}</p>}
        {fullConcept && (
          <OntologyConceptDetails
            concept={fullConcept}
            assertions={loadedAssertions}
            knowledge={knowledge ?? null}
            scope={model.scope}
            active={active && workspaceActive}
            onScopeInvalidated={(): void => {
              setSelection(null);
              setDetail(null);
              model.reload();
            }}
            onSelectAssertion={(assertion: MapAssertion): void => {
              const edge = loadedEdges.find((item: OntologyMapEdge): boolean =>
                matchesProjection(item, assertion),
              );
              if (edge) setSelection({ kind: 'edge', edge });
              else if (selection.kind === 'concept')
                setSelection({
                  kind: 'assertion',
                  owner: selection.concept,
                  assertionKey: assertion.key,
                  attribute: assertion.collection === 'attributes',
                });
              setSearchOpen(false);
            }}
            onMove={
              selection.kind === 'anchor' || fullConcept.key === focus.key
                ? undefined
                : move
            }
            relationFooter={relationActions}
            sourceFooter={documentLinks}
          />
        )}
        {fullAssertion && (
          <>
            <OntologyAssertionDetails assertion={fullAssertion} />
            <div className="grid gap-1 border-t pt-3 [&_a]:text-primary [&_a]:hover:underline [&_a]:inline-flex [&_a]:items-center [&_a]:gap-1">
              <Link to={taskUrl(fullAssertion.document, fullAssertion)}>
                문서별 지도에서 검토 이력 보기
              </Link>
              {model.scope?.permissions.includes('ontology_review') && (
                <>
                  <Link
                    to={taskUrl(fullAssertion.document, fullAssertion, 'edit')}
                  >
                    원문 근거 정정
                  </Link>
                  <Link
                    to={taskUrl(
                      fullAssertion.document,
                      fullAssertion,
                      'review',
                    )}
                  >
                    검토하기
                  </Link>
                </>
              )}
            </div>
          </>
        )}
        {!shownDetail?.loading &&
          !shownDetail?.error &&
          selection.kind === 'anchor' &&
          !fullConcept && (
            <p role="alert">
              이 원문 연결의 현재 근거를 확인하지 못했습니다. 연결을 새로 불러온
              뒤 다시 선택해 주세요.
            </p>
          )}
        {!shownDetail?.loading &&
          !shownDetail?.error &&
          (selection.kind === 'edge' || selection.kind === 'assertion') &&
          !fullAssertion && (
            <p>
              이{' '}
              {selection.kind === 'assertion' && selection.attribute
                ? '속성'
                : '관계'}
              의 현재 상세 대상을 확인하지 못했습니다. 문서에서 전체 근거를
              확인해 주세요.
            </p>
          )}
        {!fullConcept && documentLinks}
      </div>
    </aside>
  );
}
