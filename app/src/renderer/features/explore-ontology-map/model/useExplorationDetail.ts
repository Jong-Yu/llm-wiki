import { useEffect, useEffectEvent, useState } from 'react';
import type { DocumentKnowledge } from '@contracts/knowledge.contract';
import { invalidatesScope } from '../api/ontologyScope.api';
import { reloadOntologyDocument } from '../api/ontologyMap.api';
import type { OntologyFailure, OntologyScope } from './ontologyMap.types';

export type ExplorationDetail = {
  knowledge: DocumentKnowledge | null;
  error: OntologyFailure | null;
  loading: boolean;
};
type LoadedDetail = ExplorationDetail & { key: string; scope: OntologyScope };

type UseExplorationDetailOptions = {
  scope: OntologyScope | null;
  /** 고른 항목이 없으면 비어 있습니다. */
  document: string | undefined;
  revision: string | null | undefined;
  detailKey: string;
  onScopeLost: () => void;
};

const waiting: ExplorationDetail = {
  knowledge: null,
  error: null,
  loading: true,
};

/** 고른 항목의 문서를 읽습니다. 지도와 같은 판본만 쓰며 늦은 응답을 다른 선택에 적용하지 않습니다. */
export function useExplorationDetail({
  scope,
  document,
  revision,
  detailKey,
  onScopeLost,
}: UseExplorationDetailOptions): ExplorationDetail | null {
  const [detail, setDetail] = useState<LoadedDetail | null>(null);
  // 권한 범위가 바뀌면 이전 범위에서 읽은 문서 내용을 들고 있지 않습니다.
  if (detail && detail.scope !== scope) setDetail(null);
  const scopeLost = useEffectEvent(onScopeLost);
  useEffect((): (() => void) | undefined => {
    if (!scope || !document || !revision) return undefined;
    let current = true;
    void reloadOntologyDocument(document, scope).then(
      (result: Awaited<ReturnType<typeof reloadOntologyDocument>>): void => {
        if (!current) return;
        const base = { key: detailKey, scope, loading: false };
        if (!result.ok) {
          setDetail({ ...base, knowledge: null, error: result.error });
          if (invalidatesScope(result.error)) scopeLost();
        } else if (result.data.stateRevision === revision)
          setDetail({ ...base, knowledge: result.data, error: null });
        else
          setDetail({
            ...base,
            knowledge: null,
            error: {
              code: 'catalog_changed',
              message:
                '문서가 변경되었습니다. 이 개념의 연결을 새로 불러와 주세요.',
            },
          });
      },
    );
    return (): void => {
      current = false;
    };
  }, [scope, document, revision, detailKey]);
  if (!document) return null;
  return detail?.key === detailKey && detail.scope === scope ? detail : waiting;
}
