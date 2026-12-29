import type { JSX, ReactNode } from 'react';
import { useLocation, useSearchParams } from 'react-router';
import {
  MissingDocument,
  SourceDetail,
  SourceFileName,
} from '@renderer/features/browse-document-library';
import { ManageDocumentContent } from '@renderer/features/manage-document-content';
import { sourceAnalysisStarter } from '../documents/sourceAnalysisStarter';
import {
  DocumentRegistrationBadge,
  DocumentRegistrationTab,
} from './DocumentRegistrationTab';
import {
  RegistrationReadingDocument,
  registrationReadingReference,
} from './RegistrationReadingDocument';

/** 문서 상세의 ‘원본’ 탭입니다. 원본 상세를 머리줄 단추 없이 그대로 넣습니다. */
function renderSource(
  sourceId: string,
  version: string,
  onVersionChange: (version: string) => void,
): ReactNode {
  return (
    <SourceDetail
      key={`${sourceId}:${version}`}
      sourceId={sourceId}
      version={version}
      analysisStarter={sourceAnalysisStarter}
      embedded={{ onVersionChange }}
    />
  );
}

function renderSourceName(sourceId: string, version: string): ReactNode {
  return (
    <SourceFileName
      sourceId={sourceId}
      version={version}
      fallback="원본 연결됨"
    />
  );
}

function renderProgress(
  document: string,
  sourceId: string | null,
  sourceVersion: string | null,
): ReactNode {
  return (
    <DocumentRegistrationTab
      document={document}
      sourceId={sourceId}
      sourceVersion={sourceVersion}
    />
  );
}

function renderProgressBadge(
  document: string,
  sourceId: string | null,
  sourceVersion: string | null,
  onRunningChange: (running: boolean) => void,
): ReactNode {
  return (
    <DocumentRegistrationBadge
      document={document}
      sourceId={sourceId}
      sourceVersion={sourceVersion}
      onRunningChange={onRunningChange}
    />
  );
}

function renderMissing(path: string, retry: () => void): ReactNode {
  return <MissingDocument path={path} onRestored={retry} />;
}

/** 신규 상세 경로의 문서 참조를 읽고 기능에 전달합니다. 인증 선택은 기존 앱 연결을 따릅니다. */
export function DocumentDetailPage(): JSX.Element {
  const [parameters] = useSearchParams();
  const location = useLocation();
  const path = parameters.get('path') ?? '';
  const progress = registrationReadingReference(location.state);
  if (progress)
    return (
      <RegistrationReadingDocument
        key={`${path}:${progress.path}`}
        path={path}
        progress={progress}
      />
    );
  return (
    <ManageDocumentContent
      key={path}
      path={path}
      renderSource={renderSource}
      renderSourceName={renderSourceName}
      renderProgress={renderProgress}
      renderProgressBadge={renderProgressBadge}
      renderMissing={renderMissing}
    />
  );
}
