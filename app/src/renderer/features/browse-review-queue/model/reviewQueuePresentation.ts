import { claimTitle } from '@renderer/domains/ontology';
import type { KnowledgeJson } from '@contracts/knowledge.contract';
import type { TodoRead } from '../api/reviewQueue.api';
import type {
  ReviewQueueResponseItem,
  TodoResponseItem,
} from './reviewQueue.schema';
import type {
  ReviewQueueItem,
  ReviewQueueKind,
  ReviewQueuePage,
  TodoKind,
} from './reviewQueue.types';

/** 목록 한 줄에 보이는 짧은 추출 상태입니다. */
function graphStatusTitle(status: string): string {
  switch (status) {
    case 'stale':
      return '원문이 바뀌어 관계를 다시 추출해야 함';
    case 'missing':
      return '관계 추출 전';
    case 'ready':
      return '추출 결과 확인 가능';
    default:
      return '추출 결과 확인 필요';
  }
}

/** 저장된 인용의 전체파일 기준 줄 위치를 읽기 쉽게 표시합니다. */
function evidenceLocation(
  value: KnowledgeJson | undefined,
): string | undefined {
  if (
    value === null ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    !value.quote ||
    typeof value.quote !== 'string'
  )
    return undefined;
  const start = value.start_line;
  const end = value.end_line;
  return typeof start === 'number' &&
    Number.isInteger(start) &&
    start > 0 &&
    typeof end === 'number' &&
    Number.isInteger(end) &&
    end >= start
    ? `원문 ${start === end ? `${start}줄` : `${start}–${end}줄`}`
    : undefined;
}

/** 서버가 판별한 종류와 근거를 기존 문서 검토·재추출 주소에 연결합니다. */
function presentItem(item: ReviewQueueResponseItem): ReviewQueueItem {
  const base = {
    key: item.key,
    kind: item.kind,
    status: item.status,
    reference: item.ref.reference,
    statusLabel:
      item.status === 'unreviewed'
        ? '판단 대기'
        : item.status === 'defer'
          ? '보류'
          : '다시 검토',
  };
  if (item.kind === 'correspondence_judgment')
    return {
      ...base,
      title: '문서 대응 판단',
      detail:
        '문서 대응 메뉴가 숨겨져 있습니다. 이 항목은 검토 대상 건수에 포함됩니다.',
      document: null,
      href: null,
      actionLabel: null,
    };
  const document = item.ref.reference;
  const path = encodeURIComponent(document);
  if (item.kind === 'document_graph') {
    const stale = item.graph_status === 'stale';
    // 시안 TD-04: 목록 제목은 추출 상태 한 줄, 상세 제목은 문서 이름입니다.
    return {
      ...base,
      document,
      title: graphStatusTitle(item.graph_status),
      href: `/document?path=${path}`,
      actionLabel: stale ? '관계 다시 추출' : '관계 추출',
    };
  }
  if (item.kind === 'pending_document_event')
    return {
      ...base,
      document,
      statusLabel: '이전 기준 판단',
      title: '이전 기준의 검토 기록',
      detail: '현재 기준에 적용되지 않은 검토 기록입니다.',
      href: `/ontology?path=${path}&view=reviews`,
      actionLabel: '과거 검토 기록',
    };
  // 관계 판단은 오른쪽 판단 화면이 상세를 대신하므로 목록에 보이는 값만 만듭니다.
  return {
    ...base,
    document,
    claimId: item.claim.claim_id,
    title: claimTitle(item.claim, item).title,
    evidenceLocation: evidenceLocation(
      item.claim.reviewed_value.evidence ?? item.claim.value.evidence,
    ),
    href: null,
    actionLabel: null,
  };
}

