import { StrictMode, useState, useEffect } from 'react';
import type { JSX } from 'react';
import { WorkspaceActivity } from '@renderer/shared/lib/workspaceActivity';
import { ReadQueriesProvider } from '@renderer/shared/lib/readQueries';
import { createRoot } from 'react-dom/client';
import { HashRouter, Route, Routes } from 'react-router';
import type { Location } from 'react-router';
import type { TemplateSaveRequest } from '@contracts/templates.contract';
import type { ResultDraftRequest } from '@contracts/resultDrafts.contract';
import { RetainedWorkspace } from '@renderer/app/RetainedWorkspace';
import { TemplatesPage } from '@renderer/pages/templates/TemplatesPage';
import { ArtifactPreviewPage } from '@renderer/pages/artifact/ArtifactPreviewPage';
import {
  workspaceRequestSchema,
  type WorkspaceRequest,
} from '@contracts/workspace.contract';
import type {
  QuestionDetail,
  QuestionCommentary,
  QuestionLocal,
  QuestionCreateRequest,
  QuestionStartRequest,
  QuestionClarificationOptionDetail,
} from '@contracts/questionRuns.contract';
import type {
  RecoveryRequest,
  RecoveryEntry,
} from '@contracts/recovery.contract';
import { KnowledgeChatPage } from '@renderer/pages/chat/KnowledgeChatPage';
import { emptyChat } from '@renderer/features/chat-with-knowledge/model/chatState';
import type {
  ChatEnvelope,
  ChatTurn,
} from '@renderer/features/chat-with-knowledge/model/chatState';
import '@renderer/shared/theme/tokens.css';
import '@renderer/shared/theme/ui.css';
import '@renderer/shared/theme/controls.scss';
import { AppShell } from '@renderer/app/AppShell';
import { TooltipProvider } from '@renderer/shared/ui/kit';
import { visualActivity } from '../ai-sessions/visualFixtures';
const visual = new URLSearchParams(location.search).has('visual');
const followUp = new URLSearchParams(location.search).get('follow-up');
const templateEdit = new URLSearchParams(location.search).get('template-edit');
const preview = new URLSearchParams(location.search).has('preview');
const clarificationMode = new URLSearchParams(location.search).has(
  'clarification',
);
const optionDetailsMode = new URLSearchParams(location.search).get(
  'option-details',
);
const optionDetails: QuestionClarificationOptionDetail[] | undefined =
  optionDetailsMode
    ? [
        {
          option: '상한 초과',
          description: '상한값보다 높을 때 발생하는 경고와 예외를 정리합니다.',
          recommended: false,
        },
        {
          option: '하한 미달',
          description: '하한값보다 낮을 때 발생하는 경고와 예외를 정리합니다.',
          recommended: optionDetailsMode === 'recommended',
        },
      ]
    : undefined;

const a = 'a'.repeat(32);
const b = 'b'.repeat(32);
const t1 = '1'.repeat(32);
const t2 = '2'.repeat(32);
const answer = '3'.repeat(32);
const rev = 'f'.repeat(64);
const scope = {
  userId: 'test-user',
  tenant: 'test',
  profileId: 'default',
  policyRevision: rev,
};
const calls: WorkspaceRequest[] = [];
let entry: RecoveryEntry = {
  kind: 'question-runs',
  key: 'renewal-chat',
  revision: rev,
  savedAt: '2026-10-29T00:00:00.000Z',
  payload: JSON.stringify({
    activeId: t1,
    pending: null,
    threads: [
      {
        ...emptyChat(),
        id: t1,
        conversationId: a,
        title: visual ? '센서 경고 조건 정리' : '대화 A',
        draft: visual || clarificationMode ? '' : 'A의 초안',
        runId: visual || followUp === 'citation' ? null : '7'.repeat(32),
        ...(followUp === 'receipt'
          ? {
              template: 'tpl-' + b,
              attachments: [
                {
                  id: t2,
                  kind: 'text',
                  name: '자료',
                  text: '점검 항목',
                  truncated: false,
                },
              ],
            }
          : {}),
        questionTurnId: followUp ? '4'.repeat(32) : null,
        ...(followUp === 'scope'
          ? {
              retrievalScope: 'selected',
              documents: Array.from(
                { length: 8 },
                (_: unknown, i: number): string => `doc${i}.md`,
              ),
              searchNotice: '검색 범위 일부만 확인했습니다.',
            }
          : {}),
      },
      {
        ...emptyChat(),
        id: t2,
        conversationId: b,
        title: visual ? '운전 모드 검토' : '대화 B',
        draft: visual ? '' : 'B의 초안',
      },
    ],
  }),
};
// 이전 버전에서 빈 대화로 가득 찬 복구함에도 초안과 질문 설정은 남아 있어야 합니다.
if (new URLSearchParams(location.search).has('full-recovery'))
  entry.payload = JSON.stringify({
    activeId: t1,
    pending: null,
    threads: [
      { ...emptyChat(), id: t1 },
      { ...emptyChat(), draft: '보존할 질문' },
      { ...emptyChat(), documents: ['자료.md'] },
      { ...emptyChat(), template: 'tpl-' + b },
      { ...emptyChat(), webEnabled: true },
      { ...emptyChat(), material: '보존할 첨부' },
      { ...emptyChat(), conversationId: b },
      ...Array.from({ length: 93 }, emptyChat),
    ],
  });
