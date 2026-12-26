import { StrictMode, useState } from 'react';
import type { JSX } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { AiSessions } from '../../src/renderer/features/browse-ai-sessions/ui/AiSessions';
import { AnalysisJobWorkspace } from '@renderer/features/browse-ai-sessions/ui/AnalysisJobWorkspace';
import { KnowledgeComparisons } from '@renderer/features/browse-ai-sessions/ui/KnowledgeComparisons';
import {
  finishedScopeKey,
  readFinished,
  recordFinished,
} from '@renderer/features/browse-ai-sessions/model/finishedActivities';
import {
  analysisDetailSchema,
  type AnalysisDetail,
} from '@contracts/analysis.contract';
import { WorkspaceActivity } from '../../src/renderer/shared/lib/workspaceActivity';
import '../../src/renderer/shared/theme/tokens.css';
import '../../src/renderer/shared/theme/controls.scss';
import { AppShell } from '../../src/renderer/app/AppShell';
import { ReadQueriesProvider } from '../../src/renderer/shared/lib/readQueries';
import {
  visualConnection,
  visualActivity,
  visualJob,
  visualJobId,
  visualComparisonId,
  visualComparisonList,
  visualComparisonDetail,
} from './visualFixtures';
import { ImportDocumentProgress } from '@renderer/features/import-document-content/ui/ImportDocumentProgress';
import { ImportProcessingSession } from '@renderer/features/import-document-content/model/ImportProcessingSession';
import type {
  ImportProcessingApi,
  ImportRegisteredSource,
} from '@renderer/features/import-document-content/model/importProcessing.types';
import type {
  SourceConversionRun,
  SourceConversionResult,
} from '@contracts/sourceConversion.contract';
const conversionFailure = new URLSearchParams(location.search).has(
  'conversionFailure',
);
const visual = new URLSearchParams(location.search).has('visual');
const scenario = new URLSearchParams(location.search).get('scenario');
const polling = scenario === 'poll';
const olderId = '9'.repeat(32);
const owner = finishedScopeKey('fixture-user', 'fixture');

// 같은 문서의 두 결과 중 한 쪽만 읽거나, 이전 기준의 영수증만 남은 경우를 만든다.
function jobWithReceipts(): AnalysisDetail {
  const detail = visualJob();
  const summary = detail.job.result_summary;
  const requestId = '6'.repeat(32);
  detail.job.outputs.push('ontology');
  summary.saved_count = summary.required_count = 2;
  summary.results.push({
    ...summary.results[0],
    request_id: requestId,
    stage: 'extract_ontology',
  });
  if (scenario === 'partial' || scenario === 'oldBasis') {
    detail.receiptErrors.push({ requestId, message: '온톨로지 조회 실패' });
    if (scenario === 'partial') return analysisDetailSchema.parse(detail);
    // 이전 기준의 같은 산출물은 누락된 현재 요청을 대신할 수 없다.
    summary.results.push({
      ...summary.results[1],
      request_id: olderId,
      current_scope: false,
      basis_current: false,
    });
  }
  const receipt = structuredClone(detail.receipts[0]);
  receipt.request_id = scenario === 'oldBasis' ? olderId : requestId;
  if (receipt.receipt) receipt.receipt.stage = 'extract_ontology';
  if (scenario === 'changed') receipt.current_output = { status: 'changed' };
  detail.receipts.push(receipt);
  return analysisDetailSchema.parse(detail);
}

if (scenario === 'source') {
  const activity = {
    connectionId: 'fixture',
    startedAt: '2026-01-01T00:00:00Z',
    status: 'running',
  } as const;
  recordFinished(
    owner,
    [
      {
        ...activity,
        kind: 'analysis',
        id: visualJobId,
        document: 'fixture.md',
      },
      { ...activity, kind: 'analysis', id: olderId, document: 'other.md' },
      { ...activity, kind: 'question', id: visualJobId },
    ],
    [],
  );
}

