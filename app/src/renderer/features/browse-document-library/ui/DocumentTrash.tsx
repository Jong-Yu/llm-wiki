import { useRef } from 'react';
import type { JSX, MouseEvent } from 'react';
import { documentDisplayName } from '@renderer/domains/documents';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@renderer/shared/ui/kit';
import type { TrashTarget } from '../api/documentTrash.api';
import type { DocumentTrashModel } from '../model/useDocumentTrash';

type DocumentTrashProps = { model: DocumentTrashModel };

/** 원본 이름과 Wiki 제목은 목록과 같은 기준으로 표시합니다. */
export function trashTitle(target: TrashTarget): string {
  if (target.kind === 'source' || 'deleted_at' in target)
    return documentDisplayName(target.title);
  return documentDisplayName(
    target.document,
    typeof target.metadata?.title === 'string'
      ? target.metadata.title
      : undefined,
  );
}

/** 휴지통으로 옮기기 전 확인입니다. 대상 이름과 함께 남는 것·30일 뒤 지워지는 것을 알립니다. */
export function DocumentTrash({ model }: DocumentTrashProps): JSX.Element {
  const pending = model.pending;
  // 상태로 여는 창이라 Radix가 연 단추를 모릅니다. 닫힐 때 초점을 그 자리로 돌려줍니다.
  const opener = useRef<HTMLElement | null>(null);
  return (
    <>
      {model.message ? (
        <p role="status" className="text-sm text-muted-foreground">
          {model.message}
        </p>
      ) : null}
      <AlertDialog
        open={pending !== null}
        onOpenChange={(open: boolean): void => {
          if (!open && !model.busy) model.cancel();
        }}
      >
        <AlertDialogContent
          onOpenAutoFocus={(): void => {
            opener.current =
              document.activeElement instanceof HTMLElement
                ? document.activeElement
                : null;
          }}
          onCloseAutoFocus={(event: Event): void => {
            const target = opener.current;
            opener.current = null;
            if (target?.isConnected) {
              event.preventDefault();
              target.focus();
            }
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>
              {pending?.restore ? '문서를 복원할까요?' : '휴지통으로 옮길까요?'}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {pending ? (
                <>
                  <strong className="block text-foreground">
                    {trashTitle(pending.target)}
                  </strong>
                  {pending.restore
                    ? '원래 목록에 다시 표시됩니다.'
                    : pending.target.kind === 'source'
                      ? '원본을 목록에서 뺍니다. 이미 만든 Wiki 문서는 그대로 남습니다. 30일 안에 휴지통에서 복원할 수 있고, 그 뒤에는 모든 판본과 함께 영구 삭제됩니다.'
                      : '문서를 목록·검색·새 AI 답변 근거에서 뺍니다. 30일 안에 휴지통에서 복원할 수 있고, 그 뒤에는 지난 버전과 함께 영구 삭제됩니다.'}
                </>
              ) : null}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={model.busy}>취소</AlertDialogCancel>
            <AlertDialogAction
              destructive={!pending?.restore}
              disabled={model.busy}
              onClick={(event: MouseEvent<HTMLButtonElement>): void => {
                // 처리 결과가 나올 때까지 창을 닫지 않습니다.
                event.preventDefault();
                void model.confirm();
              }}
            >
              {model.busy
                ? '처리 중…'
                : pending?.restore
                  ? '복원'
                  : '휴지통으로 이동'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
