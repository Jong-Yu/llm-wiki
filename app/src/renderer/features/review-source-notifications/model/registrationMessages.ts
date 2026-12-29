import type { NotificationDetail } from './notificationView';
import type { NotificationWorkflow } from '@contracts/notifications.contract';
import { conversionFailureExplanation } from '@renderer/shared/lib/sourceConversionFailure';
import { formatTimestamp } from '@renderer/shared/lib/formatTimestamp';
import type { Phase } from './useNotificationWorkflow';

/** 변환·등록에서 남은 문제를 한 문장으로 설명합니다. 문제가 없으면 null입니다. */
export function registrationContentIssue(
  detail: NotificationDetail | null,
  reviewing: boolean,
  missingContent: boolean,
): string | null {
  const state = detail?.workflow.state;
  const manifest = reviewing ? detail?.conversion?.manifest : undefined;
  const lastFailure =
    state === 'failed' || state === 'stopped'
      ? detail?.events.findLast(
          (event: NotificationDetail['events'][number]): boolean =>
            event.kind === 'failed' || event.kind === 'stopped',
        )
      : undefined;
  const known = conversionFailureExplanation([
    ...(manifest?.warnings ?? []),
    ...(lastFailure?.details?.diagnostic_codes ?? []),
  ]);
  if (known) return `${known.body} ${known.next}`;
  if (missingContent)
    return '보관된 변환 내용이 없습니다. 이 기록에는 구체적인 원인이 남아 있지 않습니다. 원본과 실행 기록을 확인해 주세요.';
  if (state === 'failed')
    return '문서 등록이 중단됐지만 이 기록에는 구체적인 실패 원인이 없습니다. 보관된 내용은 유지했습니다. 실행 기록을 확인해 주세요.';
  if (state === 'stopped')
    return '문서 등록이 중단된 상태입니다. 보관된 내용을 확인하고 등록을 이어갈 수 있습니다.';
  if (manifest?.warnings.includes('picture_content_not_read'))
    return '그림의 내용을 문자로 읽지 못했습니다. 변환된 문자는 아래에 표시했습니다. 원본과 대조해 누락된 내용을 보완해 주세요.';
  if (manifest?.complete === false)
    return '원본의 일부만 문자로 변환됐습니다. 보관된 내용을 원본과 대조해 누락된 부분을 보완해 주세요.';
  return null;
}

type RegistrationBlockerOptions = {
  canPrepare: boolean;
  readinessBlocker: string | null;
  inspected: boolean;
  draftReady: boolean;
  namedTarget: boolean;
};

/** 등록 단추를 아직 누를 수 없는 첫 번째 이유입니다. */
export function registrationBlocker({
  canPrepare,
  readinessBlocker,
  inspected,
  draftReady,
  namedTarget,
}: RegistrationBlockerOptions): string | null {
  if (!canPrepare) return '문서 쓰기 권한이 없어 등록을 이어갈 수 없습니다.';
  if (readinessBlocker) return readinessBlocker;
  if (!inspected)
    return 'AI 실행 준비를 확인하고 있습니다. 잠시 뒤에도 그대로면 오른쪽 위 새로고침을 눌러 주세요.';
  if (!draftReady)
    return '이 기기의 초안을 확인하고 있습니다. 잠시 뒤에도 그대로면 오른쪽 위 새로고침을 눌러 주세요.';
  return namedTarget ? null : '아래에 문서 저장 이름(.md)을 입력해 주세요.';
}

type RegistrationStatusOptions = {
  workflow: NotificationWorkflow | undefined;
  phase: Phase;
  changed: boolean;
  reviewing: boolean;
  contentIssue: string | null;
  recoveryMessage: string | null;
  /** 문서 전체와 구간 초안이 함께 있을 때, 이미 제출했는지 또는 마지막에 고친 쪽입니다. */
  mixed: 'submitted' | 'whole' | 'unit' | 'unknown' | null;
  restoredAt: string | null;
};

const phaseMessages: Partial<Record<NonNullable<Phase>, string>> = {
  saving: '수정한 내용을 저장하고 있습니다…',
  confirming: '등록할 내용을 확인하고 있습니다…',
  comparing: '저장할 문서와 바뀐 곳을 비교하고 있습니다…',
  continuing: '문서 등록을 이어가고 있습니다…',
  recovering: '개인 AI가 그림 속 문자를 복구하고 있습니다…',
};

/** 오류가 없을 때 화면 위쪽 한 줄에 보일 지금 상태입니다. */
export function registrationStatus({
  workflow,
  phase,
  changed,
  reviewing,
  contentIssue,
  recoveryMessage,
  mixed,
  restoredAt,
}: RegistrationStatusOptions): string {
  const complete = workflow?.state === 'complete';
  if (mixed === 'submitted')
    return complete
      ? '문서 등록이 완료되었습니다. 이전에 제출하지 않은 개별 구간 초안은 이 기기에 보존되어 있습니다.'
      : '이전에 제출한 문서 전체 내용으로 등록을 이어갑니다. 개별 구간 초안은 제출 내용을 바꾸지 않으며 완료 뒤에도 이 기기에 보존합니다.';
  if (mixed === 'unknown')
    return '문서 전체와 개별 구간의 초안이 함께 저장됐습니다. 구간 수정을 전체에 반영한 뒤 구간 초안을 취소해 주세요.';
  if (mixed)
    return `가장 최근에 고친 ${mixed === 'whole' ? '전체' : '구간'} 초안${restoredAt ? ' (' + formatTimestamp(restoredAt) + ')' : ''}을 열었습니다. 두 초안을 확인해 주세요.`;
  if (workflow?.blocked_reason)
    return '원본 또는 변환 내용이 바뀌었습니다. 입력은 보존되어 있습니다.';
  if (changed)
    return '편집 중 다른 변경이 저장되었습니다. 초안을 보존했으니 최신 내용과 비교해 주세요.';
  const working = phase && phaseMessages[phase];
  if (working) return working;
  if (reviewing)
    return (
      recoveryMessage ??
      contentIssue ??
      '원본과 등록할 내용을 대조하고 필요한 부분을 수정해 주세요.'
    );
  if (complete) return '문서 등록이 완료되었습니다.';
  return contentIssue ?? '완료되지 않은 작업부터 문서 등록을 이어갑니다.';
}
