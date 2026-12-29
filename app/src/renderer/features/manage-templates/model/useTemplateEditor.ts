import { useEffect, useRef, useState } from 'react';
import { useFieldArray, useForm } from 'react-hook-form';
import type { UseFieldArrayReturn, UseFormReturn } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import type {
  TemplateDetail,
  TemplateFile,
  TemplateMetadata,
  TemplateSession,
} from '@contracts/templates.contract';
import { templatesGateway } from '@renderer/platform/templates';
import {
  exampleQuestions,
  mergeLatest,
  templateFormSchema,
  templateFormValues,
} from './templateForm';
import type { TemplateFormValues } from './templateForm';

const TEMPLATE_FILE_PATTERN = /\.(docx|xlsx|pptx)$/i;
const MAX_TEMPLATE_BYTES = 20 * 1024 * 1024;

type TemplateEditorState = {
  /** 읽은 판본이며 등록 화면에서는 없습니다. */
  basis: TemplateMetadata | undefined;
  file: TemplateFile | null;
  busy: boolean;
  error: string;
  conflict: boolean;
  /** 충돌 뒤 비교하려고 읽은 최신 판본입니다. */
  latest: TemplateMetadata | null;
  form: UseFormReturn<TemplateFormValues>;
  examples: UseFieldArrayReturn<TemplateFormValues, 'examples'>;
  chooseFile: (dropped?: File) => Promise<void>;
  save: (values: TemplateFormValues) => Promise<void>;
  compareLatest: () => Promise<void>;
  adoptLatest: () => void;
};

/** 파일 선택·저장·최신 판본 비교를 한 번에 하나씩만 실행하고 실패해도 초안을 보존합니다. */
export function useTemplateEditor(
  session: TemplateSession,
  initial: TemplateDetail | undefined,
  onSaved: (detail: TemplateDetail) => void,
): TemplateEditorState {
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
  useEffect((): (() => void) => {
    alive.current = true;
    return (): void => {
      alive.current = false;
    };
  }, []);

  /** 겹친 요청은 버리고 화면을 떠난 뒤의 실패는 표시하지 않습니다. */
  async function exclusive(
    work: () => Promise<void>,
    failure: (reason: unknown) => string,
  ): Promise<void> {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    try {
      await work();
    } catch (reason: unknown) {
      if (alive.current) setError(failure(reason));
    } finally {
      lock.current = false;
      if (alive.current) setBusy(false);
    }
  }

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
    setError('');
    await exclusive(
      async (): Promise<void> => {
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
      },
      (reason: unknown): string =>
        reason instanceof Error ? reason.message : '파일을 읽지 못했습니다.',
    );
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
    const request =
      attempt.current?.signature === signature
        ? attempt.current
        : { signature, id: crypto.randomUUID().replaceAll('-', '') };
    attempt.current = request;
    setError('');
    setConflict(false);
    await exclusive(
      async (): Promise<void> => {
        const result = await templatesGateway.save({
          ...session,
          ...payload,
          requestId: request.id,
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
      },
      (reason: unknown): string =>
        reason instanceof Error
          ? reason.message
          : '저장 결과를 확인하지 못했습니다. 같은 내용으로 다시 저장해 확인해 주세요.',
    );
  }

  /** 최신 내용은 비교용으로만 읽고 사용자의 명시 재반영 전에는 CAS 기준을 바꾸지 않습니다. */
  async function compareLatest(): Promise<void> {
    if (!basis) return;
    await exclusive(
      async (): Promise<void> => {
        const result = await templatesGateway.read({
          ...session,
          templateId: basis.id,
        });
        if (!alive.current) return;
        if (result.ok) setLatest(result.data.template);
        else setError(result.error.message);
      },
      (): string => '최신 내용을 읽지 못했습니다. 초안은 유지됩니다.',
    );
  }

  /** 사용자가 바꾼 항목을 최신 판본 위에 얹고 그 판본을 새 저장 기준으로 삼습니다. */
  function adoptLatest(): void {
    if (!latest) return;
    const merged = mergeLatest(form.getValues(), basis, latest, file?.filename);
    form.reset(templateFormValues(latest));
    examples.replace(merged.examples);
    for (const field of ['name', 'instructions', 'filename'] as const)
      form.setValue(field, merged[field], { shouldDirty: true });
    setBasis(latest);
    setLatest(null);
    setError('');
    setConflict(false);
    attempt.current = null;
  }

  return {
    basis,
    file,
    busy,
    error,
    conflict,
    latest,
    form,
    examples,
    chooseFile,
    save,
    compareLatest,
    adoptLatest,
  };
}
