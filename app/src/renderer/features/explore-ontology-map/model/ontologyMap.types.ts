import type {
  DocumentKnowledge,
  KnowledgeClaim,
  KnowledgeEntity,
  KnowledgeValue,
} from '@contracts/knowledge.contract';
import type { WorkspaceScope } from '@contracts/workspace.contract';
import type {
  OntologyMapConcept,
  OntologyMapEdge,
  OntologyMapSourceAnchor,
  OntologyNeighborPage,
} from '@contracts/ontologyExploration.contract';

export type OntologyScope = WorkspaceScope & {
  displayName?: string;
  connectionId: string;
  permissions: string[];
};
export type OntologyFailure = {
  code: string;
  message: string;
  status?: number;
  retry?: 'none' | 'read_again' | 'same_basis' | 'reconcile';
  cleanupWarningCount?: number;
};
export type OntologyOutcome<T> =
  | { ok: true; data: T }
  | { ok: false; error: OntologyFailure };
export type OntologySnapshot = {
  scope: OntologyScope;
  documents: DocumentKnowledge[];
  nextCursor: string | null;
  incomplete: boolean;
  skipped: string[];
};
export type MapConcept = {
  key: string;
  document: string;
  entity: KnowledgeEntity;
  relationCount?: number;
  /** 전체 원문이 아닌 위치 요약이며 개체 조회·주제 추가의 대상으로 쓰지 않습니다. */
  sourceAnchor?: OntologyMapSourceAnchor;
};
/** 지도는 관계 끝점과 표시 정보만 사용하며 저장·검토에는 전체 주장을 따로 읽습니다. */
export type MapEdge = {
  key: string;
  document: string;
  subject: string;
  object: string | null;
  label: string;
  origin: 'machine' | 'expert' | 'candidate';
  collection: KnowledgeClaim['collection'];
  /** 한정어를 포함한 접근성 설명이며 원문 주장의 의미를 단순화하지 않습니다. */
  description?: string;
};
export type MapAssertion = MapEdge & {
  value: KnowledgeValue;
  claim: KnowledgeClaim | null;
  knowledge: DocumentKnowledge;
};
export type OntologyGraph = {
  concepts: MapConcept[];
  assertions: MapAssertion[];
};
export type OntologyCanvasGraph = {
  concepts: MapConcept[];
  assertions: MapEdge[];
};
export type CorrectionBasis = {
  scope: OntologyScope;
  assertion: MapAssertion;
  body: string;
};
export type CorrectionReceipt = {
  eventId: string;
  stateRevision: string;
  cleanupWarningCount: number;
};

/** 탐색 지도에 올린 주제 하나와 지금까지 읽은 그 관계입니다. */
export type ExplorationSeed = {
  concept: OntologyMapConcept;
  concepts: OntologyMapConcept[];
  anchors: OntologyMapSourceAnchor[];
  edges: OntologyMapEdge[];
  cursor: string | null;
  /** 확장 자료와 직접 관계의 이어 읽기 진도를 분리합니다. */
  expansion?: { incomplete: boolean; directRead: number };
  total: number;
  coverage?: OntologyNeighborPage['coverage'];
  stale: boolean;
  /** 관계를 읽을 때 관측한 전체 검색 색인 기준이며 이웃 cursor의 문서 해시와 구분합니다. */
  indexRevision: string | null;
};
