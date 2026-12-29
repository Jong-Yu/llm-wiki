import { sessionScope } from '@contracts/access.contract';
import type { AnalysisJob } from '@contracts/analysis.contract';
import { questionSaveUncertain } from '@contracts/questionRuns.contract';
import type {
  QuestionSession,
  QuestionDetail,
} from '@contracts/questionRuns.contract';
import { sameAccess } from '@contracts/connection.contract';
import { sourcesGateway } from '@renderer/platform/sources';
import { analysisGateway } from '@renderer/platform/analysis';
import { questionRunsGateway } from '@renderer/platform/questionRuns';
import { knowledgeComparisonsGateway } from '@renderer/platform/knowledgeComparisons';
import { connectionGateway } from '@renderer/platform/connection';

export type SessionItem = {
  id: string;
  kind: 'analysis' | 'question' | 'comparison';
  title: string;
  status: string;
  target: string;
  href: string | null;
  /** 서버가 기록한 생성 시각이며 없으면 표시하지 않습니다. */
  createdAt?: string;
};
export type SessionFilter = {
  sourceId: string | null;
  sourceVersion: string | null;
  document: string | null;
};
export type SessionCursors = Record<SessionItem['kind'], string | null>;
export type SessionPage = {
  items: SessionItem[];
  cursors: SessionCursors;
  hasGaps: boolean;
  messages: string[];
};
/** 한 종류의 목록에서 읽은 항목과 다음 커서·빠진 범위입니다. */
type SessionPart = {
  items: SessionItem[];
  cursor: string | null;
  hasGaps: boolean;
  messages: string[];
};
type AnalysisList = Awaited<ReturnType<typeof analysisGateway.list>>;
type QuestionList = Awaited<ReturnType<typeof questionRunsGateway.list>>;
type ComparisonList = Awaited<
  ReturnType<typeof knowledgeComparisonsGateway.list>
>;

/** 접근 거부는 부분 조회와 분리해 이미 표시한 목록도 숨기도록 전달합니다. */
export class SessionScopeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SessionScopeError';
  }
}

/** 응답·예외의 명시 권한 오류만 분류하며 일반 연결 장애를 권한 변경으로 추정하지 않습니다. */
export function throwIfScopeError(value: unknown): void {
  if (value instanceof SessionScopeError) throw value;
  if (!value || typeof value !== 'object') return;
  const code =
    'code' in value && typeof value.code === 'string' ? value.code : '';
  const status =
    'status' in value && typeof value.status === 'number' ? value.status : null;
  if (
    status !== 401 &&
    status !== 403 &&
    ![
      'forbidden',
      'unauthorized',
      'scope_changed',
      'connection_changed',
      'access_changed',
      'policy_changed',
      'connection_required',
    ].includes(code)
  )
    return;
  throw new SessionScopeError(
    'message' in value && typeof value.message === 'string'
      ? value.message
      : '접근 범위가 변경되었습니다. 현재 연결을 다시 확인해 주세요.',
  );
}

/** 성공 자료를 그대로 반환하고 접근 거부는 일반 업무 오류와 구분해 전달합니다. */
export function unwrapSessionResult<T>(
  result:
    | { ok: true; data: T }
    | { ok: false; error: { message: string; code?: string; status?: number } },
): T {
  if (!result.ok) {
    throwIfScopeError(result.error);
    throw new Error(result.error.message);
  }
  return result.data;
}

/** 공개 연결 상태에서 현재 인증 주체와 관점을 고정합니다. */
export async function readSessionScope(): Promise<QuestionSession> {
  const result = await connectionGateway
    .getState()
    .catch((cause: unknown): never => {
      throwIfScopeError(cause);
      throw cause;
    });
  const state = unwrapSessionResult(result);
  if (state.status !== 'connected' || !state.selection)
    throw new SessionScopeError('작업 공간에 연결한 뒤 다시 확인해 주세요.');
  const membership = state.workspaces.find(
    (item: (typeof state.workspaces)[number]): boolean =>
      item.id === state.selection?.tenant,
  );
  if (!membership?.permissions.includes('read'))
    throw new SessionScopeError(
      '현재 작업 공간의 조회 권한을 확인할 수 없습니다.',
    );
  return {
    connectionId: state.connectionId,
    expectedScope: sessionScope(state, state.selection),
  };
}

