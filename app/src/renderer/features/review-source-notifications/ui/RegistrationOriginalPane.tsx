import type { SourceFormat } from '@contracts/documents.contract';
import type { SetStateAction } from 'react';
import type { RegistrationUnit } from '../model/registrationUnits';
import type { ContentValues } from '../model/registrationForm';
import type { SourceConversionScope } from '@contracts/sourceConversion.contract';
import type { NotificationDetail } from '../model/notificationView';
import type { JSX } from 'react';
import { Switch, Label, Hint, Button } from '@renderer/shared/ui/kit';
import { Link } from 'react-router';
import { ExternalLinkIcon, Minimize2Icon, Maximize2Icon } from 'lucide-react';
import { OriginalContent } from './OriginalContent';
import { OriginalPage } from './OriginalPage';
import { originalContentText } from '../model/notificationView';

import type { WorkflowModel } from '../model/useNotificationWorkflow';
import type { UseFormReturn } from 'react-hook-form';
import type { Dispatch } from 'react';

type RegistrationOriginalPaneProps = {
  selected: RegistrationUnit | undefined;
  showBlank: boolean;
  blankChecked: boolean;
  writable: boolean;
  model: WorkflowModel;
  form: UseFormReturn<ContentValues>;
  blanks: string[];
  originalHref: string | undefined;
  workflowId: string;
  zoom: boolean;
  imageShown: boolean;
  setZoom: Dispatch<SetStateAction<boolean>>;
  visualPreview: boolean;
  visualFormat: SourceFormat | null | undefined;
  scope: SourceConversionScope;
  visualPage: number | undefined;
  setImageShown: Dispatch<SetStateAction<boolean>>;
  wholePreview: boolean;
  previewPage: number;
  detail: NotificationDetail | null;
  recoveryControl: JSX.Element | null;
};

/** 등록할 원본의 고른 쪽을 그림이나 실제 모양으로 보이고 빈 페이지를 표시합니다. */
export function RegistrationOriginalPane({
  selected,
  showBlank,
  blankChecked,
  writable,
  model,
  form,
  blanks,
  originalHref,
  workflowId,
  zoom,
  imageShown,
  setZoom,
  visualPreview,
  visualFormat,
  scope,
  visualPage,
  setImageShown,
  wholePreview,
  previewPage,
  detail,
  recoveryControl,
}: RegistrationOriginalPaneProps): JSX.Element {
  return (
    <section
      className="flex h-full min-h-0 min-w-0 flex-col bg-muted/50"
      aria-label="원본"
    >
      <div className="flex h-11 shrink-0 items-center gap-3 border-b px-4 text-sm">
        <span className="min-w-0 truncate font-medium">
          원본{selected ? ` · ${selected.label}` : ''}
        </span>
        <span className="ml-auto flex items-center gap-1">
          {showBlank && selected ? (
            <span className="mr-2 flex items-center gap-2">
              <Switch
                id="registration-blank"
                aria-label={
                  selected.page
                    ? '원본에서 빈 페이지입니다'
                    : '내용이 없는 구간입니다'
                }
                checked={blankChecked}
                disabled={!writable}
                onCheckedChange={(checked: boolean): void => {
                  model.beginEdit(selected);
                  form.setValue(
                    'blanks',
                    checked
                      ? [...blanks, selected.key]
                      : blanks.filter(
                          (key: string): boolean => key !== selected.key,
                        ),
                    { shouldDirty: true },
                  );
                }}
              />
              <Label htmlFor="registration-blank" className="font-normal">
                {selected.page ? '빈 쪽' : '빈 구간'}
              </Label>
            </span>
          ) : null}
          {originalHref && (
            <Hint label="원본 열기">
              <Button
                variant="ghost"
                size="icon-sm"
                className="text-muted-foreground"
                asChild
              >
                <Link
                  to={originalHref}
                  aria-label="원본 열기"
                  state={{
                    workflowReturnTo: `/documents?workflowId=${workflowId}`,
                  }}
                >
                  <ExternalLinkIcon />
                </Link>
              </Button>
            </Hint>
          )}
          <Hint label={zoom ? '너비 맞춤' : '크게 보기'}>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={zoom ? '너비 맞춤' : '크게 보기'}
              aria-pressed={zoom}
              disabled={!imageShown}
              onClick={(): void => setZoom(!zoom)}
            >
              {zoom ? <Minimize2Icon /> : <Maximize2Icon />}
            </Button>
          </Hint>
        </span>
      </div>
      <div className="relative m-4 min-h-0 flex-1">
        {blankChecked ? (
          <div className="grid h-full place-items-center rounded-md border border-border bg-background text-sm text-muted-foreground shadow-sm">
            (빈 쪽으로 표시함)
          </div>
        ) : visualPreview && visualFormat ? (
          <OriginalContent
            scope={scope}
            workflowId={workflowId}
            sourceFormat={visualFormat}
            page={visualPage}
            zoom={zoom}
            onAvailable={setImageShown}
            onAccessLost={model.invalidate}
          />
        ) : selected?.page || wholePreview ? (
          <OriginalPage
            key={`${selected?.key}:${wholePreview ? previewPage : selected?.page}`}
            scope={scope}
            workflowId={workflowId}
            page={wholePreview ? previewPage : (selected?.page ?? 1)}
            zoom={zoom}
            onAvailable={setImageShown}
            onAccessLost={model.invalidate}
          />
        ) : (
          <div className="h-full overflow-auto rounded-md border border-border bg-background p-6 shadow-sm">
            <p className="mb-3 text-xs font-medium text-muted-foreground">
              {selected?.whole_document ? '원본 문서' : '변환 당시 내용'}
            </p>
            <pre className="font-mono text-sm leading-6 break-words whitespace-pre-wrap">
              {selected && detail
                ? (originalContentText(detail, selected) ??
                  '문자로 변환하지 못했습니다. 원본을 확인하고 등록할 내용을 입력해 주세요.')
                : detail
                  ? '보관된 변환 내용이 없습니다. 원본 파일을 열어 확인할 수 있습니다.'
                  : '원본을 불러오고 있습니다…'}
            </pre>
          </div>
        )}
        {recoveryControl}
      </div>
    </section>
  );
}
