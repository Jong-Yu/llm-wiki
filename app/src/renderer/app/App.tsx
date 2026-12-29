import { useDocumentRouteTitles } from '@renderer/features/browse-document-library';
import {
  useRouteTitles,
  seenDocumentHeading,
  documentTitleKey,
} from '@renderer/shared/lib/routeTitle';
import { WorkspaceLogin } from '@renderer/features/configure-workspace-tools';
import type { JSX } from 'react';
import {
  Navigate,
  Route,
  Routes,
  useLocation,
  useNavigate,
} from 'react-router';
import type { Location } from 'react-router';
import { DocumentLibraryPage } from '@renderer/pages/documents/DocumentLibraryPage';
import { RegisterDocumentPage } from '@renderer/pages/register/RegisterDocumentPage';
import { DocumentDetailPage } from '@renderer/pages/document/DocumentDetailPage';
import { OntologyMapPage } from '@renderer/pages/ontology/OntologyMapPage';
import { KnowledgeChatPage } from '@renderer/pages/chat/KnowledgeChatPage';
import { ArtifactPreviewPage } from '@renderer/pages/artifact/ArtifactPreviewPage';
import { ConnectionSettingsPage } from '@renderer/pages/settings/ConnectionSettingsPage';
import { SourceDetailPage } from '@renderer/pages/source/SourceDetailPage';
import { AnalysisProposalPage } from '@renderer/pages/analysis/AnalysisProposalPage';
import { AiSessionsPage } from '@renderer/pages/sessions/AiSessionsPage';
import { SessionHistoryPage } from '@renderer/pages/sessions/SessionHistoryPage';
import { AnalysisJobPage } from '@renderer/pages/jobs/AnalysisJobPage';
import { DocumentTasksPage } from '@renderer/pages/tasks/DocumentTasksPage';
import { NotificationsPage } from '@renderer/pages/notifications/NotificationsPage';
import { ReviewQueuePage } from '@renderer/pages/review/ReviewQueuePage';
import { UserGuidePage } from '@renderer/pages/guide/UserGuidePage';
import { ErrorReportPage } from '@renderer/pages/report/ErrorReportPage';
import { WorkspacePage } from '@renderer/shared/ui/WorkspacePage';
import { Button, EmptyState } from '@renderer/shared/ui/kit';
import { TemplatesPage } from '@renderer/pages/templates/TemplatesPage';
import { AdminPage } from '@renderer/pages/admin/AdminPage';
import { AccessRequestPanel } from '@renderer/features/manage-workspace-admin';
import { AppShell } from './AppShell';
import { RetainedWorkspace } from './RetainedWorkspace';

/** 로그인한 작업 공간에서만 목록을 거치지 않고 연 문서의 이름을 읽습니다. */
function WorkspaceTitles(): null {
  const location = useLocation();
  const titles = useRouteTitles();
  const params = new URLSearchParams(location.search);
  const document = params.get('path') ?? params.get('document');
  const detail = location.pathname === '/document';
  const missing =
    !!document &&
    (!titles.has(documentTitleKey(document)) ||
      (detail && seenDocumentHeading(document)?.sizeBytes === undefined));
  useDocumentRouteTitles({
    enabled:
      ['/chat', '/review'].includes(location.pathname) ||
      (missing &&
        ['/document', '/analysis-proposals', '/ontology'].includes(
          location.pathname,
        )),
    includeStatus: detail,
  });
  return null;
}

/** 없는 주소를 임의 문서로 대체하지 않고 현재 위치에서 복구 경로를 제공합니다(시안 NF-03). */
function MissingPage(): JSX.Element {
  const navigate = useNavigate();
  return (
    <WorkspacePage title="찾을 수 없음">
      <EmptyState
        title="없는 주소입니다"
        description="주소가 바뀌었거나 잘못 입력됐습니다."
      >
        <Button
          variant="outline"
          onClick={(): void => void navigate('/documents')}
        >
          문서 목록
        </Button>
      </EmptyState>
    </WorkspacePage>
  );
}

/** 비활성 화면은 마지막 주소를 그대로 받아 내부 대상과 초안을 유지합니다. */
function renderWorkspaceRoutes(location: Location): JSX.Element {
  return (
    <Routes location={location}>
      <Route path="/" element={<Navigate to="/documents" replace />} />
      <Route path="/documents" element={<DocumentLibraryPage />} />
      <Route path="/register" element={<RegisterDocumentPage />} />
      <Route path="/templates" element={<TemplatesPage />} />
      <Route path="/document" element={<DocumentDetailPage />} />
      <Route path="/source" element={<SourceDetailPage />} />
      <Route path="/ontology" element={<OntologyMapPage />} />
      <Route path="/review" element={<ReviewQueuePage />} />
      <Route path="/chat" element={<KnowledgeChatPage />} />
      <Route path="/artifact" element={<ArtifactPreviewPage />} />
      <Route path="/analysis-proposals" element={<AnalysisProposalPage />} />
      <Route path="/sessions" element={<AiSessionsPage />} />
      <Route path="/sessions/history" element={<SessionHistoryPage />} />
      <Route path="/jobs" element={<AnalysisJobPage />} />
      <Route path="/tasks" element={<DocumentTasksPage />} />
      <Route path="/notifications" element={<NotificationsPage />} />
      <Route path="/settings" element={<ConnectionSettingsPage />} />
      <Route path="/guide" element={<UserGuidePage />} />
      <Route path="/report" element={<ErrorReportPage />} />
      <Route path="/admin" element={<AdminPage />} />
      <Route path="*" element={<MissingPage />} />
    </Routes>
  );
}

/** 인증 범위 안에서 상세·작업·세션 경로를 조립하고 이전 화면의 초안을 유지합니다. */
export function App(): JSX.Element {
  const location = useLocation();
  return (
    <WorkspaceLogin
      publicContent={
        location.pathname === '/guide' ? (
          <UserGuidePage standalone />
        ) : undefined
      }
      adminContent={
        location.pathname === '/admin' ? <AdminPage standalone /> : undefined
      }
      waitingRequest={AccessRequestPanel}
    >
      <WorkspaceTitles />
      <AppShell>
        <RetainedWorkspace render={renderWorkspaceRoutes} />
      </AppShell>
    </WorkspaceLogin>
  );
}
