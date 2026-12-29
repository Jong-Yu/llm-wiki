import { useEffect, useRef, useState } from 'react';
import type { WorkspaceRequest } from '@contracts/workspace.contract';
import { pickScope } from '@contracts/access.contract';
import { invalidatesScope } from '../api/ontologyScope.api';
import { saveOntologyDecision } from '../api/ontologyMap.api';
import type {
  CorrectionBasis,
  CorrectionReceipt,
  OntologyFailure,
} from './ontologyMap.types';

export type DecisionCommand = Extract<
  WorkspaceRequest,
  {
    operation:
      | 'review'
      | 'policy'
      | 'reviewUndo'
      | 'policyUndo'
      | 'relationCreate'
      | 'relationUndo';
  }
>;
export type DecisionTarget = { relation: boolean; kind: 'source' | 'policy' };
type RelationRequest = { id: string; kind: DecisionTarget['kind'] };
export type DecisionSaved = (
  receipt: CorrectionReceipt,
  target: DecisionTarget,
) => void;
type DecisionState =
  | { phase: 'idle' | 'saving' | 'checking' }
  | { phase: 'error'; error: OntologyFailure }
  | { phase: 'saved'; receipt: CorrectionReceipt };
type OntologyDecisionModel = {
  state: DecisionState;
  blocked: boolean;
  submit: (command: DecisionCommand) => Promise<void>;
  reconcile: (requestId: string) => Promise<boolean>;
  requestId: string | null;
};

/** 명시 저장의 수명을 고정하고 충돌·응답 유실 뒤 이전 초안의 재전송을 막습니다. */
export function useOntologyDecision(
  basis: CorrectionBasis,
  onSaved: DecisionSaved,
  onInvalidate: () => void,
): OntologyDecisionModel {
  const [state, setState] = useState<DecisionState>({ phase: 'idle' });
  const mounted = useRef(true);
  const busy = useRef(false);
  // 영수증을 나중에 조회해도 처음 보낸 관계 종류로 되돌립니다.
  const [request, setRequest] = useState<RelationRequest | null>(null);
  useEffect((): (() => void) => {
    mounted.current = true;
    return (): void => {
      mounted.current = false;
    };
  }, []);
  const blocked =
    state.phase === 'saving' ||
    state.phase === 'checking' ||
    state.phase === 'saved' ||
    (state.phase === 'error' &&
      (state.error.code === 'outcome_unknown' ||
        state.error.code === 'conflict' ||
        state.error.status === 409 ||
        state.error.retry === 'reconcile'));
  /** 전송 중 중복 클릭도 같은 이벤트를 두 번 만들지 않습니다. */
  async function submit(command: DecisionCommand): Promise<void> {
    if (blocked || busy.current) return;
    const input = command.input;
    const relation =
      'request_id' in input ? { id: input.request_id, kind: input.kind } : null;
    setRequest(relation);
    busy.current = true;
    setState({ phase: 'saving' });
    const result = await saveOntologyDecision(basis, command);
    busy.current = false;
    if (!mounted.current) return;
    if (!result.ok) {
      if (invalidatesScope(result.error)) {
        onInvalidate();
        return;
      }
      setState({ phase: 'error', error: result.error });
      // 응답이 끊겼으면 같은 요청의 기록을 바로 한 번 조회합니다(시안 OD-04 · 감사 E-2). 쓰기는 다시 보내지 않습니다.
      // 저장 직후에는 기록이 아직 안 보일 수 있어 잠깐씩 기다리며 몇 번만 조회합니다.
      if (result.error.code === 'outcome_unknown' && relation)
        for (const delay of [300, 1000, 2500]) {
          await new Promise((resolve: (value: unknown) => void): void => {
            setTimeout(resolve, delay);
          });
          if (!mounted.current) return;
          if (await reconcile(relation.id, relation)) break;
        }
    } else {
      setState({ phase: 'saved', receipt: result.data });
      const policy =
        command.operation === 'policy' || command.operation === 'policyUndo';
      onSaved(result.data, {
        relation: !!relation,
        kind: relation?.kind ?? (policy ? 'policy' : 'source'),
      });
    }
  }
  /** 요청 ID의 저장 영수증만 조회하며 쓰기를 자동으로 반복하지 않습니다. */
  async function reconcile(
    requestId: string,
    original: RelationRequest | null = request,
  ): Promise<boolean> {
    if (busy.current || original?.id !== requestId) return false;
    busy.current = true;
    setState({ phase: 'checking' });
    const { connectionId } = basis.scope;
    const expectedScope = pickScope(basis.scope);
    const result = await saveOntologyDecision(basis, {
      connectionId,
      expectedScope,
      operation: 'relationRequest',
      input: { document: basis.assertion.document, request_id: requestId },
    });
    busy.current = false;
    if (!mounted.current) return true;
    if (result.ok) {
      setState({ phase: 'saved', receipt: result.data });
      onSaved(result.data, { relation: true, kind: original.kind });
      return true;
    }
    if (invalidatesScope(result.error)) {
      onInvalidate();
      return true;
    }
    setState({
      phase: 'error',
      error: {
        ...result.error,
        code: 'outcome_unknown',
        message:
          result.error.status === 404
            ? '아직 이 요청의 저장 기록을 찾지 못했습니다. 잠시 뒤 다시 확인해 주세요. 확인 전에는 다시 저장하지 마세요.'
            : result.error.message,
      },
    });
    return false;
  }
  return { state, blocked, submit, reconcile, requestId: request?.id ?? null };
}
