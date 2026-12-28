import type { ontologyWorkspaceRoute } from './ontologyWorkspace';
import type { DocumentKnowledge } from '@contracts/knowledge.contract';
import { useCallback, useEffect, useEffectEvent, useRef } from 'react';
import type { OntologyMapModel } from './useOntologyMap';
import type { RefObject } from 'react';

type UseOntologyTargetDocumentOptions = {
  targetDocument: string | null;
  model: OntologyMapModel;
  targetKnowledge: DocumentKnowledge | undefined;
  scopeLost: boolean;
  routeKey: string;
  view: ReturnType<typeof ontologyWorkspaceRoute>['view'];
  relationReady: DocumentKnowledge[];
  relationDefaultDocument: string | null;
  navigateTo: (
    values: Record<string, string | null>,
    replace?: boolean,
  ) => void;
};

/** 주소가 가리키는 문서가 목록 밖이면 직접 읽고, 새 관계의 기본 문서를 채웁니다. */
export function useOntologyTargetDocument({
  targetDocument,
  model,
  targetKnowledge,
  scopeLost,
  routeKey,
  view,
  relationReady,
  relationDefaultDocument,
  navigateTo,
}: UseOntologyTargetDocumentOptions): {
  choosingRelationDocument: RefObject<boolean>;
  /** 권한 범위가 바뀌면 같은 문서도 다시 읽게 합니다. */
  forgetTargetAttempt: () => void;
} {
  const attemptedDocument = useRef('');
  // 링크 대상이 현재 목록 페이지 밖이어도 그 문서를 직접 읽고 임의 첫 문서를 선택하지 않습니다.
  const ensureTarget = useEffectEvent((): void => {
    if (
      !targetDocument ||
      !model.snapshot ||
      model.loading ||
      targetKnowledge ||
      scopeLost
    )
      return;
    if (attemptedDocument.current === routeKey) return;
    attemptedDocument.current = routeKey;
    void model.refreshDocument(targetDocument);
  });
  useEffect((): void => {
    ensureTarget();
  }, [
    routeKey,
    model.snapshot,
    model.loading,
    targetDocument,
    targetKnowledge,
    scopeLost,
  ]);
  // 사용자가 ‘대상 문서 변경’을 눌렀다면 기본 문서로 다시 채우지 않고 선택을 기다립니다.
  const choosingRelationDocument = useRef(false);
  useEffect((): void => {
    if (view !== 'relation-new' || targetDocument)
      choosingRelationDocument.current = false;
  }, [view, targetDocument]);
  // 문서가 정해진 새 관계(주소로 직접 연 경우 포함)는 문서 선택 없이 바로 입력 화면을 엽니다.
  const openDefaultRelationDocument = useEffectEvent((): void => {
    if (
      view !== 'relation-new' ||
      targetDocument ||
      choosingRelationDocument.current ||
      !model.snapshot ||
      model.loading ||
      scopeLost
    )
      return;
    const only = relationReady.find(
      (item: DocumentKnowledge): boolean =>
        item.document === relationDefaultDocument,
    );
    if (only) navigateTo({ document: only.document }, true);
  });
  useEffect((): void => {
    openDefaultRelationDocument();
  }, [view, targetDocument, model.snapshot, model.loading, scopeLost]);
  const forgetTargetAttempt = useCallback((): void => {
    attemptedDocument.current = '';
  }, []);
  return { choosingRelationDocument, forgetTargetAttempt };
}
