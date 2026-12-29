import { z } from 'zod';
import { knowledgeValueSchema } from '@contracts/knowledge.contract';
import {
  questionClarificationSchema,
  questionReceiptSchema,
} from '@contracts/questionRuns.contract';
import type {
  QuestionDetail,
  QuestionLocal,
  QuestionSession,
  QuestionAnswer,
  QuestionEvidence,
  QuestionCommentary,
} from '@contracts/questionRuns.contract';

const id = z.string().regex(/^[a-f0-9]{32}$/);
const revision = z.string().regex(/^[a-f0-9]{64}$/);
const documentSchema = z.object({
  document: z.string(),
  source_revision: revision,
  knowledge: z.object({
    graph_revision: revision.nullable(),
    state_revision: revision,
  }),
});
const originalSchema = z.object({
  source_ref: z.object({
    source_id: id,
    source_version: id,
    source_sha256: revision,
  }),
});
const fullBasisSchema = z.object({
  // 참조 형식이 손상됐을 때 기존 전체 근거 형식으로 조용히 해석하지 않습니다.
  kind: z
    .unknown()
    .optional()
    .refine(
      (value: unknown): boolean => value !== 'question_basis_ref_v1',
      'A frozen basis reference needs its own metadata contract.',
    ),
  snapshot_revision: revision,
  documents: z.array(documentSchema),
  originals: z.array(originalSchema).default([]),
});
type QuestionBasis = z.infer<typeof fullBasisSchema>;
const referencedDocumentSchema = z.object({
  document: z.string(),
  source_revision: revision,
  graph_revision: revision.nullable(),
  state_revision: revision,
});
const referencedBasisInputSchema = z.object({
  kind: z.literal('question_basis_ref_v1'),
  basis_id: revision,
  snapshot_revision: revision,
  documents: z.array(referencedDocumentSchema),
  originals: z.array(originalSchema).default([]),
});
const referencedBasisSchema = referencedBasisInputSchema.transform(
  (basis: z.infer<typeof referencedBasisInputSchema>): QuestionBasis => ({
    snapshot_revision: basis.snapshot_revision,
    documents: basis.documents.map(
      (
        document: z.infer<typeof referencedDocumentSchema>,
      ): z.infer<typeof documentSchema> => ({
        document: document.document,
        source_revision: document.source_revision,
        knowledge: {
          graph_revision: document.graph_revision,
          state_revision: document.state_revision,
        },
      }),
    ),
    originals: basis.originals,
  }),
);
const questionServerSchema = z.object({
  record: z.object({
    id,
    kind: z.literal('question-runs'),
    tenant: z.string(),
    user_id: z.string(),
    actor: z.object({ profile_id: z.string() }),
    data: z.object({
      conversation_id: id,
      question_turn_id: id,
      question: z.string(),
      basis: z.union([fullBasisSchema, referencedBasisSchema]),
    }),
  }),
  state_revision: revision,
  runtime: z.object({
    status: z.enum(['queued', 'running', 'complete', 'failed', 'cancelled']),
    progress: z.string(),
  }),
  lease_status: z.enum(['none', 'active', 'expired']),
  answer_requests: z.array(questionReceiptSchema),
  human_approval: z.literal(false),
  server_ai_executed: z.literal(false),
});
const eventIdSchema = z.object({ id });
const answerEventSchema = z.object({
  id,
  role: z.literal('assistant'),
  content: z.string(),
  question_run_id: id,
  reply_to: id,
  origin: z.literal('client_reported'),
  human_approval: z.literal(false),
  citations: z.array(knowledgeValueSchema),
  clarification: questionClarificationSchema.optional(),
});
const conversationSchema = z.object({
  record: z.object({
    id,
    kind: z.literal('conversations'),
    tenant: z.string(),
    user_id: z.string(),
    events: z.array(z.unknown()),
  }),
});

