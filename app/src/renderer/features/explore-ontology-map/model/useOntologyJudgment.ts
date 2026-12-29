import type {
  OntologySnapshot,
  CorrectionBasis,
  CorrectionReceipt,
  MapAssertion,
  MapConcept,
} from './ontologyMap.types';
import type { DecisionTarget } from './useOntologyDecision';
import { pickScope } from '@contracts/access.contract';
import { invalidatesScope, sameScope } from '../api/ontologyScope.api';
import {
  saveOntologyDecision,
  loadCorrectionBasis,
} from '../api/ontologyMap.api';
import { toast } from '@renderer/shared/ui/kit';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { isSourceClaim, needsCandidateQuote } from './sourceClaim';
import type { KnowledgeClaim } from '@contracts/knowledge.contract';
import { documentDisplayName } from '@renderer/domains/documents';
import type { OntologyMapModel } from './useOntologyMap';
import type { OntologyGraph } from './ontologyMap.types';

type QuickTarget = {
  generation: number;
  routeKey: string;
  peekKey: string;
  snapshot: OntologySnapshot;
};

type UseOntologyJudgmentOptions = {
  invalidate: () => void;
  model: OntologyMapModel;
  workspaceActive: boolean;
  routeKey: string;
  peekKey: string | null;
  graph: OntologyGraph;
  setPeekKey: (value: string | null) => void;
};

export type QuickNotice = {
  target: QuickTarget;
  phase: 'saving' | 'checking' | 'failed';
  message?: string;
};
type OntologyJudgment = {
  announceSaved: (
    basis: CorrectionBasis,
    receipt: CorrectionReceipt,
    target: DecisionTarget,
    title: string,
    description?: string,
  ) => void;
  quickNotice: QuickNotice | null;
  quickAccept: () => Promise<void>;
  quickSaving: boolean;
  /** 권한 범위가 바뀌어 화면을 비울 때 진행 중인 승인도 버립니다. */
  resetQuick: () => void;
};