const connection = {
  ok: true,
  data: {
    status: 'connected',
    connectionId: 'fixture',
    userId: scope.userId,
    policyRevision: rev,
    selection: { tenant: 'test', profile: 'default' },
    serverUrl: 'http://fixture.invalid',
    displayName: '디자인 검증',
    checkedAt: '2026-10-31T02:00:00Z',
    workspaces: [
      {
        id: 'test',
        displayName: '제품 연구',
        permissions: [
          'read',
          'conversation_write',
          'result_write',
          ...(templateEdit ? ['source_write'] : []),
          ...(followUp === 'terms' ? ['write'] : []),
        ],
        profiles: [{ id: 'default' }],
      },
    ],
  },
};
// 내 폴더 결과물 저장소 모의: 요청 ID별 기록이며 failSave가 켜지면 새 저장만 실패합니다.
const savedResults = new Map<string, Record<string, unknown>>();
// 같은 실행의 중간 단계와 확정 답변을 별도로 바꿔 폴링·종료 화면을 검증합니다.
const run: {
  phase: string;
  preview: string;
  commentaries: QuestionCommentary[];
  status: QuestionDetail['status'];
  localStatus: QuestionLocal['status'];
  requestId: QuestionLocal['requestId'];
  savedAnswer: boolean;
  errorCode: string | null;
  startedAt?: string;
} = {
  phase: 'starting',
  preview: '',
  commentaries: [],
  status: 'running',
  localStatus: 'running',
  requestId: null,
  savedAnswer: false,
  errorCode: null,
};
const checks = {
  templateSaves: [] as TemplateSaveRequest[],
  releaseSave: null as (() => void) | null,
  externalQuestion: false,
  recovery: (): string => entry.payload,
  failSave: false,
  /** 서버보다 먼저 로컬 조회가 알리는 실패입니다. */
  localFailure: null as string | null,
  failDraftRead: true,
  draftRequests: [] as ResultDraftRequest[],
  exportResult: { started: true },
  answerMode: 'ordinary' as 'ordinary' | 'file' | 'empty' | 'failed',
  forgetSaved: (): void => savedResults.clear(),
  calls,
  activeRun: !visual,
  backgroundAnswered: false,
  run,
  cancels: 0,
  cancelEnabled: false,
  localReads: 0,
  runReads: 0,
  fastEnd: false,
  delayLocal: false,
  localDelayed: false,
  releaseLocal: (): void => {},
  delayConversation: false,
  conversationDelayed: false,
  releaseConversation: (): void => {},
  delayExport: false,
  releaseExport: (): void => {},
  delayContext: false,
  releaseContext: (): void => {},
  appendError: '',
  creationError: '',
  clarificationOptions: ['상한 초과', '하한 미달'],
  clarificationOptionDetails: optionDetails,
  clarificationRevision: rev,
  replyId: '',
  replyContent: '',
  replyStarted: false,
  holdRetry: followUp === 'retry',
  replyFinal: false,
  loseReplyResponse: false,
  delayReply: false,
  replyDelayed: false,
  releaseReply: (): void => {},
  creates: [] as QuestionCreateRequest[],
  starts: [] as string[],
  exports: [] as { title: string; content: string }[],
  termAnswer: null as string | null,
  termError: false,
  setReadOnly: (): void => {
    connection.data.workspaces[0].permissions = ['read'];
  },
};
/** 추가 질문과 재시도의 질문·답변을 서버 저장 기록으로 모의합니다. */
function clarificationRecord(): ChatEnvelope {
  const events: ChatTurn[] = [
    {
      id: '4'.repeat(32),
      role: 'user',
      content: '센서 경고 조건을 정리해 주세요.',
    },
    {
      id: 'e'.repeat(32),
      role: 'assistant',
      content: '상한 초과와 하한 미달 중 어떤 조건을 정리할까요?',
      reply_to: '4'.repeat(32),
      status: 'complete',
      clarification: {
        options: checks.clarificationOptions,
        ...(checks.clarificationOptionDetails === undefined
          ? {}
          : { option_details: checks.clarificationOptionDetails }),
      },
    },
  ];
  if (followUp === 'retry') events.pop();
  else if (followUp === 'citation')
    events[1] = {
      id: 'e'.repeat(32),
      role: 'assistant',
      reply_to: '4'.repeat(32),
      content: '가 [1] 😀 [1]',
      citations: [
        {
          kind: 'document',
          quote: '😀 센서경고발생 Straße 끝'.normalize('NFD'),
        },
      ],
      citation_uses: [
        {
          at: 2,
          citation: 1,
          match: 'verified',
          excerpt: '센서경고발생 STRASSE',
        },
        {
          at: 8,
          citation: 1,
          match: 'verified',
          excerpt: '대조할 수 없는 구절',
        },
      ],
    };
  else if (followUp === 'terms')
    events[1] = {
      id: 'e'.repeat(32),
      role: 'assistant',
      reply_to: '4'.repeat(32),
      recorded_at: '2026-12-27T00:00:00.000Z',
      content:
        '**배포라면 그렇습니다.** 배포 생성 화면에서 이름과 대상 선박을 넣고 저장하면, 목록에 새 배포가 ‘진행 중’으로 표시됩니다. [1]\n\n다만 문서에는 ‘캠페인 생성’과 ‘배포 생성’이 같은 것이라고 적힌 곳이 없습니다.',
      citations: [{ kind: 'document', document: 'doc0.md', quote: '값' }],
    };
  else if (followUp === 'scope') {
    events[1] = {
      id: 'e'.repeat(32),
      role: 'assistant',
      reply_to: '4'.repeat(32),
      content:
        '확인한 값은 `items[1]`입니다. [1]\n\n```js\nitems[1]\n```\n\n[목록[1]](#list)',
      citations: [{ kind: 'document', document: 'doc0.md', quote: '값' }],
      basis: { retrieval: { complete: true, left_out: ['size_budget'] } },
    };
    events.unshift(
      { id: '5'.repeat(32), role: 'user', content: '이전 서버의 검색' },
      {
        id: '6'.repeat(32),
        role: 'assistant',
        content: '일부 자료를 검색했습니다.',
        basis: { retrieval: { complete: false } },
      },
      { id: '7'.repeat(32), role: 'user', content: '순위로 고른 자료' },
      {
        id: '8'.repeat(32),
        role: 'assistant',
        content: '순위로 고른 자료입니다.',
        basis: { retrieval: { complete: false, left_out: [] } },
      },
    );
  } else if (followUp)
    events[1] = {
      id: 'e'.repeat(32),
      role: 'assistant',
      reply_to: '4'.repeat(32),
      content: '자료에서 확인되지 않음',
      support: { level: 'none', gaps: [] },
    };
  if (checks.replyId)
    events.push({
      id: checks.replyId,
      role: 'user',
      content: checks.replyContent,
      ...(!followUp ? { clarification_turn_id: 'e'.repeat(32) } : {}),
      status: 'complete',
    });
  if (checks.replyFinal)
    events.push({
      id: 'd'.repeat(32),
      role: 'assistant',
      content: '하한 미달 조건을 원래 자료에서 확인했습니다.',
      reply_to: checks.replyId || '4'.repeat(32),
      status: 'complete',
      citations: [],
    });
  if (checks.externalQuestion)
    events.push({ id: b, role: 'user', content: '다른 기기에서 보낸 질문' });
  return {
    revision: checks.externalQuestion
      ? '5'.repeat(64)
      : followUp && checks.replyFinal
        ? '3'.repeat(64)
        : checks.clarificationRevision,
    record: {
      id: a,
      kind: 'conversations',
      tenant: 'test',
      user_id: scope.userId,
      data: { title: '추가 질문 대화' },
      events,
      requests: checks.replyId
        ? { [checks.replyId]: checks.clarificationRevision }
        : {},
    },
  };
}
/** 실행 접수는 사용자 전송 뒤에만 기록하며 다음 조회에서 최종 답변을 돌려줍니다. */
function clarificationDetail(runId: string): QuestionDetail {
  const continued = runId === '8'.repeat(32);
  const complete = !continued || checks.replyFinal;
  const failed = !continued && followUp === 'retry';
  const hasAnswer = complete && (continued || !followUp);
  return {
    id: runId,
    conversationId: a,
    questionTurnId:
      continued && checks.replyId ? checks.replyId : '4'.repeat(32),
    question: '센서 경고',
    profileId: 'default',
    basisRevision: rev,
    evidence: [],
    stateRevision: rev,
    status: failed
      ? 'failed'
      : complete
        ? 'complete'
        : checks.replyStarted
          ? 'running'
          : 'queued',
    progress: '',
    leaseStatus:
      !complete && checks.replyStarted && !checks.localFailure
        ? 'active'
        : 'none',
    receipts:
      followUp && continued && complete
        ? [
            {
              record_id: runId,
              request_id: answer,
              state: 'complete',
              saved: true,
              cleanup_failures: [],
              receipt: {
                conversation_id: a,
                conversation_revision: '3'.repeat(64),
                question_run_id: runId,
                answer_turn_id: 'd'.repeat(32),
                basis_snapshot_revision: rev,
                human_approval: false,
                semantic_validation: 'not_run',
                citation_validation: 'checked',
                execution: {},
              },
            },
          ]
        : [],
    answers: hasAnswer
      ? [
          {
            turnId: continued ? 'd'.repeat(32) : 'e'.repeat(32),
            content: continued
              ? '하한 미달 조건을 원래 자료에서 확인했습니다.'
              : '상한 초과와 하한 미달 중 어떤 조건을 정리할까요?',
            citations: [],
            ...(!continued
              ? {
                  clarification: {
                    options: checks.clarificationOptions,
                    ...(checks.clarificationOptionDetails === undefined
                      ? {}
                      : { option_details: checks.clarificationOptionDetails }),
                  },
                }
              : {}),
          },
        ]
      : [],
    answerReadError: null,
    local: {
      status: !complete && checks.replyStarted ? 'running' : 'exited',
      phase: '',
      preview: failed ? '이전 질문의 미완성 답변' : '',
      requestId: null,
      errorCode: failed ? 'ai_timeout' : null,
      cleanupWarning: false,
    },
  };
}
let localSequence = 0;
const localSnapshots = new Map<
  string,
  { serialized: string; local: QuestionLocal }
