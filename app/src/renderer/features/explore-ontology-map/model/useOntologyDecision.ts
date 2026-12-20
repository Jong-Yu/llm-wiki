import { useEffect, useRef, useState } from 'react';
import type { WorkspaceRequest } from '@contracts/workspace.contract';
import {
  invalidatesScope,
  saveOntologyDecision,
  workspaceScopeForOntology,
} from '../api/ontologyMap.api';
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
type DecisionState =
  | { phase: 'idle' | 'saving' | 'checking' }
  | { phase: 'error'; error: OntologyFailure }
  | { phase: 'saved'; receipt: CorrectionReceipt };
export type OntologyDecisionModel = {
  state: DecisionState;
  blocked: boolean;
  submit: (command: DecisionCommand) => Promise<void>;
  reconcile: (requestId: string) => Promise<boolean>;
  requestId: string | null;
};

/** 명시 저장의 수명을 고정하고 충돌·응답 유실 뒤 이전 초안의 재전송을 막습니다. */
export function useOntologyDecision(
  basis: CorrectionBasis,
  onSaved: (receipt: CorrectionReceipt) => void,
  onInvalidate: () => void,
): OntologyDecisionModel {
  const [state, setState] = useState<DecisionState>({ phase: 'idle' });
  const mounted = useRef(true);
  const busy = useRef(false);
  const [requestId, setRequestId] = useState<string | null>(null);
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
    setRequestId(
      'request_id' in command.input ? command.input.request_id : null,
    );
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
      if (
        result.error.code === 'outcome_unknown' &&
        'request_id' in command.input
      )
        for (const delay of [300, 1000, 2500]) {
          await new Promise((resolve: (value: unknown) => void): void => {
            setTimeout(resolve, delay);
          });
          if (!mounted.current) return;
          if (await reconcile(command.input.request_id)) break;
        }
    } else {
      setState({ phase: 'saved', receipt: result.data });
      onSaved(result.data);
    }
  }
  /** 요청 ID의 저장 영수증만 조회하며 쓰기를 자동으로 반복하지 않습니다. */
  async function reconcile(requestId: string): Promise<boolean> {
    if (busy.current) return false;
    busy.current = true;
    setState({ phase: 'checking' });
    const { connectionId } = basis.scope;
    const expectedScope = workspaceScopeForOntology(basis.scope);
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
      onSaved(result.data);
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
  return { state, blocked, submit, reconcile, requestId };
}
