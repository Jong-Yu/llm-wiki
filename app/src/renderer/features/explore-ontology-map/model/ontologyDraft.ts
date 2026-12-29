import type { OntologyDraftKind } from './ontologyWorkspace';
import type { CorrectionBasis } from './ontologyMap.types';

/** 관계선 창의 ‘정정 후 수용’·‘반려’가 검토를 열며 미리 고르는 결과입니다. */
export type ReviewStart = 'accept' | 'edit' | 'reject';

export type OntologyDraft = {
  key: string;
  kind: OntologyDraftKind;
  basis: CorrectionBasis;
  action?: ReviewStart;
};
