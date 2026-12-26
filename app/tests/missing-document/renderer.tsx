import { useState } from 'react';
import type { JSX } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { MissingDocument } from '@renderer/features/browse-document-library';
import { ReadQueriesProvider } from '@renderer/shared/lib/readQueries';
import { WorkspaceActivity } from '@renderer/shared/lib/workspaceActivity';
import type { ConnectionResult } from '@contracts/connection.contract';
import type {
  DocumentListRequest,
  DocumentListResult,
} from '@contracts/documents.contract';
import type {
  WorkspaceRequest,
  WorkspaceResult,
} from '@contracts/workspace.contract';
import '@renderer/shared/theme/tokens.css';
import '@renderer/shared/theme/controls.scss';
import '@renderer/shared/theme/ui.css';

declare global {
  interface Window {
    fixtureState: () => Promise<ConnectionResult>;
    fixtureList: (request: DocumentListRequest) => Promise<DocumentListResult>;
    fixtureExecute: (request: WorkspaceRequest) => Promise<WorkspaceResult>;
    restoredCalls: number;
  }
}
window.restoredCalls = 0;
Object.defineProperty(window, 'wiki', {
  value: {
    connection: { getState: () => window.fixtureState() },
    documents: { list: (request: DocumentListRequest) => window.fixtureList(request) },
    workspace: { execute: (request: WorkspaceRequest) => window.fixtureExecute(request) },
  },
});

function Where(): JSX.Element {
  const location = useLocation();
  return <output data-testid="where">{location.pathname + location.search}</output>;
}

/** 실제 ‘찾을 수 없음’ 컴포넌트를 실제 격리 API와 연결한 최소 화면입니다. */
function Harness(): JSX.Element {
  const [restored, setRestored] = useState(0);
  const location = useLocation();
  return (
    <main className="p-4">
      <WorkspaceActivity active={location.pathname === '/document'}>
        <MissingDocument
          path="온도센서-인터페이스.md"
          onRestored={(): void => {
            window.restoredCalls += 1;
            setRestored(restored + 1);
          }}
        />
      </WorkspaceActivity>
      <Where />
    </main>
  );
}
createRoot(document.getElementById('root')!).render(
  <ReadQueriesProvider identity="missing-fixture">
    <MemoryRouter initialEntries={['/document?path=x']}>
      <Routes>
        <Route path="*" element={<Harness />} />
      </Routes>
    </MemoryRouter>
  </ReadQueriesProvider>,
);
