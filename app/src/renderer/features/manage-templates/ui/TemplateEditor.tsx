import { useEffect, useRef, useState } from 'react';
import type { DragEvent, JSX, SubmitEvent } from 'react';
import { useFieldArray, useForm, useWatch } from 'react-hook-form';
import { FileText, Plus, Upload, X } from 'lucide-react';
import { Input, Button as KitButton } from '@renderer/shared/ui/kit';
import { zodResolver } from '@hookform/resolvers/zod';
import type {
  TemplateDetail,
  TemplateFile,
  TemplateMetadata,
  TemplateSession,
} from '@contracts/templates.contract';
import { templatesGateway } from '@renderer/platform/templates';
import { HeaderActions } from '@renderer/shared/lib/headerActions';
import { Button } from '@renderer/shared/ui/Button';
import { TextField } from '@renderer/shared/ui/TextField';
import { TextareaField } from '@renderer/shared/ui/TextareaField';
import { StatusNotice } from '@renderer/shared/ui/StatusNotice';
import {
  MAX_EXAMPLES,
  exampleQuestions,
  templateFormSchema,
  templateFormValues,
} from '../model/templateForm';
import { templateBlanks } from '../model/templateBlanks';
import type { TemplateFormValues } from '../model/templateForm';
import styles from './TemplateWorkspace.module.scss';

const TEMPLATE_FILE_PATTERN = /\.(docx|xlsx|pptx)$/i;
const MAX_TEMPLATE_BYTES = 20 * 1024 * 1024;
/** 끌어다 놓은 파일만 받고 브라우저가 파일을 열지 않게 막습니다. */
function allowFileDrag(event: DragEvent<HTMLElement>): void {
  if (!event.dataTransfer.types.includes('Files')) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'copy';
}

type TemplateEditorProps = {
  session: TemplateSession;
  initial?: TemplateDetail;
  onSaved: (detail: TemplateDetail) => void;
  onCancel: () => void;
};