type Checks = {
  mode: 'ok' | 'forbidden' | 'network';
  hold: boolean;
  waiting: boolean;
  release: () => void;
  reads: number;
  pause: 'list' | 'read' | null;
  stops: string[];
  finishedCount: () => number;
};
const checks: Checks = {
  mode: 'ok',
  hold: false,
  waiting: false,
  release: (): void => {},
  reads: 0,
  pause: null,
  stops: [],
  finishedCount: (): number => readFinished(owner).length,
};
Reflect.set(window, '__sessionChecks', checks);
/** 지정한 자동 조회 한 건만 붙잡아 다음 사용자 요청이 먼저 끝나게 합니다. */
async function pausePoll(stage: 'list' | 'read'): Promise<void> {
  if (checks.pause !== stage) return;
  checks.pause = null;
  checks.waiting = true;
  await new Promise<void>((resolve: () => void): void => {
    checks.release = resolve;
  });
  checks.waiting = false;
}
Object.defineProperty(window, 'wiki', {
  configurable: true,
  value: {
    connection: {
      getState: async (): Promise<unknown> =>
        visual
          ? visualConnection
          : {
              ok: true,
              data: {
                status: 'connected',
                connectionId: 'fixture',
                userId: 'fixture-user',
                policyRevision: 'e'.repeat(64),
                selection: { tenant: 'fixture', profile: 'default' },
                workspaces: [{ id: 'fixture', permissions: ['read'] }],
              },
            },
    },
    analysis: {
      read: async (): Promise<unknown> => ({
        ok: true,
        data: jobWithReceipts(),
      }),
      list: async (request: { cursor: string | null }): Promise<unknown> => {
        if (visual)
          return {
            ok: true,
            data: {
              items: [
                visualJob(undefined, undefined, undefined, true).job,
                visualJob(
                  '설계/온도-센서-인터페이스.md',
                  '온도 센서 인터페이스',
                  '4'.repeat(32),
                ).job,
                visualJob(
                  '설계/운전-모드-전환.md',
                  '운전 모드 전환 검토',
                  '5'.repeat(32),
                ).job,
              ],
              nextCursor: null,
              complete: true,
              truncated: false,
              skippedCount: 0,
              requiresRefresh: false,
            },
          };
        if (checks.hold) {
          checks.waiting = true;
          await new Promise<void>((resolve: () => void): void => {
            checks.release = resolve;
          });
          checks.waiting = false;
        }
        if (checks.mode === 'forbidden')
          return {
            ok: false,
            error: {
              code: 'forbidden',
              status: 403,
              message: '접근 거부 검증',
            },
          };
        if (checks.mode === 'network')
          return {
            ok: false,
            error: { code: 'network_error', message: '네트워크 실패 검증' },
          };
        return {
          ok: true,
          data: {
            items: [
              {
                job_id: 'a'.repeat(32),
                registration: { title: '이전 분석 자료' },
                source_ref: {
                  source_id: 'b'.repeat(32),
                  source_version: 'c'.repeat(32),
                },
                targets: [
                  {
                    document:
                      scenario === 'paged' && !request.cursor
                        ? 'other.md'
                        : 'fixture.md',
                  },
                ],
                result_summary: { status: 'complete' },
                state: 'claimed',
                reported_status: 'complete',
                lease_status: 'none',
              },
            ],
            nextCursor: request.cursor ? null : 'next',
            complete: !!request.cursor,
            truncated: false,
            skippedCount: 0,
            requiresRefresh: false,
          },
        };
      },
    },
    knowledgeComparisons: {
      list: async (): Promise<unknown> => {
        await pausePoll('list');
        return visualComparisonList;
      },
      read: async ({
        comparisonId,
      }: {
        comparisonId: string;
      }): Promise<unknown> => {
        checks.reads += 1;
        const response = structuredClone(visualComparisonDetail);
        if (response.ok) {
          response.data.comparison.record.id = comparisonId;
          if (polling && comparisonId === olderId && !checks.stops.length)
            response.data.local.status = 'running';
        }
        await pausePoll('read');
        return response;
      },
      stopLocal: async ({
        comparisonId,
      }: {
        comparisonId: string;
      }): Promise<unknown> => {
        checks.stops.push(comparisonId);
        const response = structuredClone(visualComparisonDetail);
        if (response.ok) response.data.comparison.record.id = comparisonId;
        return response;
      },
      restart: async (): Promise<unknown> => {
        checks.waiting = true;
        await new Promise<void>((resolve: () => void): void => {
          checks.release = resolve;
        });
        checks.waiting = false;
        return {
          ok: false,
          error:
            scenario === 'recovery'
              ? { code: 'recovery_unavailable', message: '확인 기록 조회 실패' }
              : { code: 'conflict', message: '대조 판본 충돌' },
        };
      },
    },
    ...(visual
      ? {
          aiSessions: { read: async (): Promise<unknown> => visualActivity },
          knowledgeComparisons: {
            list: async (): Promise<unknown> => visualComparisonList,
            read: async (): Promise<unknown> => visualComparisonDetail,
          },
        }
      : {}),
    aiSessions: {
      read: async (): Promise<unknown> => ({
        ok: true,
        data: {
          activities: [],
          usage: {
            provider: 'codex',
            status: 'unavailable',
            accountLabel: null,
            checkedAt: null,
            stale: false,
            windows: [],
            message: null,
          },
        },
      }),
    },
    questionRuns: {
      list: async (): Promise<unknown> => ({
        ok: true,
        data: { items: [], nextCursor: null, incomplete: false },
      }),
    },
  },
});

