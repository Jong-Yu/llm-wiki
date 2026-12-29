import { ATTACHMENT_COUNT_LIMIT, ATTACHMENT_ITEM_LIMIT } from './attachments';
import { z } from 'zod';
import { knowledgeValueSchema } from '@contracts/knowledge.contract';
import type { QuestionDetail } from '@contracts/questionRuns.contract';
import { questionClarificationSchema } from '@contracts/questionRuns.contract';
import { isDocumentPath } from '@contracts/documents.contract';
import { citationUseSchema } from './citationUses';

const id = z.string().regex(/^[a-f0-9]{32}$/);
const revision = z.string().regex(/^[a-f0-9]{64}$/);
/** 질문 한 번에 쓸 수 있는 글자 수와 고를 수 있는 문서 수입니다. */
export const QUESTION_LIMIT = 16000;
export const DOCUMENT_SCOPE_LIMIT = 8;
export const chatQuestionSchema = z.object({
  question: z
    .string()
    .trim()
    .min(1, '질문을 입력해 주세요.')
    .max(
      QUESTION_LIMIT,
      `질문은 ${QUESTION_LIMIT.toLocaleString()}자 이내로 입력해 주세요.`,
    ),
});
const chatTurnSchema = z.object({
  id,
  role: z.enum(['user', 'assistant']),
  recorded_at: z.string().optional(),
  content: z.string(),
  status: z.enum(['complete', 'failed']).optional(),
  citations: z.array(knowledgeValueSchema).optional(),
  citation_uses: z.array(citationUseSchema).max(1024).optional(),
  /** AI가 스스로 밝힌 근거 충분 정도(D-180). 의미 검증이 아니며 없으면 표시하지 않습니다. */
  support: z
    .object({
      level: z.enum(['full', 'partial', 'none']),
      gaps: z.array(z.string().min(1).max(300)).max(5),
    })
    .optional(),
  basis: knowledgeValueSchema.optional(),
  reply_to: id.nullable().optional(),
  clarification: questionClarificationSchema.optional(),
  clarification_turn_id: id.optional(),
});
export const chatEnvelopeSchema = z.object({
  record: z.object({
    id,
    kind: z.enum(['conversations', 'saved-results']),
    tenant: z.string(),
    user_id: z.string(),
    data: knowledgeValueSchema,
    events: z.array(knowledgeValueSchema),
    requests: z.record(z.string(), z.string()),
  }),
  revision,
});
export type ChatEnvelope = z.infer<typeof chatEnvelopeSchema>;
export type ChatTurn = z.infer<typeof chatTurnSchema>;
/** AI 답변과 구분하여 질문에 연결해 보관하는 실행 종료 상태입니다. */
const chatRunNoticeSchema = z.object({
  runId: id,
  questionTurnId: id,
  status: z.enum(['failed', 'cancelled']),
  errorCode: z.string().max(200).nullable(),
});
export type ChatRunNotice = z.infer<typeof chatRunNoticeSchema>;
const attachmentSchema = z.object({
  id: z.string().min(1).max(64),
  kind: z.enum(['text', 'file']),
  name: z.string().min(1).max(200),
  text: z.string().max(ATTACHMENT_ITEM_LIMIT),
  truncated: z.boolean(),
});
const chatThreadBase = z.object({
  id,
  title: z.string(),
  draft: z.string(),
  /** 이전 버전의 자료 한 덩어리입니다. 읽을 때 첨부 칩 하나로 옮기며 새로 쓰지 않습니다. */
  material: z.string().max(12000).default(''),
  /** 질문과 함께 보낼 첨부 자료(붙여넣은 글·파일에서 읽은 글)입니다. 여러 개 둘 수 있습니다. */
  attachments: z
    .array(attachmentSchema)
    .max(ATTACHMENT_COUNT_LIMIT)
    .default([]),
  /** 다음 질문에만 적용할 출력 양식 번호이며 없으면 빈 값입니다. */
  template: z.string().max(40).default(''),
  webEnabled: z.boolean().default(false),
  webQuery: z.string().max(200).default(''),
  draftRevision: revision.nullable().default(null),
  conversationId: id.nullable(),
  questionTurnId: id.nullable(),
  runId: id.nullable(),
  runNotices: z.array(chatRunNoticeSchema).default([]),
  startUnconfirmed: z.boolean().default(false),
  noEvidenceQuestion: z.string().nullable(),
  searchNotice: z.string(),
  /** 선택 문서만 검색하는 설정은 이 대화에만 보관합니다. 예전 대화는 전체 검색을 유지합니다. */
  retrievalScope: z.enum(['workspace', 'selected']).default('workspace'),
  documents: z
    .array(z.string().refine(isDocumentPath))
    .max(DOCUMENT_SCOPE_LIMIT)
    .default([]),
});
type ChatThreadInput = z.output<typeof chatThreadBase>;
const chatThreadSchema = chatThreadBase.transform(
  ({
    material,
    ...thread
  }: ChatThreadInput): Omit<ChatThreadInput, 'material'> => ({
    ...thread,
    attachments:
      material && thread.attachments.length === 0
        ? [
            {
              id: 'legacy',
              kind: 'text',
              name: '붙여넣은 텍스트 #1',
              text: material,
              truncated: false,
            },
          ]
        : thread.attachments,
  }),
);
export type ChatThread = z.output<typeof chatThreadSchema>;
export const chatRecoverySchema = z.object({
  activeId: id,
  threads: z.array(chatThreadSchema).min(1).max(100),
  pending: z
    .object({
      step: z.enum(['conversation', 'question', 'run', 'artifact']),
      requestId: id,
      recordId: id.nullable(),
      threadId: id,
      sentQuestion: z.string().optional(),
    })
    .nullable(),
});
export type ChatRecovery = z.infer<typeof chatRecoverySchema>;
export type ChatPending = NonNullable<ChatRecovery['pending']>;

