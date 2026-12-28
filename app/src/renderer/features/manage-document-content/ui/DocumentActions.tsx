import type {
  ContentSession,
  DocumentRelationStatus,
} from '../api/documentContent.api';
import type { JSX } from 'react';
import { HeaderActions } from '@renderer/shared/lib/headerActions';
import {
  Button as KitButton,
  Badge as KitBadge,
  Hint,
} from '@renderer/shared/ui/kit';
import { DocumentEditorActions } from './DocumentEditor';
import { InfoIcon } from 'lucide-react';
import { Button } from '@renderer/shared/ui/Button';
import { Icon } from '@renderer/shared/ui/Icon';
import { DocumentExtractionButton } from './DocumentExtraction';

import type { DocumentEditingModel } from '../model/useDocumentEditing';
import type { DocumentExtractionModel } from '../model/useDocumentExtraction';

type DocumentActionsProps = {
  conflictPreview: boolean;
  model: DocumentEditingModel;
  setEditing: (value: boolean) => void;
  editing: boolean;
  session: ContentSession;
  dirty: boolean;
  panelOpen: boolean;
  updateParameters: (change: (next: URLSearchParams) => void) => void;
  relationNeedsRun: boolean;
  versionId: string | null;
  extraction: DocumentExtractionModel;
  extractionBlocked: boolean;
  relationStatus: DocumentRelationStatus;
};

/** 문서 화면 머리줄의 편집·저장·정보·관계 추출 단추입니다. */
export function DocumentActions({
  conflictPreview,
  model,
  setEditing,
  editing,
  session,
  dirty,
  panelOpen,
  updateParameters,
  relationNeedsRun,
  versionId,
  extraction,
  extractionBlocked,
  relationStatus,
}: DocumentActionsProps): JSX.Element {
  return (
    <HeaderActions>
      {conflictPreview ? (
        <KitButton
          variant="outline"
          disabled={model.busy}
          onClick={(): void => setEditing(false)}
        >
          읽기로
        </KitButton>
      ) : editing ? (
        <DocumentEditorActions
          model={model}
          onClose={(): void => setEditing(false)}
        />
      ) : (
        <>
          {!session.canWrite && (
            <KitBadge variant="neutral">읽기 전용 · 편집 권한 없음</KitBadge>
          )}
          {session.canWrite && dirty && (
            <span className="flex items-center gap-1 text-sm text-muted-foreground">
              <span className="inline-block size-2 rounded-full bg-warning" />
              미저장 초안 있음
            </span>
          )}
          <Hint label="문서 정보 · 버전">
            <KitButton
              variant="outline"
              size="icon"
              aria-label="문서 정보"
              aria-pressed={panelOpen}
              onClick={(): void =>
                updateParameters((next: URLSearchParams): void => {
                  if (panelOpen) next.delete('panel');
                  else next.set('panel', 'info');
                })
              }
            >
              <InfoIcon />
            </KitButton>
          </Hint>
          {session.canWrite && (
            <>
              <Button
                variant={relationNeedsRun ? 'surface' : 'primary'}
                type="submit"
                disabled={
                  model.busy || model.restoration !== null || versionId !== null
                }
                onClick={(): void => {
                  setEditing(true);
                }}
              >
                <Icon name="pencil" /> 본문 편집
              </Button>
              <DocumentExtractionButton
                model={extraction}
                disabled={extractionBlocked}
                relationStatus={relationStatus}
              />
            </>
          )}
        </>
      )}
    </HeaderActions>
  );
}
