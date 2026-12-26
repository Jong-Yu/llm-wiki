import { Button } from '@renderer/shared/ui/Button';
import { useRef, useState, useSyncExternalStore } from 'react';
import type { SubmitEvent, JSX } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import type { FieldErrors } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Link } from 'react-router';
import { WorkspaceSection } from '@renderer/shared/ui/WorkspaceSection';
import { Icon } from '@renderer/shared/ui/Icon';
import { TextField } from '@renderer/shared/ui/TextField';
import { TextareaField } from '@renderer/shared/ui/TextareaField';
import { ConnectionNotice } from '@renderer/shared/ui/PageNotice';
import { useAiConnection } from '@renderer/platform/aiConnection';
import {
  checkTargetExistence,
  findFreeTarget,
} from '../api/importRegistration.api';
import type { ImportScope } from '../api/importRegistration.api';
import type { ImportRegistrationSession } from '../model/ImportRegistrationSession';
import { importDocumentSchema } from '../model/importDocument.schema';
import type { ImportDocumentValues } from '../model/importDocument.schema';
import { importProcessingSession } from '../model/importProcessingSessions';
import {
  baseNameFromTitle,
  targetWithNumber,
  titleFromFilename,
} from '../model/importTargetName';
import styles from './ImportDocumentContent.module.scss';
import { CircleAlertIcon, RefreshCwIcon } from 'lucide-react';
import {
  Alert,
  AlertActions,
  AlertDescription,
  AlertTitle,
  Button as KitButton,
  PermissionNotice,
} from '@renderer/shared/ui/kit';

type ImportDocumentFormProps = {
  session: ImportRegistrationSession;
  scope: ImportScope;
  returnTo?: string;
  /** 새 등록의 ‘글 붙여넣기’ — 파일은 여러 파일 등록 화면에서 고릅니다. */
  textOnly?: boolean;
};