/** 실행하지 않은 로컬 상태를 만들며 서버 이력 조회에서 AI 실행을 추정하지 않습니다. */
export function idleQuestionLocal(): QuestionLocal {
  return {
    status: 'idle',
    phase: '',
    preview: '',
    commentaries: [],
    requestId: null,
    errorCode: null,
    cleanupWarning: false,
  };
}
/** 전체 고정 원문은 main에서 검사하고 renderer에는 판본 참조와 저장 증거만 보냅니다. */
export function projectQuestion(
  value: unknown,
  session: QuestionSession,
  expectedId?: string,
): QuestionDetail {
  const run = questionServerSchema.parse(value);
  if (
    run.record.tenant !== session.expectedScope.tenant ||
    run.record.user_id !== session.expectedScope.userId ||
    run.record.actor.profile_id !== session.expectedScope.profileId ||
    (expectedId && run.record.id !== expectedId)
  )
    throw new Error('scope_changed');
  const data = run.record.data;
  for (const receipt of run.answer_requests) {
    if (
      receipt.record_id !== run.record.id ||
      (receipt.receipt &&
        (receipt.receipt.question_run_id !== run.record.id ||
          receipt.receipt.conversation_id !== data.conversation_id ||
          receipt.receipt.basis_snapshot_revision !==
            data.basis.snapshot_revision))
    )
      throw new Error('receipt_mismatch');
    if (receipt.saved === true && !receipt.receipt)
      throw new Error('receipt_missing');
  }
  return {
    id: run.record.id,
    conversationId: data.conversation_id,
    questionTurnId: data.question_turn_id,
    question: data.question,
    profileId: run.record.actor.profile_id,
    basisRevision: data.basis.snapshot_revision,
    evidence: [
      ...data.basis.documents.map(
        (doc: z.infer<typeof documentSchema>): QuestionEvidence => ({
          kind: 'document',
          label: doc.document,
          sourceRevision: doc.source_revision,
          graphRevision: doc.knowledge.graph_revision,
          stateRevision: doc.knowledge.state_revision,
          sourceId: null,
          sourceVersion: null,
        }),
      ),
      ...data.basis.originals.map(
        (original: z.infer<typeof originalSchema>): QuestionEvidence => ({
          kind: 'source',
          label: original.source_ref.source_id,
          sourceRevision: original.source_ref.source_sha256,
          graphRevision: null,
          stateRevision: null,
          sourceId: original.source_ref.source_id,
          sourceVersion: original.source_ref.source_version,
        }),
      ),
    ],
    stateRevision: run.state_revision,
    status: run.runtime.status,
    progress: run.runtime.progress,
    leaseStatus: run.lease_status,
    receipts: run.answer_requests,
    answers: [],
    answerReadError: null,
    local: idleQuestionLocal(),
  };
}
/** 실제 영수증의 답변 ID·질문 계보와 일치하는 대화 이벤트만 저장 답변으로 보여 줍니다. */
export function projectQuestionAnswers(
  value: unknown,
  detail: QuestionDetail,
  session: QuestionSession,
): QuestionAnswer[] {
  const conversation = conversationSchema.parse(value).record;
  if (
    conversation.id !== detail.conversationId ||
    conversation.tenant !== session.expectedScope.tenant ||
    conversation.user_id !== session.expectedScope.userId
  )
    throw new Error('scope_changed');
  const answers: QuestionAnswer[] = [];
  for (const receipt of detail.receipts) {
    if (receipt.saved !== true || !receipt.receipt) continue;
    const answerId = receipt.receipt.answer_turn_id;
    // 긴 대화의 다른 답변과 인용까지 검사하지 않도록 영수증이 가리키는 이벤트만 자세히 봅니다.
    const event = conversation.events
      .filter(
        (raw: unknown): boolean =>
          eventIdSchema.safeParse(raw).data?.id === answerId,
      )
      .map(
        (raw: unknown): z.infer<typeof answerEventSchema> | undefined =>
          answerEventSchema.safeParse(raw).data,
      )
      .find(Boolean);
    if (
      !event ||
      event.question_run_id !== detail.id ||
      event.reply_to !== detail.questionTurnId
    )
      throw new Error('answer_mismatch');
    answers.push({
      turnId: event.id,
      content: event.content,
      citations: event.citations,
      ...(event.clarification ? { clarification: event.clarification } : {}),
    });
  }
  return answers;
}
const cliEventSchema = z.object({
  protocol: z.literal('question-cli-v1'),
  type: z.enum([
    'phase',
    'commentary',
    'answer_preview',
    'answer_request',
    'result',
  ]),
  question_run_id: id.nullish(),
  phase: z.string().max(100).optional(),
  content: z.string().max(65536).optional(),
  message_id: z.string().min(1).max(100).optional(),
  saved: z.boolean().nullable().optional(),
  request_id: id.nullish(),
  error: z
    .union([
      z.string().regex(/^[a-z0-9_]{1,128}$/),
      z.object({ code: z.string().regex(/^[a-z0-9_]{1,128}$/) }),
    ])
    .nullish(),
  origin: z.literal('client_reported').optional(),
});
/** CLI 표준 출력은 임시 진행으로만 읽습니다. stdout의 saved=true로 저장 답변을 만들지 않습니다. */
export function applyQuestionCliEvent(
  local: QuestionLocal,
  value: unknown,
  questionRunId: string,
): QuestionLocal {
  const parsed = cliEventSchema.safeParse(value);
  if (!parsed.success) return local;
  const event = parsed.data;
  if (event.question_run_id && event.question_run_id !== questionRunId)
    return local;
  if (event.type === 'commentary') {
    if (
      event.question_run_id !== questionRunId ||
      event.saved !== false ||
      event.origin !== 'client_reported' ||
      !event.message_id?.trim() ||
      !event.content?.trim() ||
      event.content.length > 2000
    )
      return local;
    const previous = local.commentaries ?? [];
    const existing = previous.findIndex(
      (item: QuestionCommentary): boolean => item.id === event.message_id,
    );
    if (existing >= 0 && previous[existing]?.content === event.content)
      return local;
    const commentary = { id: event.message_id, content: event.content };
    // 같은 메시지의 갱신은 원래 위치를 유지하고 새 메시지만 최근 20개 안에 추가합니다.
    const commentaries =
      existing < 0
        ? [...previous, commentary].slice(-20)
        : previous.map(
            (item: QuestionCommentary, index: number): QuestionCommentary =>
              index === existing ? commentary : item,
          );
    return { ...local, commentaries };
  }
  if (event.type === 'answer_preview') {
    if (
      event.saved !== false ||
      event.origin !== 'client_reported' ||
      event.content === undefined
    )
      return local;
    return { ...local, preview: event.content };
  }
  // 생존 확인은 작업 단계가 아니므로 마지막 실제 진행 상태를 유지합니다.
  if (event.type === 'phase' && event.phase === 'heartbeat') return local;
  if (event.type === 'phase')
    return {
      ...local,
      phase: event.phase ?? local.phase,
      ...(event.phase === 'session_history_replay'
        ? { historyReplayed: true }
        : {}),
      // 이후 phase가 덮어써도 이어가기 실패 사실은 유지합니다.
      ...(event.phase === 'session_resume_failed'
        ? { resumeFailed: true }
        : {}),
    };
  if (event.type === 'answer_request')
    return { ...local, requestId: event.request_id ?? local.requestId };
  return {
    ...local,
    requestId: event.request_id ?? local.requestId,
    errorCode:
      typeof event.error === 'string'
        ? event.error
        : (event.error?.code ?? null),
  };
}
