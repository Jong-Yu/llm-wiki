import { StrictMode } from 'react';
import type { JSX } from 'react';
import { createRoot } from 'react-dom/client';
import { HashRouter, Route, Routes } from 'react-router';
import type { Location } from 'react-router';
import { AppShell } from '@renderer/app/AppShell';
import { RetainedWorkspace } from '@renderer/app/RetainedWorkspace';
import { NotificationsPage } from '@renderer/pages/notifications/NotificationsPage';
import { NotificationWorkflow } from '@renderer/features/review-source-notifications';
import { DocumentProgressPage } from '@renderer/pages/documents/DocumentProgressPage';
import { ReadQueriesProvider } from '@renderer/shared/lib/readQueries';
import '@renderer/shared/theme/tokens.css';
import '@renderer/shared/theme/controls.scss';
import '@renderer/shared/theme/ui.css';
import { installNotifications, workflowId } from './fixtures';
import type {
  SourceVisualPreviewRequest,
  SourceVisualPreviewResult,
  SourceVisualPreviewReleaseResult,
} from '@contracts/sourceVisualPreviews.contract';
import { fixtureRevision } from '../document-tasks/fixtures';

installNotifications();
if (!window.wiki) throw new Error('알림 테스트 bridge가 없습니다.');
// 이 테스트의 PPT 합성 원본입니다. 실제 Office 변환과 원본 보호는 source-visual-previews에서 검사합니다.
window.wiki.sourceVisualPreviews = {
  read: async (
    request: SourceVisualPreviewRequest,
  ): Promise<SourceVisualPreviewResult> => {
    const sheet = document.createElement('canvas');
    sheet.width = 960;
    sheet.height = 540;
    const ctx = sheet.getContext('2d');
    if (!ctx) throw new Error('캔버스를 열지 못했습니다.');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, sheet.width, sheet.height);
    ctx.fillStyle = '#222';
    ctx.font = 'bold 32px sans-serif';
    ctx.fillText(request.page + '슬라이드에 보관한 본문', 52, 74);
    ctx.font = '22px sans-serif';
    ctx.textAlign = 'center';
    ['센서', '제어기', '경고등'].forEach(
      (name: string, index: number): void => {
        const x = 52 + index * 292;
        ctx.fillStyle = index ? '#fff9eb' : '#f2f4f7';
        ctx.fillRect(x, 112, 270, 90);
        ctx.strokeStyle = index ? '#b89962' : '#cad0d5';
        ctx.strokeRect(x, 112, 270, 90);
        ctx.fillStyle = '#222';
        ctx.fillText(name, x + 135, 166);
      },
    );
    return {
      ok: true,
      data: {
        previewId: request.previewId,
        page: request.page,
        pageCount: 8,
        kind: 'office',
        limited: false,
        dataUrl: sheet.toDataURL('image/png'),
      },
    };
  },
  release: async (): Promise<SourceVisualPreviewReleaseResult> => ({
    ok: true,
  }),
};
const scope = {
  connectionId: 'fixture',
  userId: 'fixture-user',
  tenant: 'fixture',
  profileId: 'default',
  policyRevision: fixtureRevision,
  canPrepare: true,
};
/** 새 작업면을 실제 앱 프레임과 합성 bridge로 검증하고 운영 데이터는 사용하지 않습니다. */
function renderRoutes(location: Location): JSX.Element {
  return (
    <Routes location={location}>
      <Route path="/notifications" element={<NotificationsPage />} />
      <Route
        path="/documents"
        element={
          !new URLSearchParams(location.search).has('initialTarget') ? (
            <DocumentProgressPage />
          ) : (
            <NotificationWorkflow
              scope={{ ...scope }}
              workflowId={workflowId}
              backPath="/library"
              initialTargetDocument={
                new URLSearchParams(location.search).get('initialTarget') ??
                undefined
              }
            />
          )
        }
      />
      <Route path="*" element={<p>격리된 문서 목록</p>} />
    </Routes>
  );
}
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <HashRouter>
      <ReadQueriesProvider identity="isolated-registration-content">
        <AppShell>
          <RetainedWorkspace render={renderRoutes} />
        </AppShell>
      </ReadQueriesProvider>
    </HashRouter>
  </StrictMode>,
);