/** 늦게 도착한 응답을 다른 계정·공간의 현재 결과로 표시하지 않습니다. */
export async function assertSessionScope(
  scope: QuestionSession,
): Promise<void> {
  const current = await readSessionScope();
  if (
    scope.connectionId !== current.connectionId ||
    !sameAccess(scope.expectedScope, current.expectedScope)
  )
    throw new SessionScopeError(
      '연결 또는 작업 공간이 변경되었습니다. 현재 범위에서 다시 조회해 주세요.',
    );
}

export type AnalysisSource = { version: number; createdAt: string };

/** 분석 당시 판본과 원본 해시가 모두 같은 경우만 판본 번호와 등록 시각을 돌려줍니다. */
export async function readAnalysisSource(
  session: QuestionSession,
  ref: AnalysisJob['source_ref'],
): Promise<AnalysisSource | null> {
  const result = await sourcesGateway.versions({
    connectionId: session.connectionId,
    sourceId: ref.source_id,
  });
  await assertSessionScope(session);
  const page = unwrapSessionResult(result);
  const expected = session.expectedScope;
  if (
    page.connectionId !== session.connectionId ||
    !sameAccess(page.access, expected)
  )
    throw new SessionScopeError(
      '원본의 접근 범위가 변경되었습니다. 다시 확인해 주세요.',
    );
  if (page.sourceId !== ref.source_id) return null;
  const index = page.versions.findIndex(
    (version: (typeof page.versions)[number]): boolean =>
      version.sourceVersion === ref.source_version &&
      version.sourceSha256 === ref.source_sha256 &&
      version.sizeBytes === ref.size_bytes,
  );
  const item = page.versions[index];
  return item && Number.isFinite(Date.parse(item.createdAt))
    ? { version: index + 1, createdAt: item.createdAt }
    : null;
}

/** 작업 영수증·서버 보고·대기 상태를 구분하고 조회만으로 실행을 시작하지 않습니다. */
export function analysisStatus(job: AnalysisJob): string {
  const result = job.result_summary.status;
  if (result === 'pending_reconcile') return '저장 결과 확인 필요';
  if (result === 'complete') return '완료';
  if (job.state === 'cancelled') return '취소됨';
  if (job.reported_status === 'failed') return '실패';
  if (job.reported_status === 'stopped') return '중단됨';
  if (job.reported_status === 'blocked') return '진행 조건 확인 필요';
  if (job.lease_status === 'active') return '실행 중';
  if (result === 'partial') return '일부 완료';
  if (result === 'rejected') return '결과 거부됨';
  return job.state === 'awaiting_cli' ? '실행 대기' : '진행 확인 필요';
}

/** 질문의 저장 미확인 상태를 일반 완료와 구분합니다. */
export function questionStatus(detail: QuestionDetail): string {
  if (
    questionSaveUncertain(detail) ||
    detail.receipts.some(
      (receipt: QuestionDetail['receipts'][number]): boolean =>
        receipt.state === 'pending_reconcile',
    )
  )
    return '저장 결과 확인 필요';
  if (detail.local.status === 'stopping') return '중단 중';
  if (
    detail.local.status === 'running' ||
    (detail.status === 'running' && detail.leaseStatus === 'active')
  )
    return '실행 중';
  if (detail.status === 'running') return '진행 확인 필요';
  const labels: Record<QuestionDetail['status'], string> = {
    queued: '실행 대기',
    running: '실행 중',
    complete: '완료',
    failed: '실패',
    cancelled: '취소됨',
  };
  return labels[detail.status];
}

/** 관련 지식 찾기 기록의 상태를 화면 이름으로 바꿉니다. */
function comparisonStatus(
  status: 'running' | 'complete' | 'incomplete',
): string {
  if (status === 'running') return '실행 중';
  return status === 'complete' ? '완료' : '일부 완료';
}

