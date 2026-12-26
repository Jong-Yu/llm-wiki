export type DocumentTaskState =
  | 'ready'
  | 'running'
  | 'failed'
  | 'partial'
  | 'review'
  | 'unconfirmed'
  | 'complete'
  | 'stopped';

export type DocumentTaskAction =
  | 'refresh'
  | 'retry-conversion'
  | 'stop-conversion'
  | 'prepare'
  | 'execute';
export type DocumentTaskStepState =
  | 'complete'
  | 'current'
  | 'failed'
  | 'waiting'
  | 'ready'
  | 'unconfirmed'
  | 'review'
  | 'stopped'
  | 'unavailable';
export type DocumentTaskStage = 'convert' | 'wiki' | 'ontology';
export type DocumentTaskStep = {
  id: DocumentTaskStage;
  title: string;
  state: DocumentTaskStepState;
  note: string;
  /** 현재 결과 저장 또는 해당 단계의 실패·중단 보고 시각입니다. */
  recordedAt?: string;
};
/** 수량은 변환기의 convert 기록이며 내용 정확도나 전체 등록 완료율이 아닙니다. */
export type DocumentTaskMeasurement = {
  completed: number;
  total: number | null;
  percent: number | null;
  remaining: number | null;
  unit: string;
};
export type DocumentTaskResult = {
  document: string;
  title: string;
  ontology: boolean;
  current: boolean;
};
export type DocumentTaskAttemptView = {
  id: string;
  title: string;
  state: string;
  startedAt: string | null;
  message: string;
  codes: readonly string[];
};

/** 조회한 기록을 화면에만 투영하며 저장·실행 payload로 되돌리지 않습니다. */
export type DocumentTaskView = {
  inputLimited?: boolean;
  id: string;
  detailPath: string;
  title: string;
  fileName: string;
  /** 원본 형식을 확인한 경우에만 문서별 단계를 구분합니다. */
  format?: string;
  sourceId: string;
  sourceVersion: string;
  updatedAt: string;
  attemptCount: number;
  state: DocumentTaskState;
  status: string;
  progress: string | null;
  jobId: string | null;
  steps: readonly DocumentTaskStep[];
  activeStep: DocumentTaskStage;
  completedStepCount: number;
  completionLabel: string;
  measurement: DocumentTaskMeasurement | null;
  operation: { title: string; note: string };
  explanation: { title: string; body: string; next: string };
  results: readonly DocumentTaskResult[];
  hasPreviousResults: boolean;
  attempts: readonly DocumentTaskAttemptView[];
  warnings: readonly string[];
  /** 읽지 못했거나 확인이 필요한 부분이 있어 가릴 값이 있는지 모릅니다. */
  hasUnreadParts: boolean;
  /** 보관한 원본은 그대로이고 변환한 글에서만 값을 가렸습니다. */
  maskedInConversion: boolean;
  cleanupWarningCount?: number;
  /** 본문은 저장됐지만 저장할 때 작성 기록을 확정하지 못했습니다. */
  authorshipPending?: boolean;
  textReviewScopes: readonly string[];
  textReviewUnits: readonly { label: string; content: string }[];
  primaryAction: { id: DocumentTaskAction; label: string } | null;
};

export type DocumentTaskStatusFilter =
  | 'all'
  | 'running'
  | 'attention'
  | 'ready'
  | 'complete';

/** 열람·읽음 여부는 해결이 필요한 상태의 판정에 사용하지 않습니다. */
export function documentTaskNeedsAttention(task: DocumentTaskView): boolean {
  return (
    task.textReviewScopes.length > 0 ||
    ['failed', 'partial', 'review', 'unconfirmed', 'stopped'].includes(
      task.state,
    )
  );
}

/** 목록 필터는 상태를 바꾸지 않고 표시 범위만 좁힙니다. */
export function matchesDocumentTaskStatus(
  task: DocumentTaskView,
  filter: DocumentTaskStatusFilter,
): boolean {
  if (filter === 'all') return true;
  if (filter === 'attention') return documentTaskNeedsAttention(task);
  return task.state === filter;
}