/** 할 일 묶음 조회 한 쪽을 화면 항목으로 바꿉니다. 내용 확인은 등록 알림 화면으로 엽니다. */
export function presentTodo({
  todo: value,
  scopeKey,
  canJudge,
}: TodoRead): ReviewQueuePage {
  const items = value.items.map((item: TodoResponseItem): ReviewQueueItem => {
    if (item.kind === 'content_check')
      return {
        key: item.key,
        kind: 'content_check',
        status: 'unreviewed',
        statusLabel: '확인 필요',
        displayNumber: item.display_number,
        title: item.warning_count
          ? `확인이 필요한 구간 ${item.warning_count}개`
          : '변환 내용 확인',
        sourceTitle: item.title || '등록 중인 원본',
        detail:
          '변환한 내용이 원본과 맞는지 확인해야 등록을 이어 갈 수 있습니다.',
        reference: item.workflow_id,
        document: null,
        href: `/documents?${new URLSearchParams({ workflowId: item.workflow_id })}`,
        actionLabel: '내용 확인 열기',
        ...(item.time ? { time: item.time } : {}),
      };
    return {
      ...presentItem(item),
      displayNumber: item.display_number,
      ...(item.time ? { time: item.time } : {}),
    };
  });
  const messages: string[] = [];
  if (!value.scope_complete)
    messages.push(
      '일부 자료를 확인하지 못했습니다. 조회된 항목만으로 할 일이 없다고 판단할 수 없습니다.',
    );
  if (value.truncated)
    messages.push(
      '조회 한도에 도달했습니다. 일부 할 일은 이 목록에 포함되지 않았습니다.',
    );
  if (value.documents_truncated)
    messages.push('문서 칩은 할 일이 많은 문서 50개까지만 보입니다.');
  return {
    scopeKey,
    items,
    nextCursor: value.next_cursor,
    totalItems: value.total_items,
    snapshotRevision: value.snapshot_revision,
    scopeComplete: value.scope_complete,
    truncated: value.truncated,
    skipped: value.skipped,
    requiresRefresh: value.requires_refresh,
    messages,
    kindCounts: value.kind_counts,
    canJudge,
  };
}

/** 서버 항목의 종류를 주장·과거 판단·추출 상태·문서 대응으로 구별합니다. */
export function reviewQueueKindLabel(kind: string): string {
  switch (kind) {
    case 'document_claim':
      return '관계 판단';
    case 'content_check':
      return '내용 확인';
    case 'pending_document_event':
      return '이전 검토';
    case 'document_graph':
      return '추출 상태';
    case 'correspondence_judgment':
      return '문서 간 대응';
    default:
      return '검토 대상';
  }
}

/** 서버 항목 종류를 할 일 화면의 세 갈래(관계 판단·내용 확인·추출 상태)로 나눕니다. */
export function todoKind(kind: ReviewQueueKind): TodoKind {
  if (kind === 'content_check') return 'content';
  if (kind === 'document_graph') return 'extract';
  return 'relation';
}

/** 조회하지 못한 원인을 표시하며 누락을 검토할 항목 없음으로 해석하지 않습니다. */
export function reviewQueueSkippedReason(code: string): string {
  if (code.endsWith('limit')) return '조회 한도에 도달했습니다';
  switch (code) {
    case 'not_found':
      return '대상을 찾을 수 없습니다';
    case 'permission_denied':
      return '대상을 읽을 수 없습니다';
    case 'missing_dependency':
      return '관련 문서나 판단을 확인하지 못했습니다';
    case 'review_corrupt':
    case 'ontology_corrupt':
    case 'correspondence_corrupt':
    case 'invalid_stored_input':
      return '보관된 자료를 확인해야 합니다';
    case 'document_too_large':
      return '문서가 조회 가능한 크기를 넘었습니다';
    case 'invalid_utf8':
      return '문서의 문자 형식을 읽을 수 없습니다';
    default:
      return '이번 조회에서 확인하지 못했습니다';
  }
}

/** 문서 거르기는 주소의 document 값이라 여기에 두지 않습니다. */
export type TodoFilter = {
  kind: TodoKind | 'all';
  query: string;
};
