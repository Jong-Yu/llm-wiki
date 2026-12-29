import { useEffect, useEffectEvent, useRef, useState } from 'react';
import type {
  DocumentKnowledge,
  KnowledgeClaim,
} from '@contracts/knowledge.contract';
import { invalidatesScope } from '../api/ontologyScope.api';
import { loadCorrectionBasis } from '../api/ontologyMap.api';
import type { OntologyDraft, ReviewStart } from './ontologyDraft';
import type { OntologyDraftKind } from './ontologyWorkspace';
import type {
  CorrectionReceipt,
  MapAssertion,
  OntologyFailure,
} from './ontologyMap.types';
import type { OntologyMapModel } from './useOntologyMap';

type UseOntologyDraftsOptions = {
  model: OntologyMapModel;
  workspaceActive: boolean;
  routeKey: string;
  taskKind: OntologyDraftKind | null;
  activeDraftKey: string | null;
  targetKnowledge: DocumentKnowledge | undefined;
  selectedAssertion: MapAssertion | null;
  scopeLost: boolean;
  invalidate: () => void;
};
type OntologyDrafts = {
  drafts: OntologyDraft[];
  activeDraft: OntologyDraft | undefined;
  loadingBasis: boolean;
  basisError: OntologyFailure | null;
  /** 다음에 만들 검토 초안이 미리 고를 결과입니다. 한 번만 씁니다. */
  startReviewWith: (action: ReviewStart | null) => void;
  dropDraft: (key: string) => void;
  resetDrafts: () => void;
  /** 저장된 실제 주장을 다시 읽고 초안을 뺍니다. 그사이 다른 작업으로 옮겼으면 null입니다. */
  finishDraft: (
    draft: OntologyDraft,
    receipt: CorrectionReceipt,
  ) => Promise<string | null>;
};

/** 새 관계는 아직 주장이 없으므로 문서만 정해진 빈 주장에서 시작합니다. */
function emptyRelation(knowledge: DocumentKnowledge): MapAssertion {
  return {
    key: knowledge.document,
    document: knowledge.document,
    knowledge,
    claim: null,
    value: {},
    label: '',
    subject: '',
    object: null,
    origin: 'machine',
    collection: 'relations',
  };
}

/** 주소가 가리키는 작성·검토의 원문과 기준을 읽어 대상별 초안으로 보관합니다. */
export function useOntologyDrafts({
  model,
  workspaceActive,
  routeKey,
  taskKind,
  activeDraftKey,
  targetKnowledge,
  selectedAssertion,
  scopeLost,
  invalidate,
}: UseOntologyDraftsOptions): OntologyDrafts {
  const [drafts, setDrafts] = useState<OntologyDraft[]>([]);
  const [basisError, setBasisError] = useState<OntologyFailure | null>(null);
  const [loadingBasis, setLoadingBasis] = useState(false);
  const requestGeneration = useRef(0);
  const requestedAction = useRef<ReviewStart | null>(null);
  const activeDraft = drafts.find(
    (draft: OntologyDraft): boolean => draft.key === activeDraftKey,
  );
  const currentTask = useRef({ active: workspaceActive, key: activeDraftKey });
  useEffect((): void => {
    currentTask.current = { active: workspaceActive, key: activeDraftKey };
  }, [workspaceActive, activeDraftKey]);

  // 주소 복원과 브라우저 뒤로가기도 동일한 고정 기준 읽기를 사용합니다.
  const prepareDraft = useEffectEvent((request: number): void => {
    setBasisError(null);
    setLoadingBasis(false);
    if (
      !taskKind ||
      !activeDraftKey ||
      activeDraft ||
      !targetKnowledge ||
      !model.snapshot ||
      scopeLost
    )
      return;
    const assertion =
      taskKind === 'relation-new'
        ? emptyRelation(targetKnowledge)
        : selectedAssertion;
    if (!assertion) return;
    setLoadingBasis(true);
    void loadCorrectionBasis(
      assertion,
      model.snapshot.scope,
      taskKind === 'edit' ? 'correction' : 'review',
    ).then((result: Awaited<ReturnType<typeof loadCorrectionBasis>>): void => {
      if (request !== requestGeneration.current) return;
      setLoadingBasis(false);
      if (!result.ok) {
        if (invalidatesScope(result.error)) invalidate();
        else setBasisError(result.error);
        return;
      }
      const draft: OntologyDraft = {
        key: activeDraftKey,
        kind: taskKind,
        basis: result.data,
        ...(taskKind === 'review' && requestedAction.current
          ? { action: requestedAction.current }
          : {}),
      };
      requestedAction.current = null;
      setDrafts((previous: OntologyDraft[]): OntologyDraft[] =>
        previous.some((item: OntologyDraft): boolean => item.key === draft.key)
          ? previous
          : [...previous, draft],
      );
    });
  });
  // 초안을 버린 직후 주소가 바뀌기 전까지 같은 대상을 다시 준비하지 않습니다.
  useEffect((): (() => void) => {
    prepareDraft(++requestGeneration.current);
    return (): void => {
      requestGeneration.current += 1;
    };
  }, [
    routeKey,
    activeDraftKey,
    targetKnowledge,
    model.snapshot?.scope,
    scopeLost,
  ]);

  function dropDraft(key: string): void {
    setDrafts((previous: OntologyDraft[]): OntologyDraft[] =>
      previous.filter((draft: OntologyDraft): boolean => draft.key !== key),
    );
  }
  function resetDrafts(): void {
    requestGeneration.current += 1;
    setLoadingBasis(false);
    setBasisError(null);
    setDrafts([]);
  }
  async function finishDraft(
    draft: OntologyDraft,
    receipt: CorrectionReceipt,
  ): Promise<string | null> {
    const knowledge = await model.refreshDocument(
      draft.basis.assertion.document,
    );
    if (
      !knowledge ||
      !currentTask.current.active ||
      currentTask.current.key !== draft.key
    )
      return null;
    const claimId =
      draft.kind === 'relation-new'
        ? (knowledge.currentClaims ?? knowledge.claims).find(
            (claim: KnowledgeClaim): boolean =>
              claim.authored_event_id === receipt.eventId,
          )?.claim_id
        : draft.basis.assertion.claim?.claim_id;
    if (!claimId) return null;
    dropDraft(draft.key);
    return claimId;
  }
  return {
    drafts,
    activeDraft,
    loadingBasis,
    basisError,
    startReviewWith: (action: ReviewStart | null): void => {
      requestedAction.current = action;
    },
    dropDraft,
    resetDrafts,
    finishDraft,
  };
}
