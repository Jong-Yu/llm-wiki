import type { JSX } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { DocumentLibrary } from '@renderer/features/browse-document-library';
import { DocumentProgressPage } from './DocumentProgressPage';
import { sourceAnalysisStarter } from './sourceAnalysisStarter';

/** 문서 목록의 업무 흐름과 신규 상세·온톨로지 진입을 페이지에서 연결합니다. */
export function DocumentLibraryPage(): JSX.Element {
  const navigate = useNavigate();
  const [parameters] = useSearchParams();
  if (
    parameters.has('taskId') ||
    parameters.has('workflowId') ||
    parameters.has('jobId')
  )
    return <DocumentProgressPage />;
  return (
    <DocumentLibrary
      analysisStarter={sourceAnalysisStarter}
      onOpenDocument={(document: string): void => {
        void navigate(
          `/document?${new URLSearchParams({ path: document }).toString()}`,
        );
      }}
      onOpenOntology={(document: string): void => {
        void navigate(
          `/ontology?${new URLSearchParams({ path: document }).toString()}`,
        );
      }}
      onOpenSource={(
        sourceId: string,
        version: string,
        document?: string,
      ): void => {
        void navigate(
          document
            ? `/document?${new URLSearchParams({ path: document, view: 'source', sourceVersion: version })}`
            : `/source?${new URLSearchParams({ sourceId, version })}`,
        );
      }}
    />
  );
}
