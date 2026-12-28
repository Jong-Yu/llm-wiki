import type { OntologyDraft } from '../model/ontologyDraft';
import type { JSX } from 'react';
import { Button as KitButton } from '@renderer/shared/ui/kit';
import styles from './OntologyMapWorkspace.module.scss';

type OntologyDraftShelfProps = {
  drafts: OntologyDraft[];
  navigateTo: (
    values: Record<string, string | null>,
    replace?: boolean,
  ) => void;
  scopeDocument: string | null;
};

/** 닫아 둔 작성·검토 초안으로 돌아가는 목록입니다. */
export function OntologyDraftShelf({
  drafts,
  navigateTo,
  scopeDocument,
}: OntologyDraftShelfProps): JSX.Element {
  return (
    <details className={styles.draftNotice}>
      <summary>보관한 작성·검토 {drafts.length}개</summary>
      {drafts.map((draft: OntologyDraft): JSX.Element => (
        <KitButton
          variant="outline"
          size="sm"
          key={draft.key}
          type="button"
          onClick={(): void =>
            navigateTo({
              view: draft.kind === 'relation-new' ? 'relation-new' : 'detail',
              document: draft.basis.assertion.document,
              path: scopeDocument ? draft.basis.assertion.document : null,
              claim: draft.basis.assertion.claim?.claim_id || null,
              concept: null,
              mode: draft.kind === 'relation-new' ? null : draft.kind,
              saved: null,
            })
          }
        >
          {draft.basis.assertion.document} ·{' '}
          {draft.kind === 'relation-new'
            ? '새 관계'
            : draft.kind === 'edit'
              ? '원문 정정'
              : '검토'}{' '}
          · {draft.basis.assertion.label}
        </KitButton>
      ))}
    </details>
  );
}