/** 제목·파일·본문 초안을 보존하고 등록 실패와 미확정 결과를 따로 표시합니다. */
export function ImportDocumentForm({
  session,
  scope,
  returnTo = '/documents',
  textOnly = false,
}: ImportDocumentFormProps): JSX.Element {
  const state = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const form = useForm<ImportDocumentValues>({
    resolver: zodResolver(importDocumentSchema),
    defaultValues: textOnly ? { ...state.draft, kind: 'text' } : state.draft,
  });
  const kind = useWatch({ control: form.control, name: 'kind' });
  const content = useWatch({ control: form.control, name: 'content' });
  const title = useWatch({ control: form.control, name: 'title' });
  const replacement = session.replacement;
  const locked =
    state.busy ||
    state.requestId !== null ||
    !scope.canRegister ||
    !scope.canPrepare;
  const errors = form.formState.errors;
  const fileButton = useRef<HTMLButtonElement>(null);
  /** 같은 이름의 문서가 있을 때 사용자의 선택을 기다리는 등록 값입니다. */
  const [conflict, setConflict] = useState<{
    values: ImportDocumentValues;
    existing: string;
    numbered: string;
  } | null>(null);
  const [checking, setChecking] = useState(false);

  /** 숨긴 파일 참조에 오류가 나면 실제 파일 선택 행동으로 초점을 보냅니다. */
  function focusMissingFile(errors: FieldErrors<ImportDocumentValues>): void {
    if (errors.fileId && kind === 'file') fileButton.current?.focus();
  }

  /** 입력 방식만 바꾸고 반대 탭의 본문과 선택 파일은 지우지 않습니다. */
  function selectKind(next: ImportDocumentValues['kind']): void {
    form.setValue('kind', next);
    form.clearErrors(['fileId', 'content']);
    session.updateDraft(form.getValues());
  }
  /** 네이티브 선택 결과만 입력에 반영하며 등록 이름이 바뀔 수 있어 겹침 알림은 닫습니다. */
  async function chooseFile(): Promise<void> {
    const selected = await session.chooseFile();
    if (!selected) return;
    setConflict(null);
    form.setValue('fileId', selected.fileId, { shouldValidate: true });
    session.updateDraft(form.getValues());
  }
  /** 제목과 저장 이름을 파일명(붙여넣기는 제목)에서 정하고, 같은 이름이 있으면 사용자에게 알립니다. */
  async function submit(values: ImportDocumentValues): Promise<void> {
    const documentTitle = replacement
      ? replacement.title
      : values.kind === 'file' && state.file
        ? titleFromFilename(state.file.filename)
        : values.title.trim();
    const base = baseNameFromTitle(documentTitle);
    const resolved: ImportDocumentValues = {
      ...values,
      title: documentTitle,
      targetDocument: targetWithNumber(base, 1),
    };
    if (!scope.canPrepare || !scope.canRegister) return;
    setChecking(true);
    const existence = await checkTargetExistence(
      scope,
      resolved.targetDocument,
    );
    if (existence === 'exists') {
      const numbered = await findFreeTarget(scope, base, targetWithNumber);
      setChecking(false);
      if (numbered) {
        setConflict({
          values: resolved,
          existing: resolved.targetDocument,
          numbered,
        });
        return;
      }
      form.setError('root', {
        message:
          '같은 이름의 문서가 있고 번호를 붙일 이름을 확인하지 못했습니다. 잠시 뒤 다시 시도해 주세요.',
      });
      return;
    }
    setChecking(false);
    if (existence === 'unknown') {
      form.setError('root', {
        message:
          '저장할 이름을 확인하지 못했습니다. 잠시 뒤 다시 시도해 주세요.',
      });
      return;
    }
    await register(resolved);
  }
  /** 확정한 값으로 원본을 등록하고 이어서 변환·추출을 자동으로 시작합니다. */
  async function register(values: ImportDocumentValues): Promise<void> {
    setConflict(null);
    await session.submit(values);
    startPreparation();
  }
  /** 사용자가 요청한 등록의 완료 영수증에만 후속 변환을 연결합니다. */
  function startPreparation(): void {
    const snapshot = session.getSnapshot();
    if (snapshot.completed && scope.canPrepare)
      void importProcessingSession(
        scope,
        snapshot.completed,
        snapshot.draft,
      ).begin();
  }
  /** 같은 요청의 완료를 확인한 뒤에만 보존된 원래 옵션으로 준비합니다. */
  async function checkRegistration(): Promise<void> {
    await session.check();
    startPreparation();
  }
  // 등록 뒤 관계 추출이 자동 실행되므로 미리 알립니다. 문서 저장은 AI 없이 가능해 등록은 막지 않습니다.
  const aiRequired = useAiConnection().status === 'required';
  return (
    <form
      className={`${styles.form} mx-auto grid w-full max-w-form gap-4`}
      onSubmit={(event: SubmitEvent<HTMLFormElement>): void => {
        void form.handleSubmit(submit, focusMissingFile)(event);
      }}
      onChange={(): void => {
        setConflict(null);
        session.updateDraft(form.getValues());
      }}
      noValidate
    >
      {aiRequired && (
        <ConnectionNotice
          kind="ai-required"
          action={
            <Link className={styles.button} to="/settings?section=ai">
              AI 연결하기
            </Link>
          }
        />
      )}
      {(!scope.canRegister || !scope.canPrepare) && (
        <PermissionNotice what="문서 등록" />
      )}
      {state.notice && (
        <p className="m-0 text-sm text-muted-foreground" role="status">
          {state.notice}
        </p>
      )}
      {state.error && (
        <Alert variant="destructive">
          <CircleAlertIcon />
          <AlertTitle>
            {state.requestId
              ? '등록 결과 확인이 필요합니다'
              : state.errorStage === 'file'
                ? '파일을 선택하지 못했습니다'
                : '원본을 저장하지 못했습니다'}
          </AlertTitle>
          <AlertDescription role="alert">
            {state.error} 선택한 파일과 입력한 제목·본문은 그대로 유지됩니다.
          </AlertDescription>
          <AlertActions>
            {state.requestId ? (
              <KitButton
                size="sm"
                variant="outline"
                disabled={state.busy}
                onClick={(): void => {
                  void checkRegistration();
                }}
              >
                <RefreshCwIcon />
                등록 결과 확인
              </KitButton>
            ) : state.errorStage === 'file' ? (
              <KitButton
                size="sm"
                variant="outline"
                disabled={locked}
                onClick={(): void => {
                  void chooseFile();
                }}
              >
                파일 다시 선택
              </KitButton>
            ) : (
              <KitButton
                size="sm"
                variant="outline"
                type="submit"
                disabled={locked}
              >
                <RefreshCwIcon />
                다시 시도
              </KitButton>
            )}
            <KitButton size="sm" variant="ghost" asChild>
              <Link to="/settings">연결 확인</Link>
            </KitButton>
          </AlertActions>
        </Alert>
      )}
      <fieldset className={styles.fields} disabled={locked}>
        <legend className={styles.srOnly}>문서 등록 입력</legend>
        <WorkspaceSection
          title={
            replacement
              ? `파일 교체 · ${replacement.title}`
              : textOnly
                ? '글 붙여넣기'
                : '원본 입력'
          }
        >
          {!replacement && !textOnly && (
            <div className={styles.tabs} role="group" aria-label="등록 방식">
              <button
                type="button"
                aria-pressed={kind === 'file'}
                onClick={(): void => selectKind('file')}
              >
                파일 업로드
              </button>
              <button
                type="button"
                aria-pressed={kind === 'text'}
                onClick={(): void => selectKind('text')}
              >
                텍스트 붙여넣기
              </button>
            </div>
          )}
          {kind === 'file' ? (
            <div className={styles.dropZone}>
              <Icon name="file-text" size={20} className={styles.uploadIcon} />
              <div className={styles.fileContent}>
                <h3>{state.file?.filename ?? '가져올 파일'}</h3>
                {state.file && (
                  <p>{(state.file.sizeBytes / 1024).toFixed(1)} KB</p>
                )}
                <small>
                  {replacement
                    ? '정상 파일 또는 암호를 해제한 파일을 선택하세요'
                    : '문서 제목과 저장 이름은 파일명으로 정합니다'}{' '}
                  · MD, TXT, PDF, XLSX, DOCX, PPTX, PPT, 이미지 · 최대 20 MiB
                </small>
              </div>
              <Button
                variant="surface"
                ref={fileButton}

                type="button"
                aria-describedby={
                  errors.fileId ? 'import-file-error' : undefined
                }
                onClick={(): void => {
                  void chooseFile();
                }}
              >
                {state.file ? '파일 다시 선택' : '파일 선택'}
              </Button>
              <input type="hidden" {...form.register('fileId')} />
              {errors.fileId && (
                <p id="import-file-error" className={styles.error} role="alert">
                  {errors.fileId.message}
                </p>
              )}
            </div>
          ) : (
            <>
              <TextField
                id="import-title"
                label="문서 제목"
                placeholder="문서를 알아보기 쉬운 제목"
                {...form.register('title')}
                error={
                  errors.title && (
                    <span role="alert">{errors.title.message}</span>
                  )
                }
              />
              <TextareaField
                id="import-content"
                label="본문"
                placeholder="문서 내용을 붙여넣으세요."
                {...form.register('content')}
                description={`${content.length.toLocaleString()}자`}
                error={
                  errors.content && (
                    <span role="alert">{errors.content.message}</span>
                  )
                }
              />
            </>
          )}
        </WorkspaceSection>
      </fieldset>
      {errors.root && (
        <p className={styles.error} role="alert">
          {errors.root.message}
        </p>
      )}
      {conflict && (
        <Alert variant="warning" role="alert">
          <CircleAlertIcon />
          <AlertTitle>이름이 겹칩니다</AlertTitle>
          <AlertDescription>
            ‘{conflict.existing.replace(/\.md$/, '')}’ 문서가 이미 있습니다.
            기존 문서는 덮어쓰지 않습니다.
          </AlertDescription>
          <AlertActions>
            <KitButton
              size="sm"
              disabled={locked}
              onClick={(): void => {
                void register({
                  ...conflict.values,
                  targetDocument: conflict.numbered,
                });
              }}
            >
              번호를 붙여 등록 ({conflict.numbered.replace(/\.md$/, '')})
            </KitButton>
            <KitButton
              size="sm"
              variant="ghost"
              onClick={(): void => setConflict(null)}
            >
              취소
            </KitButton>
          </AlertActions>
        </Alert>
      )}
      {state.busy && (
        <p role="status" className={styles.pending}>
          {state.requestId
            ? kind === 'file'
              ? '비밀번호·주민등록번호가 있는지 파일을 읽으며 확인한 뒤 올립니다. 쪽이 많은 문서는 몇 분 걸릴 수 있습니다…'
              : '원본 보관 결과를 확인하고 있습니다…'
            : '파일을 확인하고 있습니다…'}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2 border-t pt-4">
        <span className="mr-auto text-sm text-muted-foreground">
          {replacement
            ? '이전 파일과 처리 기록은 보관됩니다. 새 파일로 등록을 이어갑니다.'
            : '비밀번호·주민등록번호가 있으면 값을 가린 글을 원본으로 등록합니다.'}
        </span>
        {replacement && (
          <Link className={styles.button} to={returnTo}>
            진행 상태로 돌아가기
          </Link>
        )}
        {textOnly && (
          <KitButton variant="ghost" asChild>
            <Link to="/register">파일로 등록</Link>
          </KitButton>
        )}
        <KitButton
          type="submit"
          disabled={
            locked ||
            checking ||
            !!conflict ||
            (kind === 'file' ? !state.file : !title.trim() || !content.trim())
          }
        >
          {state.busy || checking
            ? '등록 중…'
            : replacement
              ? '교체하고 등록 계속'
              : '문서 등록'}
        </KitButton>
      </div>
    </form>
  );
}