/** 저장 직후 되돌리기와 관계선 창의 바로 승인을 맡습니다. 선택·권한 범위가 바뀌면 진행 중이던 알림을 거둡니다. */
export function useOntologyJudgment({
  invalidate,
  model,
  workspaceActive,
  routeKey,
  peekKey,
  graph,
  setPeekKey,
}: UseOntologyJudgmentOptions): OntologyJudgment {
  const mounted = useRef(true);
  useEffect((): (() => void) => {
    mounted.current = true;
    return (): void => {
      mounted.current = false;
    };
  }, []);
  /** 시안 OD-05: 저장 알림의 ‘되돌리기’. 이유는 ‘저장 직후 되돌림’으로 채워 바로 보냅니다. */
  async function undoSaved(
    basis: CorrectionBasis,
    receipt: CorrectionReceipt,
    target: DecisionTarget,
  ): Promise<void> {
    const input = {
      document: basis.assertion.document,
      event_id: receipt.eventId,
      expected_state_revision: receipt.stateRevision,
      reason: '저장 직후 되돌림',
    };
    const { connectionId } = basis.scope;
    const expectedScope = pickScope(basis.scope);
    const result = await saveOntologyDecision(
      basis,
      target.relation
        ? {
            connectionId,
            expectedScope,
            operation: 'relationUndo',
            input: {
              ...input,
              request_id: crypto.randomUUID().replaceAll('-', ''),
              kind: target.kind,
            },
          }
        : {
            connectionId,
            operation: target.kind === 'policy' ? 'policyUndo' : 'reviewUndo',
            input,
          },
    );
    if (!mounted.current) return;
    if (!result.ok) {
      if (invalidatesScope(result.error)) invalidate();
      toast.error('되돌리지 못했습니다', {
        description: result.error.message,
      });
      return;
    }
    await model.refreshDocument(basis.assertion.document);
    toast.success('되돌렸습니다', { id: 'ontology-decision' });
  }
  function announceSaved(
    basis: CorrectionBasis,
    receipt: CorrectionReceipt,
    target: DecisionTarget,
    title: string,
    description?: string,
  ): void {
    const canUndo = basis.scope.permissions.includes(
      target.kind === 'policy' ? 'ontology_policy' : 'ontology_review',
    );
    // 저장 알림은 하나만 둡니다. ‘되돌리기’는 늘 마지막 저장을 가리킵니다.
    toast.success(title, {
      id: 'ontology-decision',
      description: target.relation
        ? undefined
        : (description ?? basis.assertion.description ?? basis.assertion.label),
      action: canUndo
        ? {
            label: '되돌리기',
            onClick: (): void => {
              void undoSaved(basis, receipt, target);
            },
          }
        : undefined,
    });
  }
  // 같은 주소로 돌아와도 이전 요청을 이어받지 않습니다. 스냅샷은 권한 범위와 문서 판본을 고정합니다.
  const snapshot = model.snapshot;
  // 전송 뒤 선택이 바뀌어도 같은 접근 범위의 최신 지도에서 원래 문서를 갱신합니다.
  const currentMap = useRef(model);
  useLayoutEffect((): void => {
    currentMap.current = model;
  }, [model]);
  const quickGeneration = useRef(0);
  useLayoutEffect((): (() => void) => {
    return (): void => {
      quickGeneration.current += 1;
    };
  }, [workspaceActive, routeKey, peekKey, snapshot]);
  const [quickNotice, setQuickNotice] = useState<QuickNotice | null>(null);
  if (
    quickNotice &&
    (!workspaceActive ||
      quickNotice.target.routeKey !== routeKey ||
      quickNotice.target.peekKey !== peekKey ||
      quickNotice.target.snapshot !== snapshot)
  )
    setQuickNotice(null);
  const quickSaving =
    quickNotice?.phase === 'saving' || quickNotice?.phase === 'checking';

  /** 바로 승인과 재시도 모두 현재 관계선에서 대상을 다시 찾습니다. */
  async function quickAccept(): Promise<void> {
    if (!workspaceActive || !snapshot || !peekKey || quickSaving) return;
    const generation = quickGeneration.current;
    if (quickNotice && quickNotice.target.generation !== generation) return;
    const quickTarget = { generation, routeKey, peekKey, snapshot };
    const assertion = graph.assertions.find(
      (item: MapAssertion): boolean => item.key === quickTarget.peekKey,
    );
    if (
      !assertion?.claim ||
      !isSourceClaim(assertion.claim) ||
      needsCandidateQuote(assertion.claim)
    )
      return;
    setQuickNotice({ target: quickTarget, phase: 'saving' });
    const loaded = await loadCorrectionBasis(
      assertion,
      quickTarget.snapshot.scope,
      'review',
      assertion.claim.claim_id,
    );
    if (generation !== quickGeneration.current) return;
    const knowledge = loaded.ok ? loaded.data.assertion.knowledge : null;
    const claim = (knowledge?.currentClaims ?? knowledge?.claims)?.find(
      (item: KnowledgeClaim): boolean =>
        item.claim_id === assertion.claim?.claim_id,
    );
    if (
      !loaded.ok ||
      !claim ||
      !isSourceClaim(claim) ||
      needsCandidateQuote(claim)
    ) {
      setQuickNotice(null);
      if (!loaded.ok && invalidatesScope(loaded.error)) invalidate();
      else
        toast.error('승인하지 못했습니다', {
          description: !loaded.ok
            ? loaded.error.message
            : claim && needsCandidateQuote(claim)
              ? '원문 인용이 없어 승인할 수 없습니다. 후보를 검토해 주세요.'
              : '원문 승인 대상을 확인할 수 없습니다. 관계 상세의 검토 기록을 확인해 주세요.',
        });
      return;
    }
    const basis = loaded.data;
    const result = await saveOntologyDecision(basis, {
      connectionId: basis.scope.connectionId,
      operation: 'review',
      input: {
        document: basis.assertion.document,
        claim_id: claim.claim_id,
        expected_state_revision: basis.assertion.knowledge.stateRevision,
        reason: '지도에서 승인',
        action: 'accept',
        replacement: null,
      },
    });
    const inScope = (): boolean =>
      mounted.current &&
      sameScope(basis.scope, currentMap.current.snapshot?.scope ?? null);
    if (!inScope()) return;
    const selected = generation === quickGeneration.current;
    if (!result.ok) {
      if (invalidatesScope(result.error)) {
        invalidate();
        return;
      }
      if (result.error.code !== 'outcome_unknown') {
        if (!selected) return;
        setQuickNotice({
          target: quickTarget,
          phase: 'failed',
          message: result.error.message,
        });
        return;
      }
      // 원문 승인에는 요청 ID가 없어 다시 읽은 승인 이벤트를 이번 요청에 귀속할 수 없습니다.
      if (selected) setQuickNotice({ target: quickTarget, phase: 'checking' });
      toast.warning('승인 저장 여부를 확인하지 못했습니다', {
        id: 'ontology-decision',
        description: `${documentDisplayName(assertion.document)} · ${assertion.label} 관계 상세의 검토 기록을 확인해 주세요.`,
        action: undefined,
      });
      await currentMap.current.refreshDocument(basis.assertion.document);
      if (generation !== quickGeneration.current) return;
      setQuickNotice(null);
      setPeekKey(null);
      return;
    }
    if (selected) {
      setQuickNotice(null);
      setPeekKey(null);
    }
    await currentMap.current.refreshDocument(basis.assertion.document);
    if (inScope()) announceQuick(basis, assertion, result.data);
  }
  function announceQuick(
    basis: CorrectionBasis,
    assertion: MapAssertion,
    receipt: CorrectionReceipt,
  ): void {
    // 시안 OD-05: ‘주체 → 관계 → 대상 · 승인’.
    const name = (key: string | null): string =>
      graph.concepts.find((concept: MapConcept): boolean => concept.key === key)
        ?.entity.label ??
      key ??
      '';
    announceSaved(
      basis,
      receipt,
      { relation: false, kind: 'source' },
      '판단을 저장했습니다',
      `${name(assertion.subject)} → ${assertion.label} → ${name(assertion.object)} · 승인`,
    );
  }
  /** 진행 중인 바로 승인과 그 알림을 버립니다. */
  function resetQuick(): void {
    quickGeneration.current += 1;
    setQuickNotice(null);
  }
  return { announceSaved, quickNotice, quickAccept, quickSaving, resetQuick };
}
