import { useEffect, useState } from 'react';
import { connectionGateway } from '@renderer/platform/connection';
import { documentsGateway } from '@renderer/platform/documents';
import type { ArtifactEvidence } from './documentArtifact';

/** 작성 당시 근거 문서 중 지금 본문이 달라진 문서입니다. 확인하지 못한 문서는 바뀐 것으로 치지 않습니다. */
export type EvidenceChanges = {
  changed: readonly string[];
  checked: boolean;
};

/**
 * 근거 문서의 현재 판본을 작성 당시 판본과 비교합니다(시안 AR-02).
 * 읽기만 하며, 판본을 보관하지 않은 근거는 비교하지 않습니다.
 */
export function useEvidenceChanges(
  evidence: readonly ArtifactEvidence[],
): EvidenceChanges {
  const key = evidence
    .map(
      (item: ArtifactEvidence): string =>
        `${item.document}@${item.revision ?? ''}`,
    )
    .join('\n');
  const [result, setResult] = useState<{ key: string; changed: string[] }>({
    key: '',
    changed: [],
  });
  useEffect((): (() => void) => {
    let live = true;
    const items = key
      .split('\n')
      .filter(Boolean)
      .map((line: string): { document: string; revision: string } => {
        const at = line.lastIndexOf('@');
        return { document: line.slice(0, at), revision: line.slice(at + 1) };
      })
      .filter((item: { revision: string }): boolean => item.revision !== '');
    void (async (): Promise<void> => {
      const changed: string[] = [];
      const connection = await connectionGateway.getState();
      if (connection.ok && connection.data.status === 'connected')
        for (const item of items.slice(0, 8)) {
          const current = await documentsGateway.content({
            connectionId: connection.data.connectionId,
            document: item.document,
          });
          if (current.ok && current.data.revision !== item.revision)
            changed.push(item.document);
        }
      if (live) setResult({ key, changed });
    })();
    return (): void => {
      live = false;
    };
  }, [key]);
  return {
    changed: result.key === key ? result.changed : [],
    checked: result.key === key,
  };
}
