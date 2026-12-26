import { useState } from 'react';
import type { JSX } from 'react';
import type { DocumentContent } from '@contracts/documents.contract';
import { notifyReadChange } from '@renderer/shared/lib/readQueries';
import { StatusNotice } from '@renderer/shared/ui/StatusNotice';
import { Button as KitButton } from '@renderer/shared/ui/kit';
import { saveDocumentContent } from '../api/documentContent.api';
import {
  draftMetadataFields,
  editableMetadataSchema,
  replaceMetadata,
} from '../model/documentMetadata';
import type { EditableMetadata } from '../model/documentMetadata';
import { DocumentMetadataForm } from './DocumentMetadataForm';

type DocumentInfoEditorProps = {
  current: DocumentContent;
  /** 저장이 끝나면 화면의 본문·버전을 다시 읽습니다. */
  onSaved: () => Promise<unknown>;
  onCancel: () => void;
};

/**
 * 문서 정보 칸의 ‘고치기’(D-186 6번 A안): 본문 편집에서 뺀 제목·태그·설명을 여기서 고칩니다.
 * 읽은 판본(revision)을 기준으로 저장하며, 다른 곳에서 바뀌었으면 덮어쓰지 않고 다시 읽기를 안내합니다.
 */
export function DocumentInfoEditor({
  current: initial,
  onSaved,
  onCancel,
}: DocumentInfoEditorProps): JSX.Element {
  // 배경 조회로 표시 문서가 바뀌어도 편집을 시작한 전체 파일과 판본을 함께 씁니다.
  const [current] = useState(initial);
  const [fields, setFields] = useState<EditableMetadata>(
    draftMetadataFields(current, current.content),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function save(): Promise<void> {
    const parsed = editableMetadataSchema.safeParse(fields);
    if (!parsed.success || busy) return;
    const content = replaceMetadata(current, current.content, parsed.data);
    if (content === current.content) {
      onCancel();
      return;
    }
    setBusy(true);
    setError('');
    const result = await saveDocumentContent(current, content);
    if (!result.ok) {
      setBusy(false);
      setError(
        result.error.code === 'conflict'
          ? '그사이 문서가 바뀌었습니다. 최신 내용을 다시 읽은 뒤 고쳐 주세요.'
          : result.error.message,
      );
      return;
    }
    notifyReadChange();
    await onSaved();
    setBusy(false);
  }
  return (
    <div className="grid gap-3">
      <DocumentMetadataForm
        base={current}
        content={current.content}
        values={fields}
        disabled={busy}
        onChange={setFields}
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
        <KitButton
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={onCancel}
        >
          취소
        </KitButton>
      </div>
    </div>
  );
}