/** 질문 뒤에 붙는 양식·첨부 안내는 줄을 바꿔 시작하므로 사용자가 쓴 첫 줄만 짧은 제목으로 씁니다. */
export function questionTitle(content: string): string {
  const first =
    content
      .trim()
      .split(/[\r\n]/u, 1)[0]
      ?.trim() ?? '';
  return Array.from(first).slice(0, 90).join('');
}

/** 이번에 읽지 않은 종류이며 빠진 자료로 세지 않습니다. */
const skippedPart: SessionPart = {
  items: [],
  cursor: null,
  hasGaps: false,
  messages: [],
};

/** 목록을 읽지 못한 종류는 빈 성공 대신 빠진 범위로 남깁니다. */
function failedPart(message: string): SessionPart {
  return { items: [], cursor: null, hasGaps: true, messages: [message] };
}

/** 고른 원본·판본·문서와 일치하는 분석 작업만 남깁니다. */
function matchesFilter(job: AnalysisJob, filter: SessionFilter): boolean {
  return (
    (!filter.sourceId || job.source_ref.source_id === filter.sourceId) &&
    (!filter.sourceVersion ||
      job.source_ref.source_version === filter.sourceVersion) &&
    (!filter.document ||
      job.targets.some(
        (target: AnalysisJob['targets'][number]): boolean =>
          target.document === filter.document,
      ))
  );
}

function analysisPart(
  result: PromiseSettledResult<AnalysisList | null>,
  filter: SessionFilter,
): SessionPart {
  if (result.status === 'rejected')
    return failedPart('분석 작업 목록을 읽지 못했습니다.');
  if (!result.value) return skippedPart;
  if (!result.value.ok) return failedPart(result.value.error.message);
  const page = result.value.data;
  const messages: string[] = [];
  if (page.requiresRefresh)
    messages.push('분석 목록이 변경되었습니다. 새로고침해 다시 확인해 주세요.');
  if (page.skippedCount)
    messages.push(`읽지 못한 분석 작업 ${page.skippedCount}개`);
  const items: SessionItem[] = [];
  for (const job of page.items) {
    if (!matchesFilter(job, filter)) continue;
    const documents = job.targets
      .map((target: AnalysisJob['targets'][number]): string => target.document)
      .join(', ');
    items.push({
      id: job.job_id,
      kind: 'analysis',
      title: job.registration?.title ?? (documents || '원본 분석'),
      status: analysisStatus(job),
      target: documents || '등록 원본',
      href: `/jobs?jobId=${encodeURIComponent(job.job_id)}`,
      createdAt: job.created_at,
    });
  }
  return {
    items,
    cursor: page.requiresRefresh ? null : page.nextCursor,
    hasGaps:
      (!page.complete && page.nextCursor === null) ||
      page.truncated ||
      page.skippedCount > 0 ||
      page.requiresRefresh,
    messages,
  };
}

/** 질문 하나의 상세를 읽고 접근 거부가 아닌 실패는 이동할 수 없는 항목으로 남깁니다. */
async function questionItem(
  scope: QuestionSession,
  item: { id: string; title: string; created_at: string },
): Promise<SessionItem> {
  const unreadable = (status: string, target: string): SessionItem => ({
    id: item.id,
    kind: 'question',
    title: questionTitle(item.title),
    status,
    target,
    href: null,
    createdAt: item.created_at,
  });
  try {
    const result = await questionRunsGateway.read({
      ...scope,
      questionRunId: item.id,
    });
    if (!result.ok) {
      throwIfScopeError(result.error);
      return unreadable('대상 확인 불가', result.error.message);
    }
    return {
      id: item.id,
      kind: 'question',
      title: questionTitle(result.data.question),
      status: questionStatus(result.data),
      target: 'AI 대화',
      href: `/chat?conversationId=${encodeURIComponent(result.data.conversationId)}&questionRunId=${item.id}`,
      createdAt: item.created_at,
    };
  } catch (cause: unknown) {
    throwIfScopeError(cause);
    return unreadable('조회 실패', '현재 연결을 확인한 뒤 다시 조회해 주세요.');
  }
}

