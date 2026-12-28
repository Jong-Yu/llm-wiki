import type { OntologyDraftKind } from './ontologyWorkspace';
import type { CorrectionBasis } from './ontologyMap.types';

export type OntologyDraft = {
  key: string;
  kind: OntologyDraftKind;
  basis: CorrectionBasis;
  /** 관계선 창의 ‘정정 후 수용’·‘반려’로 연 검토는 그 결과를 미리 고릅니다. */
  action?: 'accept' | 'edit' | 'reject';
};
