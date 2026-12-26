import { StrictMode, useEffect, useState } from 'react';
import type { JSX } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { HashRouter } from 'react-router';
import { ProposalDiagnostics } from '../../src/renderer/features/review-analysis-proposals/ui/ProposalDiagnostics';
import { MissingClaimDecisionForm } from '../../src/renderer/features/review-analysis-proposals/ui/ProposalForms';
import { ProposalFormDrafts } from '../../src/renderer/features/review-analysis-proposals/model/ProposalFormDrafts';
import { verifiedProposalReports } from '../../src/renderer/features/review-analysis-proposals/model/proposalReports';
import { readDiagnosticFindings } from '../../src/renderer/features/review-analysis-proposals/model/diagnosticFindings';
import type { DiagnosticFindingsResult } from '../../src/renderer/features/review-analysis-proposals/model/diagnosticFindings';
import type {
  ProposalRecord,
  DecisionFields,
} from '../../src/renderer/features/review-analysis-proposals/model/analysisProposal.schema';
import { z } from 'zod';
import { knowledgeValueSchema } from '@contracts/knowledge.contract';
import type { KnowledgeValue } from '@contracts/knowledge.contract';
import styles from '../../src/renderer/features/review-analysis-proposals/ui/ReviewAnalysisProposals.module.scss';
import { fixture, sourceContent } from './fixtures';
import type {
  ProposalExecutionBridge,
  ProposalExecutionStart,
  ProposalExecutionResult,
} from '@contracts/proposalExecution.contract';
import { ReviewAnalysisProposals } from '../../src/renderer/features/review-analysis-proposals/ui/ReviewAnalysisProposals';
import type {
  AnalysisProposalsBridge,
  AnalysisProposalRequest,
  AnalysisProposalResult,
} from '@contracts/analysisProposals.contract';
import type {
  RecoveryRequest,
  RecoveryResult,
} from '@contracts/recovery.contract';
import type { FixtureMode } from './fixtures';
import '../../src/renderer/shared/theme/tokens.css';
import '../../src/renderer/shared/theme/controls.scss';
import '../../src/renderer/shared/theme/ui.css';
import { AppShell } from '../../src/renderer/app/AppShell';
import { visualActivity } from '../ai-sessions/visualFixtures';

type SentenceCase = 'same' | 'changed' | 'repeated' | 'unsupported';
type Checks = {
  ready: boolean;
  failNextRead: boolean;
  rejectExecution: boolean;
  failValidation: boolean;
  edits: number;
  calls: string[];
  lastDecision: DecisionFields | null;
  sentenceRuns: ProposalExecutionStart[];
  switch: (mode: FixtureMode) => string;
  lock: (value: boolean) => void;
  model: (mode: FixtureMode) => DiagnosticFindingsResult | null;
  lineChecks: () => Record<string, boolean>;
  showForms: () => void;
  showWorkspace: (
    loaded: boolean,
    missingCount?: number,
    mode?: SentenceCase,
  ) => void;
  batchSizes: number[];
};
const checks: Checks = {
  ready: false,
  failNextRead: false,
  rejectExecution: false,
  failValidation: false,
  edits: 0,
  calls: [],
  batchSizes: [],
  lastDecision: null,
  sentenceRuns: [],
  switch: (): string => '',
  lock: (): void => {},
  model: (): null => null,
  lineChecks: (): Record<string, boolean> => ({}),
  showForms: (): void => {},
  showWorkspace: (): void => {},
};
Reflect.set(window, '__diagnosticChecks', checks);
let select: (mode: FixtureMode) => void = (): void => {};
let lock: (value: boolean) => void = (): void => {};
checks.switch = (mode: FixtureMode): string => {
  flushSync((): void => select(mode));
  return document.body.innerText;
};
checks.lock = (value: boolean): void => flushSync((): void => lock(value));
Reflect.set(
  window,
  'wiki',
  new Proxy(
    {},
    {
      get: (_target: object, property: string | symbol): never => {
        checks.calls.push(String(property));
        throw new Error(
          '진단 화면은 직접 서버 쓰기나 AI 실행을 호출하지 않습니다.',
        );
      },
    },
  ),
);