/** 개인 기록의 요청 식별자를 생성하며 본문이나 인증정보를 포함하지 않습니다. */
export function chatId(): string {
  return crypto.randomUUID().replaceAll('-', '');
}
/** 새 대화는 첫 질문을 보내기 전까지 서버 기록을 만들지 않습니다. */
export function emptyChat(): ChatThread {
  return {
    id: chatId(),
    title: '새 대화',
    draft: '',
    attachments: [],
    template: '',
    webEnabled: false,
    webQuery: '',
    draftRevision: null,
    conversationId: null,
    questionTurnId: null,
    runId: null,
    runNotices: [],
    startUnconfirmed: false,
    noEvidenceQuestion: null,
    searchNotice: '',
    retrievalScope: 'workspace',
    documents: [],
  };
}
/** 사용자·답변 이벤트만 검증해 렌더링하고 알 수 없는 이벤트를 답변으로 만들지 않습니다. */
export function chatTurns(record: ChatEnvelope | null): ChatTurn[] {
  if (!record) return [];
  return record.record.events.map((event: unknown): ChatTurn =>
    chatTurnSchema.parse(event),
  );
}
/** 지금 보고 있는 대화입니다. */
export function activeThread(state: ChatRecovery): ChatThread | undefined {
  return state.threads.find(
    (item: ChatThread): boolean => item.id === state.activeId,
  );
}
/** 마지막 저장 메시지가 추가 질문일 때만 같은 작업의 사용자 답변을 기다립니다. */
export function chatAwaitingClarification(
  turns: readonly ChatTurn[],
): ChatTurn | null {
  const last = turns.at(-1);
  return last?.role === 'assistant' &&
    last.clarification &&
    last.status !== 'failed'
    ? last
    : null;
}
/** 이 실행의 답변이 저장됐다고 확인했는지 봅니다. */
export function chatRunAnswered(run: QuestionDetail): boolean {
  return (
    run.answers.length > 0 ||
    run.receipts.some(
      (receipt: QuestionDetail['receipts'][number]): boolean =>
        receipt.saved === true,
    )
  );
}
/** 답변도, 저장 여부가 남은 영수증도 없어 같은 질문을 새로 물어도 되는지 봅니다. */
export function chatRunUnanswered(run: QuestionDetail): boolean {
  return (
    run.answers.length === 0 &&
    run.receipts.every(
      (receipt: QuestionDetail['receipts'][number]): boolean =>
        receipt.saved === false,
    )
  );
}
/** 답변 저장 결과가 미확인인 실행은 새 요청으로 우회하지 않습니다. */
export function chatRunUncertain(run: QuestionDetail): boolean {
  return (
    run.receipts.some(
      (receipt: QuestionDetail['receipts'][number]): boolean =>
        receipt.saved === null,
    ) ||
    (run.local.requestId !== null &&
      !run.receipts.some(
        (receipt: QuestionDetail['receipts'][number]): boolean =>
          receipt.request_id === run.local.requestId && receipt.saved !== null,
      ))
  );
}
/** 로컬 프로세스와 서버 사용권 중 하나라도 살아 있으면 실행 중으로 표시합니다. */
export function chatRunActive(run: QuestionDetail | null): boolean {
  return (
    run !== null &&
    (run.local.status === 'running' ||
      run.local.status === 'stopping' ||
      (run.status === 'running' && run.leaseStatus === 'active'))
  );
}
/** 재시도는 저장 증거 없는 대기/만료 상태에 한해서 같은 실행을 사용합니다. */
export function chatRunStartable(run: QuestionDetail): boolean {
  return (
    !chatRunActive(run) &&
    run.receipts.length === 0 &&
    run.local.requestId === null &&
    (run.status === 'queued' ||
      (run.status === 'running' && run.leaseStatus === 'expired'))
  );
}
