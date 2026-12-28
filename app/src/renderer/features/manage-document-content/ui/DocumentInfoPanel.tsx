import type { ContentSession } from '../api/documentContent.api';
import type { JSX } from 'react';
import {
  Button as KitButton,
  Separator,
  Badge as KitBadge,
} from '@renderer/shared/ui/kit';
import { XIcon, PencilIcon } from 'lucide-react';
import { DocumentInfoEditor } from './DocumentInfoEditor';
import { PropertyList } from '@renderer/shared/ui/PropertyList';
import { PropertyItem } from '@renderer/shared/ui/PropertyItem';
import { authorshipLabel } from '../model/documentMetadata';
import { DocumentVersionList } from './DocumentVersionHistory';
import chips from './DocumentChips.module.scss';

import type { DocumentEditingModel } from '../model/useDocumentEditing';
import type { DocumentContent } from '@contracts/documents.contract';
import type { DocumentHistoryModel } from '../model/useDocumentHistory';

type DocumentInfoPanelProps = {
  updateParameters: (change: (next: URLSearchParams) => void) => void;
  session: ContentSession;
  model: DocumentEditingModel;
  editing: false;
  current: DocumentContent;
  dirty: boolean;
  description: string;
  tags: string[];
  history: DocumentHistoryModel;
  versionId: string | null;
  selectVersion: (historyId: string | null) => void;
};

/** 문서 오른쪽의 설명·태그·버전 목록입니다. */
export function DocumentInfoPanel({
  updateParameters,
  session,
  model,
  editing,
  current,
  dirty,
  description,
  tags,
  history,
  versionId,
  selectVersion,
}: DocumentInfoPanelProps): JSX.Element {
  return (
    <aside
      aria-label="문서 정보"
      className="grid grid-cols-1 content-start gap-4 border-t pt-4 @min-[900px]/workspace:sticky @min-[900px]/workspace:top-[calc(-1*var(--page-gutter,24px))] @min-[900px]/workspace:-my-[var(--page-gutter,24px)] @min-[900px]/workspace:-mr-[var(--page-gutter,24px)] @min-[900px]/workspace:min-h-[calc(100vh-120px)] @min-[900px]/workspace:border-t-0 @min-[900px]/workspace:border-l @min-[900px]/workspace:bg-card @min-[900px]/workspace:p-4"
    >
      <div className="flex items-start gap-2">
        <div className="grid flex-1">
          <h2 className="m-0 text-lg font-semibold">문서 정보</h2>
          <p className="m-0 text-xs text-muted-foreground">
            속성 · 원본 · 버전
          </p>
        </div>
        <KitButton
          variant="ghost"
          size="icon-sm"
          aria-label="문서 정보 닫기"
          onClick={(): void =>
            updateParameters((next: URLSearchParams): void => {
              next.delete('panel');
            })
          }
        >
          <XIcon />
        </KitButton>
      </div>
      {/* 시안 DH-04: 머리 아래 줄을 긋고, 이름 칸은 100px로 둡니다. */}
      <Separator />
      {session.canWrite && model.info.draft ? (
        <DocumentInfoEditor model={model.info} />
      ) : (
        session.canWrite &&
        !editing &&
        !!current.documentId && (
          // D-186 6번 A안: 본문 편집에서 뺀 제목·태그·설명은 여기서 고칩니다.
          <KitButton
            size="sm"
            variant="outline"
            className="w-fit"
            disabled={model.busy || dirty}
            onClick={(): void => model.info.begin(current)}
          >
            <PencilIcon />
            제목·태그·설명 고치기
          </KitButton>
        )
      )}
      <PropertyList className="[grid-template-columns:100px_minmax(0,1fr)]!">
        <PropertyItem
          label="설명"
          valueClassName={description ? undefined : chips.muted}
        >
          {description || '없음'}
        </PropertyItem>
        <PropertyItem
          label="태그"
          valueClassName={tags.length > 0 ? undefined : chips.muted}
        >
          {/* 시안 DH-04: 태그는 칩으로 보입니다. 형식·크기는 제목 아래 줄과 같아 빼었습니다. */}
          {tags.length > 0 ? (
            <span className="flex flex-wrap gap-1">
              {tags.map((tag: string): JSX.Element => (
                <KitBadge key={tag} variant="neutral">
                  {tag}
                </KitBadge>
              ))}
            </span>
          ) : (
            '없음'
          )}
        </PropertyItem>
        <PropertyItem label="원본">
          {current.metadata?.source
            ? '변환 당시 버전 연결됨'
            : '연결된 원본 없음'}
        </PropertyItem>
        <PropertyItem label="작성">
          {authorshipLabel(current.authorship, session.principal)}
        </PropertyItem>
        <PropertyItem label="저장 위치">{current.document}</PropertyItem>
      </PropertyList>
      <Separator />
      <DocumentVersionList
        model={history}
        authorship={current.authorship}
        selectedId={versionId}
        onSelect={selectVersion}
      />
    </aside>
  );
}
