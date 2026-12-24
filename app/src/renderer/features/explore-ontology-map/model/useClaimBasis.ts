import { useEffect, useState } from 'react';
import { loadClaimBasis } from '../api/ontologyMap.api';
import type { CorrectionBasis } from './ontologyMap.types';

export type ClaimBasisState =
  | { phase: 'loading' }
  | { phase: 'missing' }
  | { phase: 'error'; message: string }
  | { phase: 'ready'; basis: CorrectionBasis };

/** 문서와 주장 ID로 현재 원문·판본 기준을 읽으며, 대상이 바뀌면 이전 응답을 버립니다. */
export function useClaimBasis(
  document: string,
  claimId: string,
): ClaimBasisState {
  const [loaded, setLoaded] = useState<{
    key: string;
    state: ClaimBasisState;
  } | null>(null);
  const key = JSON.stringify([document, claimId]);

  useEffect((): (() => void) => {
    let current = true;
    void (async (): Promise<void> => {
      const result = await loadClaimBasis(document, claimId);
      if (!current) return;
      setLoaded({
        key,
        state: !result.ok
          ? { phase: 'error', message: result.error.message }
          : result.data
            ? { phase: 'ready', basis: result.data }
            : { phase: 'missing' },
      });
    })();
    return (): void => {
      current = false;
    };
  }, [document, claimId, key]);

  return loaded?.key === key ? loaded.state : { phase: 'loading' };
}
