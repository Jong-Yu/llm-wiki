import type { JSX } from 'react';
import { StatusNotice } from '@renderer/shared/ui/StatusNotice';
import { Button as KitButton } from '@renderer/shared/ui/kit';
import { editableMetadataSchema } from '../model/documentMetadata';
import type { DocumentInfoEditing } from '../model/useDocumentEditing';
import { DocumentMetadataForm } from './DocumentMetadataForm';

type DocumentInfoEditorProps = { model: DocumentInfoEditing };

/** 문서 정보 칸에서 본문과 별도로 제목·태그·설명을 고칩니다. */
export function DocumentInfoEditor({
  model,
}: DocumentInfoEditorProps): JSX.Element | null {
  const { draft, busy, error, save, cancel, change } = model;
  if (!draft) return null;
  const { base: current, fields } = draft;
  return (
    <div className="grid gap-3">
      <DocumentMetadataForm
        base={current}
        content={current.content}
        values={fields}
        disabled={busy}
        onChange={change}
        hideLegend
      />
      {error && <StatusNotice tone="error">{error}</StatusNotice>}
      <div className="flex gap-2">
        <KitButton
          size="sm"
          disabled={busy || !editableMetadataSchema.safeParse(fields).success}
          onClick={(): void => {
            void save();
          }}
        >
          저장
        </KitButton>
        <KitButton size="sm" variant="outline" disabled={busy} onClick={cancel}>
          취소
        </KitButton>
      </div>
    </div>
  );
}
