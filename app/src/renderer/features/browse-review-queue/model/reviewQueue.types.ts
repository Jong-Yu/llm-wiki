export type ReviewQueueState = 'unreviewed' | 'defer' | 'pending';
export type ReviewQueueKind =
  | 'document_claim'
  | 'pending_document_event'
  | 'document_graph'
  | 'correspondence_judgment'
  /** 할 일 조회에 포함된 본인의 내용 확인 알림입니다. */
  | 'content_check';
/** 할 일 화면의 종류 거르기입니다(시안 TodoInbox). */
export type TodoKind = 'relation' | 'content' | 'extract';

export type ReviewQueueItem = {
  key: string;
  /** 현재 조회에서 필터를 적용하기 전의 순번입니다. 저장 키로 쓰지 않습니다. */
  displayNumber?: string;
  sourceTitle?: string;
  kind: ReviewQueueKind;
  status: ReviewQueueState;
  statusLabel: string;
  title: string;
  excerpt?: string;
  detail: string;
  evidence?: { quote: string; location: string | null };
  reference: string;
  /** document_claim 항목의 주장 ID(검토 위젯이 대상 주장을 찾는 데 씁니다). */
  claimId?: string;
  document: string | null;
  href: string | null;
  actionLabel: string | null;
  /** 알림처럼 시각이 있는 항목만 채웁니다. */
  time?: string;
};

export type ReviewQueueSkipped = {
  kind: string;
  reference: string;
  code: string;
};

export type ReviewQueuePage = {
  scopeKey: string;
  items: ReviewQueueItem[];
  nextCursor: string | null;
  totalItems: number;
  snapshotRevision: string;
  scopeComplete: boolean;
  complete: boolean;
  truncated: boolean;
  skipped: ReviewQueueSkipped[];
  requiresRefresh: boolean;
  messages: string[];
  hiddenCorrespondenceCount: number;
  /** 할 일 묶음 조회에서 서버가 전체를 센 종류별 개수입니다(문서·글자 거르기 적용 뒤). */
  kindCounts: Record<TodoKind | 'all', number>;
  /** 서버가 센 문서 칩입니다(글자 거르기만 적용). */
  documents: { path: string; count: number }[];
  /** 이 작업 공간에서 관계 판단을 할 수 있는지입니다(없으면 할 일 맨 위에 권한 안내를 보입니다). */
  canJudge?: boolean;
};
