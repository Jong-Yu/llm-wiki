import type { SetStateAction } from 'react';
import type { DraftModel } from '../model/useRegistrationDraft';
import type { NotificationDetail } from '../model/notificationView';
import type { ContentValues } from '../model/registrationForm';
import type { JSX } from 'react';
import { CircleCheckIcon, RefreshCwIcon } from 'lucide-react';
import { Button, Hint } from '@renderer/shared/ui/kit';

import type { Phase } from '../model/useNotificationWorkflow';
import type { WorkflowModel } from '../model/useNotificationWorkflow';
import type { Dispatch } from 'react';
import type { UseFormReturn } from 'react-hook-form';

type RegistrationDraftStatusProps = {
  phase: Phase;
  writable: boolean;
  detail: NotificationDetail | null;
  savedDraft: boolean;
  draft: DraftModel;
  dirty: boolean;
  submitted: boolean;
  resuming: boolean;
  canRewrite: boolean;
  model: WorkflowModel;
  setCompareConflict: Dispatch<SetStateAction<boolean>>;
  setInputError: Dispatch<SetStateAction<string | null>>;
  form: UseFormReturn<ContentValues>;
  target: string;
  uncertain: boolean;
};

/** 초안 저장 상태와 수정 취소·새로고침 단추입니다. */
export function RegistrationDraftStatus({
  phase,
  writable,
  detail,
  savedDraft,
  draft,
  dirty,
  submitted,
  resuming,
  canRewrite,
  model,
  setCompareConflict,
  setInputError,
  form,
  target,
  uncertain,
}: RegistrationDraftStatusProps): JSX.Element {
  return (
    <span className="ml-auto flex items-center gap-2 text-sm text-muted-foreground">
      {phase === 'discarding' ? (
        <span>수정 취소 중…</span>
      ) : !writable && detail && !phase && savedDraft ? (
        <span>읽기 전용</span>
      ) : savedDraft ? (
        <>
          <CircleCheckIcon className="size-4 text-success" />
          <span>
            {draft.status === '이 기기에 초안 저장됨'
              ? draft.status
              : '자동 저장됨'}
          </span>
        </>
      ) : (
        <span>{draft.status}</span>
      )}
      {dirty && ((!submitted && !resuming) || canRewrite) && (
        <Button
          variant="outline"
          size="sm"
          disabled={!!phase}
          onClick={(): void => {
            void model
              .clearDraft('discarded')
              .then((): void => {
                setCompareConflict(false);
                setInputError(null);
                form.reset({
                  contents: {},
                  blanks: [],
                  target,
                  contentOrigins: {},
                });
              })
              .catch((cause: unknown): void =>
                setInputError(
                  cause instanceof Error
                    ? cause.message
                    : '초안 취소를 확인하지 못했습니다.',
                ),
              );
          }}
        >
          {canRewrite ? '초안 버리고 다시 작성' : '수정 취소'}
        </Button>
      )}
      <Hint label={uncertain ? '저장 결과 확인' : '상태 다시 확인'}>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={uncertain ? '저장 결과 확인' : '상태 다시 확인'}
          disabled={!!phase}
          onClick={(): void => {
            void model.load();
            void model.inspect();
            if (!draft.ready) draft.reload();
          }}
        >
          <RefreshCwIcon />
        </Button>
      </Hint>
    </span>
  );
}
