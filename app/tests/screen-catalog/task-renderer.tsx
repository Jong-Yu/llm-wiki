// 등록 진행 상세의 여러 상태를 기존 합성 작업(tests/document-task-views/fixtures)으로 실제 앱 틀 안에 띄웁니다.
import { StrictMode } from 'react';
import type { JSX } from 'react';
import { createRoot } from 'react-dom/client';
import { HashRouter, useSearchParams } from 'react-router';
import { AppShell } from '@renderer/app/AppShell';
import { ReadQueriesProvider } from '@renderer/shared/lib/readQueries';
import {
  DocumentTaskDetail,
  DocumentTaskDetailLoading,
  buildDocumentTaskView,
} from '@renderer/features/browse-document-tasks';
import type { DocumentTaskView } from '@renderer/features/browse-document-tasks';
import '@renderer/shared/theme/tokens.css';
import '@renderer/shared/theme/controls.scss';
import { installNotifications } from '../notifications/fixtures';
import {
  fixtureAnalysis,
  fixtureCompleteAnalysis,
  fixturePresentationTask,
  fixtureTask,
} from '../document-task-views/fixtures';

installNotifications();

/** 합성 작업 하나를 상태별로 만듭니다. 서버·AI는 호출하지 않습니다. */
function variant(name: string | null): DocumentTaskView | null {
  const task = fixtureTask();
  switch (name) {
    case 'failed':
      return buildDocumentTaskView(task);
    case 'unconfirmed':
      task.registration.state = 'unconfirmed';
      return buildDocumentTaskView(task);
    case 'converting': {
      const conversion = task.conversions[0];
      if (conversion) {
        conversion.state = 'running';
        conversion.progress = { stage: 'convert', completed: 73, total: 170 };
      }
      return buildDocumentTaskView(task);
    }
    case 'partial': {
      task.registration.state = 'linked';
      const detail = fixtureAnalysis(task);
      task.registration.jobId = detail.job.job_id;
      return buildDocumentTaskView(task, { analysis: detail });
    }
    case 'complete': {
      const detail = fixtureCompleteAnalysis(task);
      task.registration.jobId = detail.job.job_id;
      return buildDocumentTaskView(task, { analysis: detail });
    }
    case 'review': {
      const attempt = task.conversions[0];
      const code = 'ocr_low_or_missing_confidence_text_retained_manual_review_required';
      if (attempt) {
        attempt.state = 'partial';
        attempt.diagnosticCodes = [code];
        attempt.reportSummary = { complete: false, unreadRanges: [`page 6: ${code}`], warnings: [code] };
      }
      return buildDocumentTaskView(task);
    }
    case 'presentation':
      return buildDocumentTaskView(fixturePresentationTask());
    case 'long':
      task.item.title = '등록 문서의 긴 제목과 여러 조건이 함께 들어간 아키텍처 검토 자료 '.repeat(5);
      return buildDocumentTaskView(task);
    default:
      return null;
  }
}

/** 주소의 view 값에 맞는 진행 상세를 그립니다. */
function Fixture(): JSX.Element {
  const [params] = useSearchParams();
  if (params.has('loading'))
    return (
      <DocumentTaskDetailLoading
        error={params.has('error') ? '서버 응답을 확인하지 못했습니다.' : null}
        onRetry={(): void => undefined}
      />
    );
  const task = variant(params.get('view'));
  if (!task) return <p>상태를 고르지 않았습니다.</p>;
  return (
    <DocumentTaskDetail
      task={task}
      sourceName={params.get('view') === 'long' ? task.title : undefined}
      error={params.has('error') ? '서버 응답을 확인하지 못했습니다.' : null}
      showSavedResult
      onAction={(): void => undefined}
    />
  );
}

const root = document.getElementById('root');
if (!root) throw new Error('Missing root');
createRoot(root).render(
  <StrictMode>
    <HashRouter>
      <ReadQueriesProvider identity="screen-catalog-tasks">
        <AppShell>
          <Fixture />
        </AppShell>
      </ReadQueriesProvider>
    </HashRouter>
  </StrictMode>,
);