const conversionScope = {
  connectionId: 'fixture',
  userId: 'fixture-user',
  tenant: 'fixture',
  profileId: 'default',
  policyRevision: 'e'.repeat(64),
  canRegister: true,
  canPrepare: true,
  canExtract: true,
};
const conversionRegistered: ImportRegisteredSource = {
  cleanupWarningCount: 0,
  item: {
    kind: 'source',
    sourceId: 'b'.repeat(32),
    sourceVersion: 'c'.repeat(32),
    sourceSha256: 'e'.repeat(64),
    registrationRevision: 'e'.repeat(64),
    title: '변환 실패 검증 PDF',
    sizeBytes: 3400,
    format: 'pdf',
    linkedDocumentCount: 0,
    analysisStatus: 'not_started',
  },
};
const failedConversion: SourceConversionRun = {
  requestId: 'd'.repeat(32),
  source: {
    sourceId: 'b'.repeat(32),
    sourceVersion: 'c'.repeat(32),
    sourceSha256: 'e'.repeat(64),
    registrationRevision: 'e'.repeat(64),
  },
  state: 'partial',
  format: 'pdf',
  progress: null,
  receiptState: 'saved',
  reference: null,
  message: '원본은 보관됐지만 전체 본문 변환을 완료하지 못했습니다.',
  diagnosticCodes: ['worker_failed'],
  cleanupWarning: false,
  report: {
    method: 'ocr',
    units: [],
    complete: false,
    unread_ranges: [
      'remaining source: worker_failed',
      'remaining source: conversion_timeout',
      'whole source: empty_conversion',
    ],
    warnings: [],
    origin: 'client_reported',
    coverage: 'reported_units_only',
    original_coverage: 'not_verified',
    semantic_validation: 'not_run',
    diagnostics: [],
    unit_methods: {},
  },
};
let conversionRetries = 0;
const conversionApi: ImportProcessingApi = {
  conversionRead: async (): Promise<SourceConversionResult> => ({
    ok: true,
    data: failedConversion,
  }),
  conversionStart: async (): Promise<SourceConversionResult> => {
    conversionRetries += 1;
    Reflect.set(window, '__conversionRetries', conversionRetries);
    return { ok: true, data: failedConversion };
  },
  register: async (): Promise<never> => {
    throw new Error('Partial conversion must not register');
  },
  inspectJob: async (): Promise<never> => {
    throw new Error('Partial conversion must not inspect');
  },
  executeJob: async (): Promise<never> => {
    throw new Error('Partial conversion must not execute');
  },
};
const conversionSession = new ImportProcessingSession(
  conversionScope,
  conversionRegistered,
  'fixture.md',
  true,
  conversionApi,
);
if (conversionFailure) void conversionSession.begin();

/** 실제 목록을 보관/활성 전환해 숨겨진 자료의 수명도 검사합니다. */
function Fixture(): JSX.Element {
  const [active, setActive] = useState(true);
  if (conversionFailure)
    return (
      <MemoryRouter>
        <ImportDocumentProgress
          scope={conversionScope}
          registered={conversionRegistered}
          targetDocument="fixture.md"
          session={conversionSession}
          onNewRegistration={(): void => {}}
        />
      </MemoryRouter>
    );
  if (visual)
    return (
      <MemoryRouter initialEntries={['/sessions']}>
        <AppShell>
          <AiSessions
            filter={{ sourceId: null, sourceVersion: null, document: null }}
            comparisonId={'f'.repeat(32)}
          />
        </AppShell>
      </MemoryRouter>
    );
  return (
    <MemoryRouter>
      <button
        type="button"
        style={{ minHeight: 32 }}
        onClick={(): void => setActive(!active)}
      >
        화면 전환
      </button>
      <WorkspaceActivity active={active}>
        <div
          hidden={!active}
          data-catalog="true"
          data-workspace-container
          style={{ containerName: 'workspace', containerType: 'inline-size' }}
        >
          {polling ||
          scenario === 'older' ||
          scenario === 'restart' ||
          scenario === 'recovery' ? (
            <KnowledgeComparisons
              jobId={null}
              documentPath={null}
              comparisonId={
                polling || scenario === 'older' ? olderId : visualComparisonId
              }
            />
          ) : scenario === 'source' ? (
            <AiSessions
              filter={{
                sourceId: 'b'.repeat(32),
                sourceVersion: 'c'.repeat(32),
                document: null,
              }}
            />
          ) : scenario &&
            ['partial', 'current', 'changed', 'oldBasis'].includes(scenario) ? (
            <AnalysisJobWorkspace jobId={visualJobId} />
          ) : (
            <AiSessions
              filter={{
                sourceId: null,
                sourceVersion: null,
                document: 'fixture.md',
              }}
            />
          )}
        </div>
      </WorkspaceActivity>
    </MemoryRouter>
  );
}
const root = document.getElementById('root');
if (!root) throw new Error('Missing fixture root');
createRoot(root).render(
  <StrictMode>
    <ReadQueriesProvider identity="session-fixture">
      <Fixture />
    </ReadQueriesProvider>
  </StrictMode>,
);