/** 같은 실제 컴포넌트의 입력만 바꾸며 판본 전환 시 이전 진단의 즉시 숨김을 확인합니다. */
type FixtureProps = { records: Map<FixtureMode, ProposalRecord> };
function Fixture({ records }: FixtureProps): JSX.Element {
  const [mode, setMode] = useState<FixtureMode>('v2');
  const [locked, setLocked] = useState(false);
  const [showForms, setShowForms] = useState(false);
  const [workspace, setWorkspace] = useState<boolean | null>(null);
  const [baseline] = useState((): ProposalRecord | undefined =>
    records.get('v2'),
  );
  const [executionGateway] = useState((): ProposalExecutionBridge => ({
    start: async (
      request: ProposalExecutionStart,
    ): Promise<ProposalExecutionResult> => {
      const record = records.get('v2');
      const claim = record?.missing_claims[0];
      if (!request.sentence || !record || !claim || request.semanticCheck)
        throw new Error('Unexpected whole-document execution');
      checks.sentenceRuns.push(request);
      if (checks.rejectExecution)
        return {
          ok: false,
          error: {
            code: 'proposal_state_changed',
            status: 409,
            message: '접수 전 판본 변경',
          },
        };
      const revision = request.requestId.repeat(2);
      const target = request.sentence.target;
      const candidate = {
        candidate_id: request.requestId,
        candidate_revision: revision,
      };
      const changed = record.proposal_id === '5'.repeat(32);
      const repeated = record.proposal_id === '6'.repeat(32);
      const added = repeated
        ? []
        : [
            changed
              ? {
                  ...claim,
                  claim_id: '8'.repeat(64),
                  value: {
                    ...claim.value,
                    predicate: 'causes',
                    evidence: '센서는 조건 A에서 경고를 보낸다.',
                  },
                }
              : claim,
          ];
      records.set('v2', {
        ...record,
        state_revision: revision,
        candidate_ref: repeated ? record.candidate_ref : candidate,
        active_execution_id: request.requestId,
        events: [
          ...record.events,
          { kind: 'result_linked', execution_id: request.requestId },
        ],
        preview_claims: [...record.preview_claims, ...added],
        missing_claims:
          changed || repeated
            ? record.missing_claims
            : record.missing_claims.slice(1),
        decisions: [
          {
            action: 'reextract',
            old_claim_id: claim.claim_id,
            sentence_target: { ...target },
            sentence_line: repeated ? 1 : 2,
            decision_id: request.requestId,
          },
        ],
        resolution_bindings:
          changed || repeated
            ? []
            : [
                {
                  decision_id: request.requestId,
                  new_claim_id: claim.claim_id,
                  reason: 'explicit_same_id_resolution',
                },
              ],
        result_links: [
          {
            mode: 'candidate',
            execution_id: request.requestId,
            candidate_ref: candidate,
            result_ref: {
              sentence_target: { ...target },
              sentence_line: repeated ? 1 : 2,
              added_claim_ids: added.map(
                (item: { claim_id: string }): string => item.claim_id,
              ),
            },
          },
        ],
        current_reports: [],
      });
      return {
        ok: true,
        data: {
          proposalId: request.proposalId,
          executionId: request.requestId,
          local: {
            status: 'exited',
            phase: 'candidate_ready',
            errorCode: null,
            requestId: request.requestId,
            preview: '',
            previewTruncated: false,
            cleanupWarning: false,
          },
          server: {
            state: 'candidate_ready',
            state_revision: revision,
            sentence_target: { ...target },
          },
        },
      };
    },
    read: async (): Promise<never> => {
      throw new Error('Unexpected execution read');
    },
    cancel: async (): Promise<never> => {
      throw new Error('Unexpected cancellation');
    },
  }));
  const [gateway] = useState((): AnalysisProposalsBridge => ({
    execute: async (
      request: AnalysisProposalRequest,
    ): Promise<AnalysisProposalResult> => {
      checks.calls.push(`proposal:${request.operation}`);
      if (request.operation === 'read' && checks.failNextRead) {
        checks.failNextRead = false;
        return {
          ok: false,
          error: { code: 'read_failed', message: '추출 결과 조회 시간 초과' },
        };
      }
      if (request.operation === 'validate' && checks.failValidation)
        return {
          ok: false,
          error: { code: 'read_failed', message: '반영 직전 검사 실패' },
        };
      const value = records.get('v2');
      if (!value) throw new Error('Workspace fixture missing');
      if (
        request.operation === 'submit' &&
        value.proposal_id === '5'.repeat(32)
      ) {
        if (
          request.input.resolution_bindings[0]?.new_claim_id !==
            '8'.repeat(64) ||
          request.input.resolution_bindings[0].decision_id !==
            value.active_execution_id ||
          request.input.expected_state_revision !== value.state_revision ||
          JSON.stringify(request.input.submission) !==
            JSON.stringify(value.submission)
        )
          throw new Error('Unrelated binding or edited candidate');
        const next = {
          ...value,
          state_revision: request.input.request_id.repeat(2),
          resolution_bindings: request.input.resolution_bindings,
        };
        records.set('v2', next);
        return { ok: true, data: next, traceId: 'explicit-binding' };
      }
      if (
        request.operation === 'decide-many' &&
        value.missing_claims.length === 101
      ) {
        if (value.state_revision !== request.input.expected_state_revision)
          throw new Error('Batch did not use the last confirmed revision');
        checks.batchSizes.push(request.input.items.length);
        const next = {
          ...value,
          state_revision: request.input.request_id.repeat(2),
          decisions: [
            ...value.decisions,
            ...request.input.items.map(
              (item: (typeof request.input.items)[number]): KnowledgeValue => ({
                ...item,
                action: request.input.action,
                candidate_ref: value.candidate_ref,
              }),
            ),
          ],
        };
        records.set('v2', next);
        return { ok: true, data: next, traceId: 'batch-fixture' };
      }
      if (request.operation !== 'read' && request.operation !== 'validate')
        throw new Error('Read-only workspace fixture');
      // 읽기 전용 서버 검사: 현재 후보와 같은 참조로 자동 검사만 통과, 의미 검사는 미실행입니다.
      if (request.operation === 'validate' && value.candidate_ref)
        return {
          ok: true,
          data: {
            proposal_id: value.proposal_id,
            state_revision: value.state_revision,
            candidate_ref: value.candidate_ref,
            automatic: 'passed',
            semantic: 'not_run',
            human_approval: false,
          },
          traceId: 'visual-fixture',
        };
      if (request.operation === 'validate')
        throw new Error('Fixture has no candidate');
      return { ok: true, data: value, traceId: 'visual-fixture' };
    },
  }));
  const [drafts] = useState((): ProposalFormDrafts => {
    const value = new ProposalFormDrafts();
    value.prepare.set('a11y', {
      document: 'diagnostic.md',
      contexts: '{invalid',
    });
    value.decision.set('a11y', {
      action: 'exclude',
      reason: '원문 확인이 필요한 제외',
      evidence: '',
      replacement: '',
      checkedWhole: false,
    });
    return value;
  });
  useEffect((): void => {
    checks.showForms = (): void => setShowForms(true);
    checks.showWorkspace = (
      loaded: boolean,
      missingCount: number = 1,
      scenario: SentenceCase = 'same',
    ): void => {
      Reflect.set(window, 'wiki', {
        aiSessions: {
          read: async (): Promise<unknown> =>
            visualActivity.ok
              ? {
                  ...visualActivity,
                  data: { ...visualActivity.data, activities: [] },
                }
              : visualActivity,
        },
        connection: {
          getState: async (): Promise<unknown> => ({
            ok: true,
            data: {
              status: 'connected',
              connectionId: 'fixture',
              serverUrl: 'http://fixture.invalid',
              userId: 'fixture',
              policyRevision: 'fixture',
              selection: { tenant: 'fixture', profile: 'fixture' },
              checkedAt: '2026-10-31T00:00:00Z',
              workspaces: [
                {
                  id: 'fixture',
                  displayName: '합성 작업 공간',
                  permissions: [
                    'read',
                    'ontology_write',
                    'ontology_review',
                    'source_write',
                  ],
                  defaultProfile: 'fixture',
                  profiles: [{ id: 'fixture', domain: null, viewpoint: null }],
                },
              ],
            },
          }),
        },
        recovery: {
          execute: async (
            request: RecoveryRequest,
          ): Promise<RecoveryResult> => ({
            ok: true,
            data: {
              entries:
                request.operation === 'put'
                  ? [
                      {
                        kind: request.kind,
                        key: request.key,
                        payload: request.payload,
                        revision: 'a'.repeat(64),
                        savedAt: '2026-10-31T00:00:00Z',
                      },
                    ]
                  : [],
              cleanupWarningCount: 0,
            },
          }),
        },
      });
      const current = baseline;
      if (current && loaded) {
        const old =
          scenario === 'changed'
            ? '센서는 예전 조건에서 경고를 보냈다.'
            : '센서는 조건 A에서 경고를 보낸다.';
        const repeated = scenario === 'repeated';
        const lines = repeated
          ? ['🟠 앞 문장.', old, '다른 곳.', old]
          : sourceContent.trimEnd().split('\n');
        const content = repeated ? lines.join(' ') : sourceContent;
        let position = 0;
        const claim = {
          claim_id: '7'.repeat(64),
          collection: 'relations' as const,
          value: {
            subject: 'sensor',
            predicate: 'produces',
            object: 'warning',
            evidence: { quote: old, start_line: 2, end_line: 2 },
            condition: '조건 A',
          },
          decision: 'defer',
        };
        const claims =
          missingCount === 1
            ? [claim]
            : Array.from({ length: missingCount }, (_, index) => ({
                ...claim,
                claim_id: index.toString(16).padStart(64, '0'),
              }));
        records.set('v2', {
          ...current,
          ...(scenario === 'unsupported'
            ? {}
            : {
                sentence_ranges: lines.map(
                  (text: string, index: number): [number, number, number] => {
                    const start = position;
                    position += Array.from(text).length + 1;
                    return [start, position - 1, repeated ? 1 : index + 1];
                  },
                ),
              }),
          decisions: [],
          resolution_bindings: [],
          proposal_id:
            scenario === 'changed'
              ? '5'.repeat(32)
              : repeated
                ? '6'.repeat(32)
                : scenario === 'unsupported'
                  ? '4'.repeat(32)
                  : missingCount === 1
                    ? current.proposal_id
                    : 'd'.repeat(32),
          basis: {
            ...current.basis,
            documents: [
              {
                document: 'diagnostic.md',
                source: {
                  ...knowledgeValueSchema.parse(
                    current.basis.documents[0]?.source,
                  ),
                  content,
                },
              },
            ],
            previous: {
              ...current.basis.previous,
              graph: current.submission,
              claims,
              source: current.basis.documents[0]?.source
                ? knowledgeValueSchema.parse(current.basis.documents[0].source)
                : null,
              source_restoration: 'restored',
            },
          },
          missing_claims: claims,
        });
      }
      location.hash =
        '/analysis-proposals?document=diagnostic.md' +
        (loaded ? `&proposalId=${records.get('v2')?.proposal_id ?? ''}` : '');
      setWorkspace(loaded);
    };
    select = setMode;
    lock = setLocked;
  }, [records, baseline]);
  const record = records.get(mode);
  if (!record) throw new Error('Fixture not found');
  if (workspace !== null)
    return (
      <HashRouter>
        <AppShell>
          <ReviewAnalysisProposals
            gateway={gateway}
            executionGateway={executionGateway}
            initialDocument="diagnostic.md"
            initialProposalId={workspace ? records.get('v2')?.proposal_id : ''}
          />
        </AppShell>
      </HashRouter>
    );
  return (
    <HashRouter>
      <main
        className={styles.workspace}
        style={{
          display: 'block',
          padding: 24,
          maxWidth: 1100,
          margin: 'auto',
        }}
      >
        <h1>추출 결과의 진단 검토 · 합성 자료</h1>
        {showForms ? (
          <>
            <MissingClaimDecisionForm
              drafts={drafts}
              draftKey="a11y"
              canRestore={true}
              graph={record.submission}
              claim={{
                claim_id: '7'.repeat(64),
                collection: 'relations',
                value: {
                  subject: 'sensor',
                  predicate: 'produces',
                  object: 'warning',
                  condition: '조건 A',
                  evidence: '센서는 조건 A에서 경고를 보낸다.',
                },
                decision: 'defer',
              }}
              disabled={false}
              restCount={2}
              onDecide={(values: DecisionFields): void => {
                checks.lastDecision = values;
                checks.calls.push('decision');
              }}
            />
          </>
        ) : (
          <ProposalDiagnostics
            record={record}
            report={{
              proposal_id: record.proposal_id,
              state_revision: record.state_revision,
              automatic: 'pass',
            }}
            onEditCandidate={(): void => {
              checks.edits += 1;
            }}
            editingDisabled={locked}
          />
        )}
      </main>
    </HashRouter>
  );
}