async function questionPart(
  result: PromiseSettledResult<QuestionList | null>,
  scope: QuestionSession,
): Promise<SessionPart> {
  if (result.status === 'rejected')
    return failedPart('질문 작업 목록을 읽지 못했습니다.');
  if (!result.value) return skippedPart;
  if (!result.value.ok) return failedPart(result.value.error.message);
  const page = result.value.data;
  const items: SessionItem[] = [];
  // 많은 작업을 한꺼번에 재조회하지 않도록 상세 읽기의 동시 수를 제한합니다.
  for (let offset = 0; offset < page.items.length; offset += 4)
    items.push(
      ...(await Promise.all(
        page.items
          .slice(offset, offset + 4)
          .map((item: (typeof page.items)[number]): Promise<SessionItem> =>
            questionItem(scope, item),
          ),
      )),
    );
  return {
    items,
    cursor: page.nextCursor,
    // 현재 질문 계약의 incomplete는 complete/truncated/skipped만 반영하며 커서는 별도입니다.
    hasGaps:
      page.incomplete ||
      items.some((item: SessionItem): boolean => item.href === null),
    messages: [],
  };
}

function comparisonPart(
  result: PromiseSettledResult<ComparisonList | null>,
): SessionPart {
  if (result.status === 'fulfilled' && !result.value) return skippedPart;
  if (result.status === 'rejected' || !result.value?.ok)
    return failedPart('관련 지식 찾기 기록을 읽지 못했습니다.');
  const page = result.value.data;
  // 이어 읽을 커서가 있으면 "더 불러오기"로 해결되므로 빠진 자료로 세지 않습니다.
  const unreadable = page.incomplete && page.nextCursor === null;
  return {
    items: page.items.map((item: (typeof page.items)[number]): SessionItem => ({
      id: item.id,
      kind: 'comparison',
      title: item.document,
      status: comparisonStatus(item.status),
      target: item.document,
      href: `/sessions?comparisonId=${encodeURIComponent(item.id)}&document=${encodeURIComponent(item.document)}`,
      createdAt: item.created_at,
    })),
    cursor: page.nextCursor,
    hasGaps: unreadable,
    messages: unreadable ? ['관련 지식 찾기 기록 일부를 읽지 못했습니다.'] : [],
  };
}

/** 서버에 저장된 분석과 질문의 한 페이지를 읽고 각각의 불완전 범위를 남깁니다. */
export async function readSessionPage(
  scope: QuestionSession,
  filter: SessionFilter,
  cursors: SessionCursors | null,
): Promise<SessionPage> {
  const includeQuestions = !filter.sourceId && !filter.document;
  const results = await Promise.allSettled([
    cursors === null || cursors.analysis
      ? analysisGateway.list({
          connectionId: scope.connectionId,
          sourceId: filter.sourceId,
          cursor: cursors?.analysis ?? null,
        })
      : Promise.resolve(null),
    includeQuestions && (cursors === null || cursors.question)
      ? questionRunsGateway.list({
          ...scope,
          cursor: cursors?.question ?? null,
        })
      : Promise.resolve(null),
    includeQuestions && (cursors === null || cursors.comparison)
      ? knowledgeComparisonsGateway.list({
          ...scope,
          document: null,
          jobId: null,
          cursor: cursors?.comparison ?? null,
        })
      : Promise.resolve(null),
  ]);
  // 한 목록의 접근 거부를 다른 목록의 성공이나 이전 페이지로 가리지 않습니다.
  for (const result of results) {
    if (result.status === 'rejected') throwIfScopeError(result.reason);
    else if (result.value?.ok === false) throwIfScopeError(result.value.error);
  }
  const analysis = analysisPart(results[0], filter);
  const question = await questionPart(results[1], scope);
  const comparison = comparisonPart(results[2]);
  await assertSessionScope(scope);
  const parts = [analysis, question, comparison];
  return {
    items: parts.flatMap((part: SessionPart): SessionItem[] => part.items),
    cursors: {
      analysis: analysis.cursor,
      question: question.cursor,
      comparison: comparison.cursor,
    },
    hasGaps: parts.some((part: SessionPart): boolean => part.hasGaps),
    messages: parts.flatMap((part: SessionPart): string[] => part.messages),
  };
}
