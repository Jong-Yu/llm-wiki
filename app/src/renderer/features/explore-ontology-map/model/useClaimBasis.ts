import { useEffect, useState } from 'react';
import { useWorkspaceActivity } from '@renderer/shared/lib/workspaceActivity';
import { invalidatesScope } from '../api/ontologyScope.api';
import { loadClaimBasis } from '../api/ontologyMap.api';
import type { CorrectionBasis } from './ontologyMap.types';

type ClaimBasisState =
  | { phase: 'loading' }
  | { phase: 'missing' }
  | { phase: 'error'; message: string; invalidatesScope: boolean }
  | { phase: 'ready'; basis: CorrectionBasis };

/** 문서와 주장 ID로 현재 원문·판본 기준을 읽으며, 대상이 바뀌면 이전 응답을 버립니다. */
export function useClaimBasis(
  document: string,
  claimId: string,
): ClaimBasisState {
  const active = useWorkspaceActivity();
  const [loaded, setLoaded] = useState<{
    key: string;
    state: ClaimBasisState;
  } | null>(null);
  const key = JSON.stringify([document, claimId]);
  // 숨긴 행은 작성 중인 기준만 폼에 남기고, 다시 열면 최신 판본을 별도로 대조합니다.
  if (!active && loaded) setLoaded(null);

  useEffect((): (() => void) | undefined => {
    if (!active) return;
    let current = true;
    void (async (): Promise<void> => {
      const result = await loadClaimBasis(document, claimId);
      if (!current) return;
      setLoaded({
        key,
        state: !result.ok
          ? {
              phase: 'error',
              message: result.error.message,
              invalidatesScope: invalidatesScope(result.error),
            }
          : result.data
            ? { phase: 'ready', basis: result.data }
            : { phase: 'missing' },
      });
    })();
    return (): void => {
      current = false;
    };
  }, [active, document, claimId, key]);

  return loaded?.key === key ? loaded.state : { phase: 'loading' };
}