/** 실제 hash 검증을 통과한 자료로 시작하고 테스트를 위한 모의 서버 호출은 만들지 않습니다. */
async function start(): Promise<void> {
  const records = new Map<FixtureMode, ProposalRecord>();
  for (const mode of [
    'v1',
    'v2',
    'stale',
    'tampered',
    'malformed',
    'wrong_quote',
    'wrong_target',
    'changed_candidate',
    'sentence',
    'tampered_sentence',
    'normalized_only',
  ] satisfies FixtureMode[])
    records.set(mode, await fixture(mode));
  checks.model = (mode: FixtureMode): DiagnosticFindingsResult | null => {
    const record = records.get(mode);
    if (!record) return null;
    const reports = z
      .array(
        z.object({
          report: z.object({
            diagnostics: z.object({ report: z.unknown().optional() }),
          }),
        }),
      )
      .parse(record.current_reports);
    return readDiagnosticFindings(reports[0].report.diagnostics.report, record);
  };
  checks.lineChecks = (): Record<string, boolean> => {
    const record = records.get('v1');
    const value = checks.model('v1');
    if (!record || !value?.ok) throw new Error('Line fixture missing');
    const first = value.report.findings[0];
    const content =
      '# 검토 합성 원문\r\n센서는 조건 A에서 경고를 보낸다.\r\n조건 B의 동작은 정해지지 않았다.\r\n추가 범위는 별도 확인한다.\r\n';
    const changed = {
      ...record,
      basis: {
        ...record.basis,
        documents: [
          {
            document: 'diagnostic.md',
            source: { revision: '6'.repeat(64), content },
          },
        ],
      },
    };
    const quote =
      '센서는 조건 A에서 경고를 보낸다.\r\n조건 B의 동작은 정해지지 않았다.';
    const report = {
      ...value.report,
      findings: [{ ...first, source: { start_line: 2, end_line: 3, quote } }],
    };
    const exact = readDiagnosticFindings(report, changed);
    const normalized = readDiagnosticFindings(
      {
        ...report,
        findings: [
          {
            ...first,
            source: {
              start_line: 2,
              end_line: 3,
              quote: quote.replace('\r\n', '\n'),
            },
          },
        ],
      },
      changed,
    );
    const overclaimed = readDiagnosticFindings(
      {
        ...report,
        findings: [
          {
            ...first,
            source: {
              start_line: 2,
              end_line: 3,
              quote: '센서는 조건 A에서 경고를 보낸다.',
            },
          },
        ],
      },
      changed,
    );
    const beyond = readDiagnosticFindings(
      { ...report, reviewed_ranges: [{ start_line: 1, end_line: 5 }] },
      changed,
    );
    return {
      exactCRLF: exact.ok && exact.findings[0].sourceText === quote + '\r\n',
      normalizedQuoteRejected: !normalized.ok,
      inflatedRangeRejected: !overclaimed.ok,
      unavailableReviewedRangeRejected: !beyond.ok,
    };
  };
  const baseline = records.get('v2');
  if (
    !baseline ||
    (await verifiedProposalReports(baseline)).reports.length !== 1
  )
    throw new Error('Valid fixture failed exact report checks');
  const root = document.getElementById('root');
  if (!root) throw new Error('Root missing');
  createRoot(root).render(
    <StrictMode>
      <Fixture records={records} />
    </StrictMode>,
  );
  checks.ready = true;
}
void start();