>();
/** 로컬 상태와 서버 조회가 다른 시점에 도착하는 상황을 같은 순서 번호로 모의합니다. */
function localFor(runId: string): QuestionLocal {
  const value: QuestionLocal = {
    status:
      checks.activeRun && runId === '7'.repeat(32)
        ? checks.run.localStatus
        : 'idle',
    ...(runId === '7'.repeat(32) && checks.run.startedAt
      ? { startedAt: checks.run.startedAt }
      : {}),
    phase: runId === '7'.repeat(32) ? checks.run.phase : '',
    preview: runId === '7'.repeat(32) ? checks.run.preview : '',
    commentaries: runId === '7'.repeat(32) ? checks.run.commentaries : [],
    requestId: runId === '7'.repeat(32) ? checks.run.requestId : null,
    errorCode: runId === '7'.repeat(32) ? checks.run.errorCode : null,
    cleanupWarning: false,
  };
  const serialized = JSON.stringify(value);
  const previous = localSnapshots.get(runId);
  if (previous?.serialized === serialized) return previous.local;
  const local = { ...structuredClone(value), sequence: ++localSequence };
  localSnapshots.set(runId, { serialized, local });
  return local;
}
Object.defineProperty(window, '__chatChecks', { value: checks });
Object.defineProperty(window, 'wiki', {
  value: {
    ...(visual
      ? {
          aiSessions: {
            read: async (): Promise<unknown> =>
              visualActivity.ok
                ? {
                    ...visualActivity,
                    data: { ...visualActivity.data, activities: [] },
                  }
                : visualActivity,
          },
        }
      : {}),
    connection: { getState: async (): Promise<unknown> => connection },
    ...(followUp === 'receipt' || templateEdit
      ? {
          templates: {
            list: async (): Promise<unknown> => ({
              ok: true,
              data: { items: [], complete: true, truncated: false },
            }),
            async save(request: TemplateSaveRequest): Promise<unknown> {
              checks.templateSaves.push(request);
              if (templateEdit === 'background')
                await new Promise<void>((done: () => void): void => {
                  checks.releaseSave = done;
                });
              else if (checks.templateSaves.length === 1)
                return {
                  ok: false,
                  error: {
                    code: 'conflict',
                    status: 409,
                    message: '저장 충돌',
                  },
                };
              return this.read();
            },
            read: async (): Promise<unknown> => ({
              ok: true,
              data: {
                template: {
                  id: b,
                  revision: checks.templateSaves.length ? '2'.repeat(64) : rev,
                  name: '점검표',
                  instructions: checks.templateSaves.length
                    ? '최신 지침'
                    : '항목 작성',
                  exampleQuestions:
                    checks.templateSaves.length && templateEdit !== 'local'
                      ? ['최신 질문']
                      : ['기존 질문'],
                  filename: '점검표.docx',
                  sizeBytes: 100,
                  sha256: rev,
                  createdAt: '',
                  updatedAt: '',
                  archived: false,
                },
                generation: {
                  supported: true,
                  format: 'docx',
                  reason: null,
                  fields: [],
                },
              },
            }),
          },
        }
      : {}),
    // 내려받기는 파일 저장 창을 여는 호스트 기능이므로 요청만 기록합니다.
    fileExports: {
      exportMarkdown: async (request: {
        title: string;
        content: string;
      }): Promise<unknown> => {
        if (checks.delayExport)
          await new Promise<void>((done: () => void): void => {
            checks.releaseExport = done;
          });
        checks.exports.push({ title: request.title, content: request.content });
        return { ok: true, data: checks.exportResult };
      },
    },
    resultDrafts: {
      execute: async (request: ResultDraftRequest): Promise<unknown> => {
        checks.draftRequests.push(request);
        if (
          request.operation !== 'read' ||
          (request.input.draft_id === t2 && checks.failDraftRead)
        )
          return {
            ok: false,
            error: { code: 'unavailable', message: '초안 조회 실패' },
          };
        const id = request.input.draft_id;
        return {
          ok: true,
          data: {
            connectionId: 'fixture',
            access: scope,
            operation: request.operation,
            traceId: a,
            data: {
              revision: rev,
              record: {
                id,
                kind: 'result-drafts',
                tenant: scope.tenant,
                user_id: scope.userId,
                created_at: '',
                requests: {},
                data: { source_result_id: a, source_result_revision: rev },
              },
              draft: {
                title: '온도 기준',
                content: id === t1 ? '초안 A' : '초안 B',
              },
            },
          },
        };
      },
    },
    recovery: {
      execute: async (request: RecoveryRequest): Promise<unknown> => {
        if (request.operation === 'put')
          entry = { ...entry, payload: request.payload };
        return { ok: true, data: { entries: [entry], cleanupWarningCount: 0 } };
      },
    },
    runtime: {
      execute: async (): Promise<unknown> => ({
        ok: true,
        data: {
          activeProvider: 'codex',
          checks: [],
          settings: { provider: 'codex' },
          cliConnection: {
            provider: 'codex',
            status: 'connected',
            verifiedAt: new URLSearchParams(location.search).has('verified')
              ? '2026-11-01T00:00:00Z'
              : null,
          },
        },
      }),
    },
    questionRuns: {
      webSearch: async (): Promise<unknown> => ({ web: null }),
      searchTerms: async (): Promise<unknown> => ({ terms: [] }),
      create: async (request: QuestionCreateRequest): Promise<unknown> => {
        checks.creates.push(request);
        if (checks.creationError)
          return {
            ok: false,
            error: {
              code: checks.creationError,
              message: '질문 접수 기록 저장 실패',
            },
          };
        return { ok: true, data: clarificationDetail('8'.repeat(32)) };
      },
      start: async (request: QuestionStartRequest): Promise<unknown> => {
        checks.starts.push(request.questionRunId);
        checks.replyStarted = true;
        return { ok: true, data: clarificationDetail(request.questionRunId) };
      },
      readLocal: async (request: {
        questionRunId: string;
      }): Promise<unknown> => {
        checks.localReads += 1;
        if (checks.localFailure)
          return {
            ok: true,
            data: {
              runId: request.questionRunId,
              local: {
                status: 'failed',
                phase: '',
                preview: '',
                requestId: null,
                errorCode: checks.localFailure,
                cleanupWarning: false,
                sequence: 1,
              },
            },
          };
        if (clarificationMode || followUp) return { ok: true, data: null };
        const result = {
          ok: true,
          data: {
            runId: request.questionRunId,
            local: localFor(request.questionRunId),
          },
        };
        if (checks.fastEnd && request.questionRunId === '7'.repeat(32)) {
          // 로컬 종료가 첫 서버 폴링보다 앞서 도착해도 대화에는 이미 확정 답변이 있습니다.
          checks.fastEnd = false;
          checks.run.localStatus = 'exited';
          checks.run.status = 'complete';
          checks.run.savedAnswer = true;
          result.data.local = {
            ...localFor(request.questionRunId),
            requestId: '8'.repeat(32),
          };
        }
        if (checks.delayLocal) {
          checks.localDelayed = true;
          await new Promise<void>((resolve: () => void): void => {
            checks.releaseLocal = resolve;
          });
        }
        return result;
      },
      async cancel(request: { questionRunId: string }): Promise<unknown> {
        checks.cancels += 1;
        if (checks.cancelEnabled) {
          checks.run.status = 'cancelled';
          checks.run.localStatus = 'exited';
          return this.read(request);
        }
        return {
          ok: false,
          error: { code: 'unexpected', message: '이동 중 중단됨' },
        };
      },
      read: async (request: { questionRunId: string }): Promise<unknown> => (
        (checks.runReads += 1),
        clarificationMode || followUp
          ? ((checks.replyFinal = checks.replyStarted && !checks.holdRetry),
            { ok: true, data: clarificationDetail(request.questionRunId) })
          : {
              ok: true,
              data: {
                id: request.questionRunId,
                conversationId:
                  request.questionRunId === '7'.repeat(32) ? a : b,
                questionTurnId: '4'.repeat(32),
                question: '저장 질문',
                profileId: 'default',
                basisRevision: rev,
                evidence: [],
                stateRevision: rev,
                status:
                  checks.activeRun && request.questionRunId === '7'.repeat(32)
                    ? checks.run.status
                    : 'complete',
                progress: '',
                leaseStatus:
                  checks.activeRun &&
                  checks.run.status === 'running' &&
                  request.questionRunId === '7'.repeat(32)
                    ? 'active'
                    : 'none',
                receipts: [],
                answers:
                  request.questionRunId === '6'.repeat(32)
                    ? [
                        {
                          turnId: answer,
                          content: '답변',
                          citations: [
                            {
                              kind: 'document',
                              document: 'example.md',
                              quote: '원문 인용',
                              start_line: 1,
                              end_line: 1,
                            },
                            {
                              kind: 'document',
                              document: 'second.md',
                              quote: '두 번째 원문의 인용',
                              start_line: 2,
                              end_line: 3,
                            },
                          ],
                        },
                      ]
                    : request.questionRunId === '7'.repeat(32) &&
                        checks.run.savedAnswer
                      ? [
                          {
                            turnId: 'e'.repeat(32),
                            content: '완성된 최종 답변입니다.',
                            citations: [],
                          },
                        ]
                      : [],
                answerReadError: null,
                local: localFor(request.questionRunId),
              },
            }
      ),
    },
    documents: {
      content: async (): Promise<unknown> => ({
        ok: true,
        data: {
          connectionId: 'fixture',
          access: scope,
          document: '기준.md',
          revision: '2'.repeat(64),
          content: '냉각수 105℃',
        },
      }),
    },
    workspace: {
      execute: async (request: WorkspaceRequest): Promise<unknown> => {
        workspaceRequestSchema.parse(request);
        calls.push(request);
        if (preview) {
          const document = '기준.md';
          const version = {
            history_id: 'old.md',
            revision: rev,
            size_bytes: 16,
            archived_at: null,
            author: null,
            reason: null,
          };
          const result = (data: unknown): unknown => ({
            ok: true,
            data: {
              connectionId: 'fixture',
              access: scope,
              operation: request.operation,
              data,
            },
          });
          if (request.operation === 'savedResult')
            return result({
              revision: rev,
              record: {
                id: a,
                kind: 'saved-results',
                user_id: scope.userId,
                tenant: scope.tenant,
                created_at: '',
                requests: {},
                data: {
                  title: '온도 기준',
                  content: '냉각수 **110℃**',
                  basis: { documents: [{ document, source_revision: rev }] },
                  answer_provenance: null,
                },
              },
            });
          if (request.operation === 'documentVersions')
            return result({
              document,
              current: { revision: '2'.repeat(64) },
              items: [version],
              catalog_revision: rev,
              next_cursor: null,
              complete: true,
              truncated: false,
              skipped: [],
              requires_refresh: false,
            });
          if (request.operation === 'documentVersion')
            return result({ ...version, document, content: '냉각수 110℃' });
        }
        if (
          request.operation === 'conversations' &&
          (followUp === 'retry' || followUp === 'history')
        ) {
          const answered = checks.backgroundAnswered || checks.replyFinal;
          return {
            ok: true,
            data: {
              connectionId: 'fixture',
              access: scope,
              operation: request.operation,
              data: {
                items: [
                  {
                    id: a,
                    status: answered ? 'answered' : 'waiting',
                    updated_at: '2026-10-29T00:00:00.000Z',
                    last_answer_id: checks.replyFinal
                      ? 'd'.repeat(32)
                      : answered
                        ? answer
                        : null,
                    unread: answered,
                  },
                ],
                next_cursor: null,
              },
            },
          };
        }
        if (
          followUp &&
          !checks.delayContext &&
          request.operation === 'questionContext'
        )
          return {
            ok: true,
            data: {
              connectionId: 'fixture',
              access: scope,
              operation: request.operation,
              data: {
                can_prepare: true,
                complete: true,
                truncated: false,
                skipped: [],
              },
            },
          };
        if (
          (clarificationMode || followUp) &&
          request.operation === 'appendTurn'
        ) {
          if (checks.appendError) {
            const conflict = checks.appendError === 'conflict';
            checks.externalQuestion = conflict;
            return {
              ok: false,
              error: {
                code: checks.appendError,
                status: conflict ? 409 : 503,
                retry: conflict ? 'reconcile' : 'same_basis',
                message: '질문 저장 거절',
              },
            };
          }
          if (checks.delayReply) {
            checks.replyDelayed = true;
            await new Promise<void>((done: () => void): void => {
              checks.releaseReply = done;
            });
          }
          checks.replyId = request.input.request_id;
          checks.replyContent = request.input.content;
          checks.clarificationRevision = '2'.repeat(64);
          if (checks.loseReplyResponse)
            return {
              ok: false,
              error: {
                code: 'outcome_unknown',
                message: '응답 저장 결과 미확인',
                outcomeUnknown: true,
              },
            };
          return {
            ok: true,
            data: {
              connectionId: 'fixture',
              access: scope,
              operation: request.operation,
              data: clarificationRecord(),
            },
          };
        }
        if (
          (clarificationMode || followUp === 'receipt') &&
          request.operation === 'personalReceipt' &&
          request.input.request_id === checks.replyId
        )
          return {
            ok: true,
            data: {
              connectionId: 'fixture',
              access: scope,
              operation: request.operation,
              data: {
                ...clarificationRecord(),
                request_id: checks.replyId,
                request_confirmed: true,
              },
            },
          };
        if (
          request.operation === 'topicNames' ||
          request.operation === 'answerTopicNames'
        ) {
          if (request.operation === 'answerTopicNames') {
            if (checks.termError)
              return {
                ok: false,
                error: { code: 'storage_busy', status: 503, message: '바쁨' },
              };
            checks.termAnswer = request.input.answer;
          }
          return {
            ok: true,
            data: {
              connectionId: 'fixture',
              access: scope,
              operation: request.operation,
              data: {
                items:
                  followUp === 'terms'
                    ? [
                        {
                          names: ['배포 생성', '캠페인 생성'],
                          answer: checks.termAnswer,
                          answered_at: checks.termAnswer
                            ? '2026-12-27T00:01:00.000Z'
                            : null,
                          mine: checks.termAnswer !== null,
                        },
                      ]
                    : [],
              },
            },
          };
        }
        if (request.operation === 'search')
          return {
            ok: true,
            data: {
              connectionId: 'fixture',
              access: scope,
              operation: request.operation,
              data: {
                matches: ['notes/본문만 맞음.md', 'mention-target.md'].map(
                  (document: string) => ({
                    document,
                    revision: 'a'.repeat(64),
                    snippet: '',
                  }),
                ),
                truncated: false,
                skipped: [],
                scanned: 2,
              },
            },
          };
        if (request.operation === 'questionContext') {
          if (checks.delayContext)
            await new Promise<void>((done: () => void): void => {
              checks.releaseContext = done;
            });
          return {
            ok: false,
            error: {
              code: 'fixture_stop',
              status: 422,
              message: '범위 확인 후 AI 실행 전 중단',
            },
          };
        }
        if (request.operation === 'personalReceipt') {
          const found = savedResults.get(request.input.request_id);
          if (!found)
            return {
              ok: false,
              error: { code: 'not_found', status: 404, message: '없는 요청' },
            };
          return {
            ok: true,
            data: {
              connectionId: 'fixture',
              access: scope,
              operation: request.operation,
              data: { revision: rev, record: found },
            },
          };
        }
        if (request.operation === 'createSavedResult') {
          if (checks.failSave)
            return {
              ok: false,
              error: { code: 'unavailable', status: 503, message: '저장 실패' },
            };
          const record = {
            id: 'c'.repeat(32),
            kind: 'saved-results',
            tenant: 'test',
            user_id: scope.userId,
            data: {
              title: request.input.title,
              content: '저장 당시 답변 본문',
            },
            requests: { [request.input.request_id]: rev },
          };
          savedResults.set(request.input.request_id, record);
          return {
            ok: true,
            data: {
              connectionId: 'fixture',
              access: scope,
              operation: request.operation,
              data: { revision: rev, record },
            },
          };
        }
        if (request.operation === 'conversation') {
          const id = request.input.record_id;
          if ((clarificationMode || followUp) && id === a)
            return {
              ok: true,
              data: {
                connectionId: 'fixture',
                access: scope,
                operation: request.operation,
                data: clarificationRecord(),
              },
            };
          if (![a, b].includes(id))
            return {
              ok: false,
              error: { code: 'not_found', status: 404, message: '없는 대화' },
            };
          // refresh가 실행 상세를 이미 받은 뒤 대화 본문만 늦게 도착하는 경합입니다.
          if (id === a && checks.delayConversation) {
            checks.conversationDelayed = true;
            await new Promise<void>((done: () => void): void => {
              checks.releaseConversation = (): void => {
                checks.delayConversation = false;
                done();
              };
            });
          }
          return {
            ok: true,
            data: {
              connectionId: 'fixture',
              access: scope,
              operation: request.operation,
              data: {
                revision: rev,
                record: {
                  id,
                  kind: 'conversations',
                  tenant: 'test',
                  user_id: scope.userId,
                  data: {
                    title: visual
                      ? '센서 경고 조건 정리'
                      : id === a
                        ? '대화 A'
                        : '대화 B',
                  },
                  requests: {},
                  events: [
                    {
                      id: '4'.repeat(32),
                      role: 'user',
                      content: visual
                        ? '센서가 경고를 보내는 조건을 정리하고, 운전 모드가 바뀔 때 확인할 점을 알려줘.'
                        : '저장된 질문',
                    },
                    {
                      id: id === a ? 'e'.repeat(32) : answer,
                      role: 'assistant',
                      content: visual
                        ? '## 경고가 발생하는 조건\n\n센서는 온도가 설정 범위를 벗어나면 경고 신호를 보냅니다. 문서에 명시된 조건과 운전 모드 전환 시의 처리를 나누어 확인했습니다.\n\n- **온도 범위 이탈:** 설정된 상한 또는 하한을 벗어났는지 확인합니다.\n- **운전 모드 전환:** 전환 중에는 기존 경고 상태를 유지합니다.\n\n## 추가로 확인할 점\n\n경고를 해제하는 임계값과 복귀 지연 시간은 이 두 문서에서 확인되지 않았습니다. 적용 전에 해당 조건의 근거를 추가로 확인해야 합니다.'
                        : id === a && checks.run.savedAnswer
                          ? '완성된 최종 답변입니다.'
                          : checks.answerMode === 'empty'
                            ? '[[파일: md]]\n   '
                            : (checks.answerMode === 'ordinary'
                                ? ''
                                : '[[파일: md]]\n') +
                              Array.from(
                                { length: 40 },
                                (_: unknown, i: number): string =>
                                  `문단 ${i + 1}. 보존된 답변의 본문입니다.`,
                              ).join('\n\n'),
                      status:
                        !visual && checks.answerMode === 'failed'
                          ? 'failed'
                          : 'complete',
                      citations: [
                        {
                          kind: 'document',
                          document: visual
                            ? '설계/온도-센서-인터페이스.md'
                            : 'example.md',
                          quote: visual
                            ? '온도가 설정 범위를 벗어나면 경고 신호를 보낸다.'
                            : '원문 인용',
                          start_line: 1,
                          end_line: 1,
                        },
                        ...(visual || id === b
                          ? [
                              {
                                kind: 'document',
                                document: visual
                                  ? '설계/운전-모드-전환.md'
                                  : 'second.md',
                                quote: visual
                                  ? '운전 모드가 전환되는 동안 기존 경고 상태를 유지한다.'
                                  : '두 번째 원문의 인용',
                                start_line: 2,
                                end_line: 3,
                              },
                            ]
                          : []),
                      ],
                    },
                  ],
                },
              },
            },
          };
        }
        return {
          ok: false,
          error: {
            code: 'unexpected',
            status: 400,
            message: '이 테스트에서 허용하지 않은 작업',
          },
        };
      },
    },
  },
});
const root = document.getElementById('root');
if (!root) throw new Error('Missing root');
/** 보관된 비활성 화면에서 완료 응답이 주소를 바꾸는지 검증합니다. */
function TestActivity(): JSX.Element {
  const [active, setActive] = useState(true);
  useEffect((): (() => void) => {
    const change = (): void =>
      setActive(document.documentElement.dataset.active !== 'false');
    window.addEventListener('fixture-activity', change);
    return (): void => window.removeEventListener('fixture-activity', change);
  }, []);
  return (
    <WorkspaceActivity active={active}>
      <KnowledgeChatPage />
    </WorkspaceActivity>
  );
}
createRoot(root).render(
  <StrictMode>
    <ReadQueriesProvider identity="chat-navigation-fixture">
      <HashRouter>
        {visual ? (
          <AppShell>
            <TestActivity />
          </AppShell>
        ) : (
          // 앱 틀 없이 띄울 때도 말풍선 도움말(Tooltip)이 쓰는 제공자를 둡니다.
          <TooltipProvider>
            {templateEdit || preview ? (
              <RetainedWorkspace
                render={(route: Location): JSX.Element => (
                  <Routes location={route}>
                    <Route path="/artifact" element={<ArtifactPreviewPage />} />
                    <Route path="/templates" element={<TemplatesPage />} />
                    <Route path="/documents" element={<p>문서 목록</p>} />
                  </Routes>
                )}
              />
            ) : (
              <TestActivity />
            )}
          </TooltipProvider>
        )}
      </HashRouter>
    </ReadQueriesProvider>
  </StrictMode>,
);
