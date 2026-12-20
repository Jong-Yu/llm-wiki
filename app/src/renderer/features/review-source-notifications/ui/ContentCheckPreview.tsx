import { useCallback, useEffect, useState } from 'react';
import type { JSX } from 'react';
import type { SourceConversionScope } from '@contracts/sourceConversion.contract';
import { notificationsApi } from '../api/notifications.api';
import {
  notificationSession,
  originalContentText,
} from '../model/notificationView';
import type { NotificationDetail } from '../model/notificationView';
import {
  registrationUnits,
  originalPreviewPage,
} from '../model/registrationUnits';
import type { RegistrationUnit } from '../model/registrationUnits';
import { OriginalContent } from './OriginalContent';
import { OriginalPage } from './OriginalPage';

type ContentCheckPreviewProps = {
  scope: SourceConversionScope;
  workflowId: string;
};

/** 미리보기에서는 확대 상태나 초안을 만들지 않습니다. */
function ignoreAvailability(): void {}

/** 본인에게 열린 첫 확인 구간만 읽고 판본·권한이 달라지면 미리보기를 비웁니다. */
export function ContentCheckPreview({
  scope,
  workflowId,
}: ContentCheckPreviewProps): JSX.Element {
  const [detail, setDetail] = useState<NotificationDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const revoke = useCallback((): void => {
    setDetail(null);
    setError('이 원본을 볼 수 없습니다. 접근 권한을 확인해 주세요.');
  }, []);
  useEffect((): (() => void) => {
    let live = true;
    async function load(): Promise<void> {
      try {
        const result = await notificationsApi.read({
          ...notificationSession(scope),
          workflowId,
        });
        if (!live) return;
        if (!result.ok) {
          setError(result.error.message);
          return;
        }
        if (
          result.data.workflow.workflow_id !== workflowId ||
          result.data.workflow.state !== 'review'
        ) {
          setError('등록 상태가 바뀌었습니다. 할 일을 새로고침해 주세요.');
          return;
        }
        setError(null);
        setDetail(result.data);
      } catch {
        if (live) setError('원본 미리보기를 불러오지 못했습니다.');
      }
    }
    void load();
    return (): void => {
      live = false;
    };
  }, [scope, workflowId]);
  if (error)
    return (
      <p role="alert" className="text-sm text-muted-foreground">
        {error}
      </p>
    );
  if (!detail)
    return (
      <div role="status" className="h-56 animate-pulse rounded-lg bg-muted">
        <span className="sr-only">원본을 불러오는 중입니다</span>
      </div>
    );
  const unit = registrationUnits(detail).find(
    (item: RegistrationUnit): boolean => item.needsReview,
  );
  if (!unit)
    return (
      <p className="text-sm text-muted-foreground">
        내용 확인에서 등록 상태를 확인해 주세요.
      </p>
    );
  const format = detail.source_format;
  const page = originalPreviewPage(detail, unit);
  const manifest = detail.conversion?.manifest;
  const reason = manifest?.warnings.includes('picture_content_not_read')
    ? '그림 글자를 읽지 못했습니다'
    : unit.inputRequired
      ? '내용을 직접 입력해 주세요'
      : manifest?.complete === false
        ? '일부만 변환됐습니다'
        : '원본과 변환한 내용을 대조해 주세요';
  const preview = {
    scope,
    workflowId,
    zoom: false,
    onAvailable: ignoreAvailability,
    onAccessLost: revoke,
  };
  return (
    <figure className="grid min-w-0 gap-2">
      <div className="h-64 overflow-auto rounded-lg bg-muted/60">
        {format && !['pdf', 'md', 'txt'].includes(format) ? (
          <OriginalContent {...preview} sourceFormat={format} page={page} />
        ) : unit.page || (unit.whole_document && detail.sourcePageCount) ? (
          <OriginalPage {...preview} page={unit.page ?? 1} />
        ) : (
          <div className="p-4 text-sm whitespace-pre-wrap break-words">
            {originalContentText(detail, unit) ||
              '변환한 글자가 없습니다. 내용 확인에서 원본을 확인해 주세요.'}
          </div>
        )}
      </div>
      <figcaption className="text-sm text-muted-foreground">
        {unit.label} · {reason}
      </figcaption>
    </figure>
  );
}