/** 편집 기준을 읽은 판본에 고정하고 충돌·실패에도 파일과 지침 초안을 보존합니다. */
export function TemplateEditor({
  session,
  initial,
  onSaved,
}: TemplateEditorProps): JSX.Element {
  const [basis, setBasis] = useState(initial?.template);
  const [file, setFile] = useState<TemplateFile | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState(false);
  const [latest, setLatest] = useState<TemplateMetadata | null>(null);
  const alive = useRef(true);
  const lock = useRef(false);
  const attempt = useRef<{ signature: string; id: string } | null>(null);
  const form = useForm<TemplateFormValues>({
    resolver: zodResolver(templateFormSchema),
    defaultValues: templateFormValues(initial?.template),
  });
  const examples = useFieldArray({ control: form.control, name: 'examples' });
  const filename = useWatch({ control: form.control, name: 'filename' });
  const name = useWatch({ control: form.control, name: 'name' });
  useEffect((): (() => void) => {
    alive.current = true;
    return (): void => {
      alive.current = false;
    };
  }, []);

  /** 실제 선택한 바이트는 main에 남기고 공개 파일 정보만 폼에 반영합니다. */
  async function chooseFile(dropped?: File): Promise<void> {
    if (lock.current) return;
    // 시안 TP-08: 끌어다 놓은 파일도 Word·Excel·PowerPoint 세 형식만 받습니다(D-186).
    if (dropped && !TEMPLATE_FILE_PATTERN.test(dropped.name)) {
      setError('DOCX · XLSX · PPTX 파일만 양식으로 쓸 수 있습니다.');
      return;
    }
    if (dropped && dropped.size > MAX_TEMPLATE_BYTES) {
      setError('템플릿 파일은 20 MiB 이하여야 합니다.');
      return;
    }
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      const previous = file ? { previousFileId: file.fileId } : {};
      const result = dropped
        ? await templatesGateway.dropFile({
            ...session,
            ...previous,
            filename: dropped.name,
            bytes: new Uint8Array(await dropped.arrayBuffer()),
          })
        : await templatesGateway.chooseFile({ ...session, ...previous });
      if (!alive.current) return;
      if (!result.ok) {
        if (result.error.code !== 'cancelled') setError(result.error.message);
        return;
      }
      setFile(result.data);
      form.setValue('filename', result.data.filename, {
        shouldDirty: true,
        shouldValidate: true,
      });
    } catch (reason: unknown) {
      if (alive.current)
        setError(
          reason instanceof Error ? reason.message : '파일을 읽지 못했습니다.',
        );
    } finally {
      lock.current = false;
      if (alive.current) setBusy(false);
    }
  }
  /** 같은 제출의 응답 유실은 같은 요청 번호로 재확인하며 저장 성공 때만 기준을 바꿉니다. */
  async function save(values: TemplateFormValues): Promise<void> {
    if (lock.current) return;
    const payload = {
      name: values.name,
      instructions: values.instructions,
      exampleQuestions: exampleQuestions(values),
      ...(basis
        ? { templateId: basis.id, expectedRevision: basis.revision }
        : {}),
      ...(file ? { fileId: file.fileId } : {}),
    };
    const signature = JSON.stringify(payload);
    if (attempt.current?.signature !== signature)
      attempt.current = {
        signature,
        id: crypto.randomUUID().replaceAll('-', ''),
      };
    lock.current = true;
    setBusy(true);
    setError('');
    setConflict(false);
    try {
      const result = await templatesGateway.save({
        ...session,
        ...payload,
        requestId: attempt.current.id,
      });
      if (!alive.current) return;
      if (!result.ok) {
        setError(result.error.message);
        setConflict(
          result.error.code === 'conflict' || result.error.status === 409,
        );
        return;
      }
      // 등록 화면은 복귀 시에도 새 양식으로 시작하고 편집 화면만 저장한 판본을 이어 씁니다.
      const nextBasis = initial ? result.data.template : undefined;
      setBasis(nextBasis);
      setFile(null);
      setLatest(null);
      attempt.current = null;
      form.reset(templateFormValues(nextBasis));
      onSaved(result.data);
    } catch (reason: unknown) {
      if (alive.current)
        setError(
          reason instanceof Error
            ? reason.message
            : '저장 결과를 확인하지 못했습니다. 같은 내용으로 다시 저장해 확인해 주세요.',
        );
    } finally {
      lock.current = false;
      if (alive.current) setBusy(false);
    }
  }
  /** 최신 내용은 비교용으로만 읽고 사용자의 명시 재반영 전에는 CAS 기준을 바꾸지 않습니다. */
  async function compareLatest(): Promise<void> {
    if (!basis || lock.current) return;
    lock.current = true;
    setBusy(true);
    try {
      const result = await templatesGateway.read({
        ...session,
        templateId: basis.id,
      });
      if (!alive.current) return;
      if (result.ok) setLatest(result.data.template);
      else setError(result.error.message);
    } catch {
      if (alive.current)
        setError('최신 내용을 읽지 못했습니다. 초안은 유지됩니다.');
    } finally {
      lock.current = false;
      if (alive.current) setBusy(false);
    }
  }
  const nameField = (
    <TextField
      label="이름"
      placeholder="예: 주간 보고 양식"
      {...form.register('name')}
      maxLength={200}
      error={form.formState.errors.name?.message}
    />
  );
  // 새 파일을 고르거나 충돌로 기준 판본을 바꾸면 이전 양식의 빈칸 수를 쓰지 않습니다.
  const blankCount =
    !file && initial && initial.template.revision === basis?.revision
      ? templateBlanks(initial.generation, initial.template.instructions).length
      : 0;
  const fields = (
    <>
      {nameField}
      {/* 시안 TP-08/TP-09: ‘양식 파일’ 칸. 고르기 전에는 점선 칸, 고른 뒤에는 파일 한 줄과 ‘바꾸기’입니다. */}
      <div className="grid gap-2">
        <span className="text-sm font-medium">양식 파일</span>
        {filename ? (
          <div className="flex items-center gap-2 rounded-lg border px-3 py-2.5 text-sm">
            <FileText aria-hidden="true" className="size-4 text-info" />
            <span className="min-w-0 flex-1 truncate">
              {filename} ·{' '}
              {blankCount
                ? `빈칸 ${blankCount}`
                : `${(
                    (file?.sizeBytes ?? basis?.sizeBytes ?? 0) / 1024
                  ).toLocaleString('ko-KR', { maximumFractionDigits: 1 })} KB`}
            </span>
            <KitButton
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={(): void => {
                void chooseFile();
              }}
            >
              바꾸기
            </KitButton>
          </div>
        ) : (
          <button
            type="button"
            data-slot="template-file-drop"
            disabled={busy}
            onClick={(): void => {
              void chooseFile();
            }}
            onDragOver={allowFileDrag}
            onDrop={(event: DragEvent<HTMLButtonElement>): void => {
              event.preventDefault();
              const dropped = event.dataTransfer.files[0];
              if (dropped && !busy) void chooseFile(dropped);
            }}
            className="focus-ring grid place-items-center gap-1 rounded-lg border-2 border-dashed py-4 text-center text-sm text-muted-foreground hover:bg-muted/40"
          >
            <Upload aria-hidden="true" className="size-5" />
            <span>
              끌어다 놓거나 <span className="text-primary">고르기</span>
            </span>
            <small className="text-xs">DOCX · XLSX · PPTX · 최대 20 MiB</small>
          </button>
        )}
        {form.formState.errors.filename && (
          <p className={styles.error} role="alert">
            {form.formState.errors.filename.message}
          </p>
        )}
      </div>
      <TextareaField
        label="지침"
        rows={5}
        {...form.register('instructions')}
        maxLength={12000}
        error={form.formState.errors.instructions?.message}
        placeholder={
          '각 화면에 목적과 예외 상태를 포함하세요.\n근거가 없는 내용은 임의로 확정하지 말고 질문하세요.'
        }
      />

      <fieldset className="m-0 grid gap-2 border-0 p-0">
        <legend className="mb-2 text-sm font-medium">이렇게 물어보세요</legend>
        {examples.fields.map(
          (field: { id: string }, index: number): JSX.Element => (
            <div key={field.id} className="grid gap-1">
              <div className="flex items-center gap-2">
                <Input
                  className="flex-1 text-sm"
                  aria-label={`예시 질문 ${index + 1}`}
                  maxLength={200}
                  placeholder="예: 지난주 회의록으로 주간 보고 만들어 줘"
                  {...form.register(`examples.${index}.text`)}
                />
                <KitButton
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`예시 질문 ${index + 1} 빼기`}
                  onClick={(): void => examples.remove(index)}
                >
                  <X aria-hidden="true" className="size-4" />
                </KitButton>
              </div>
              {form.formState.errors.examples?.[index]?.text && (
                <p className={styles.error} role="alert">
                  {form.formState.errors.examples[index].text.message}
                </p>
              )}
            </div>
          ),
        )}
        {examples.fields.length < MAX_EXAMPLES && (
          <KitButton
            variant="ghost"
            size="sm"
            className="w-fit"
            onClick={(): void => examples.append({ text: '' })}
          >
            <Plus aria-hidden="true" />
            예시 질문 더하기
          </KitButton>
        )}
      </fieldset>
    </>
  );
  return (
    <section aria-label={basis ? '템플릿 편집' : '템플릿 등록'}>
      {/* 시안 TP-08: 저장 여부와 저장 단추는 앱 머리글에 둡니다. */}
      <HeaderActions>
        {form.formState.isDirty && (
          <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <span className="size-1.5 rounded-full bg-warning" />
            저장 안 함
          </span>
        )}
        <KitButton
          disabled={busy || (!basis && (!filename || !name.trim()))}
          onClick={(): void => {
            void form.handleSubmit(save)();
          }}
        >
          {busy ? '저장 중…' : '저장'}
        </KitButton>
      </HeaderActions>
      {error && (
        <StatusNotice
          tone="error"
          action={
            conflict && (
              <Button
                variant="surface"
                disabled={busy}
                onClick={(): void => {
                  void compareLatest();
                }}
              >
                최신 내용 비교
              </Button>
            )
          }
        >
          {error}
        </StatusNotice>
      )}
      {latest && (
        <StatusNotice
          tone="warning"
          title="다른 변경과 현재 초안을 비교해 주세요"
        >
          <dl>
            <dt>최신 이름</dt>
            <dd>{latest.name}</dd>
            <dt>최신 파일</dt>
            <dd>{latest.filename}</dd>
            <dt>최신 지침</dt>
            <dd className={styles.preservedText}>
              {latest.instructions || '지침 없음'}
            </dd>
            <dt>최신 예시 질문</dt>
            <dd className={styles.preservedText}>
              {latest.exampleQuestions.join('\n') || '예시 질문 없음'}
            </dd>
          </dl>
          <p>
            현재 입력은 아래에 유지됩니다. 변경한 항목은 현재 입력으로, 수정하지
            않은 항목은 최신 내용으로 반영합니다. 양쪽에서 바뀐 항목은 위 최신
            내용과 비교해 입력을 조정해 주세요.
          </p>
          <Button
            variant="surface"
            disabled={busy || latest.archived}
            onClick={(): void => {
              const draft = form.getValues();
              // 저장할 질문 목록이 기준과 다르면 삭제·순서 변경까지 초안대로 유지합니다.
              const examplesChanged =
                JSON.stringify(exampleQuestions(draft)) !==
                JSON.stringify(basis?.exampleQuestions);
              const merged = {
                name: draft.name === basis?.name ? latest.name : draft.name,
                instructions:
                  draft.instructions === basis?.instructions
                    ? latest.instructions
                    : draft.instructions,
                filename: file ? file.filename : latest.filename,
              };
              form.reset(templateFormValues(latest));
              if (examplesChanged) examples.replace(draft.examples);
              form.setValue('name', merged.name, { shouldDirty: true });
              form.setValue('instructions', merged.instructions, {
                shouldDirty: true,
              });
              form.setValue('filename', merged.filename, { shouldDirty: true });
              setBasis(latest);
              setLatest(null);
              setError('');
              setConflict(false);
              attempt.current = null;
            }}
          >
            내 변경을 최신 내용에 반영
          </Button>
        </StatusNotice>
      )}
      <form
        className="mx-auto grid w-full max-w-2xl gap-4"
        noValidate
        onSubmit={(event: SubmitEvent<HTMLFormElement>): void => {
          event.preventDefault();
          if (!busy) void form.handleSubmit(save)();
        }}
      >
        <fieldset disabled={busy} className={styles.fields}>
          <div className="grid gap-4">{fields}</div>
        </fieldset>
      </form>
    </section>
  );
}
