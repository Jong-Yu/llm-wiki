import { z } from 'zod';
import { documentListPageSchema, isDocumentPath } from './documents.contract';
import { knowledgeValueSchema } from './knowledge.contract';
import { webEvidenceInputSchema } from './webEvidence.contract';
import {
  ontologySearchInputSchema,
  ontologyTypesInputSchema,
  ontologyNeighborsInputSchema,
  ontologyGlossaryInputSchema,
} from './ontologyExploration.contract';

export const RESTORE_TRASH_BATCH_LIMIT = 50;
export const WORKSPACE_CHANNELS = { execute: 'workspace:execute' } as const;
const text = z.string().min(1).max(4096);
const document = text.refine(isDocumentPath);
const connectionId = text;
export const workspaceScopeSchema = z.strictObject({
  userId: text,
  tenant: text,
  profileId: text,
  policyRevision: z.string().regex(/^[a-f0-9]{64}$/),
  accessRevision: z.string().min(1).optional(),
});
const expectedScope = workspaceScopeSchema.optional();
export type WorkspaceScope = z.infer<typeof workspaceScopeSchema>;
const revision = z.string().regex(/^[a-f0-9]{64}$/);
const id = z.string().regex(/^[a-f0-9]{32}$/);
const cursor = z.string().min(1).max(16384).nullable().optional();
const documents = z.array(document).min(1).max(8);
const correspondenceIds = z.array(text).max(8).optional();
const limit = z.number().int().min(1).max(100).optional();
const historyId = z
  .string()
  .max(255)
  .regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,250}\.md$/);
const documentInput = z.strictObject({ document });
const pageInput = z.strictObject({
  document,
  limit: z.number().int().min(1).max(50).optional(),
  cursor,
});
const aggregate = {
  documents,
  correspondence_ids: correspondenceIds,
  limit,
  cursor,
};
const claimBase = {
  document,
  claim_id: revision,
  expected_state_revision: revision,
  reason: z.string().min(1).max(1000),
};
const undoInput = z.strictObject({
  document,
  event_id: id,
  expected_state_revision: revision,
  reason: z.string().min(1).max(1000),
});
/** 문서 크기 한도는 없습니다(D-141). 요청 크기 한도는 전송 계층이 따로 적용합니다. */
const content = z.string();

const claimSelection = z.strictObject({
  document,
  claim_id: revision,
  state_revision: revision,
});
const questionContextInput = z.strictObject({
  /** 새 채팅만 필요한 근거를 조회하며, 생략한 기존 요청은 전체 근거 계약을 유지합니다. */
  mode: z.enum(['full', 'on_demand']).optional(),
  retrieval_scope: z.enum(['selected', 'workspace']).optional(),
  lookup_question: z.string().min(1).max(65536).optional(),
  /** 이 PC의 AI가 질문을 문서 용어로 풀어 낸 검색어입니다. 문서 순위에만 쓰입니다(D-182). */
  search_terms: z.string().min(1).max(2000).optional(),
  web: webEvidenceInputSchema.optional(),
  documents: z.array(document).max(8).optional(),
  required_documents: z.array(document).max(8).optional(),
  /** 검색으로 관련 문서를 찾지 못한 질문을 "근거 없음"으로 고정할 때만 true입니다. */
  allow_empty: z.boolean().optional(),
  claims: z.array(claimSelection).max(100).optional(),
  source_refs: z
    .array(
      z.strictObject({
        source_id: id,
        source_version: id,
        source_sha256: revision,
        conversion_ref: z
          .strictObject({ conversion_id: id, conversion_revision: revision })
          .optional(),
      }),
    )
    .max(4)
    .optional(),
});
const personalPage = z.strictObject({
  limit: z.number().int().min(1).max(50).optional(),
  cursor,
});
const recordInput = z.strictObject({ record_id: id });
const creation = { request_id: id, title: z.string().min(1).max(200) };

/** 원본 전체·닫힌 줄/페이지 범위·시트/셀 위치를 서로 섞지 않습니다. */
const analysisRangeLocationSchema = z
  .strictObject({
    kind: z.enum([
      'whole',
      'pages',
      'slides',
      'lines',
      'cells',
      'blocks',
      'paragraphs',
    ]),
    start: z.number().int().min(1).max(1_000_000).nullable().optional(),
    end: z.number().int().min(1).max(1_000_000).nullable().optional(),
    sheet: z.string().min(1).max(200).nullable().optional(),
    cells: z
      .string()
      .regex(/^[A-Z]{1,3}[1-9][0-9]{0,6}(?::[A-Z]{1,3}[1-9][0-9]{0,6})?$/)
      .nullable()
      .optional(),
  })
  .refine(
    (value: {
      kind:
        | 'whole'
        | 'pages'
        | 'slides'
        | 'lines'
        | 'cells'
        | 'blocks'
        | 'paragraphs';
      start?: number | null;
      end?: number | null;
      sheet?: string | null;
      cells?: string | null;
    }): boolean => {
      if (
        value.kind === 'pages' ||
        value.kind === 'slides' ||
        value.kind === 'lines' ||
        value.kind === 'blocks' ||
        value.kind === 'paragraphs'
      )
        return (
          value.start != null &&
          value.end != null &&
          value.start <= value.end &&
          value.sheet == null &&
          value.cells == null
        );
      if (value.kind === 'cells')
        return (
          value.sheet != null &&
          value.cells != null &&
          value.start == null &&
          value.end == null
        );
      return (
        value.start == null &&
        value.end == null &&
        value.sheet == null &&
        value.cells == null
      );
    },
    '위치 종류에 맞는 전체·페이지/줄 범위 또는 시트/셀 범위를 지정해 주세요.',
  );
export const analysisLocationSchema = z.union([
  analysisRangeLocationSchema,
  z.strictObject({
    kind: z.literal('table_cells'),
    table: z.number().int().min(1),
    row: z.number().int().min(1),
    column: z.number().int().min(1),
  }),
]);

// 업무별 명시 입력만 받습니다. profile·tenant·actor·주소·HTTP 메서드는 main이 정합니다.
export const workspaceRequestSchema = z.discriminatedUnion('operation', [
  z.strictObject({
    connectionId,
    expectedScope: workspaceScopeSchema,
    operation: z.literal('relationCreate'),
    input: z.strictObject({
      document,
      request_id: id,
      expected_state_revision: revision,
      kind: z.enum(['source', 'policy']),
      replacement: knowledgeValueSchema,
      reason: z.string().trim().min(1).max(1000),
    }),
  }),
  z.strictObject({
    connectionId,
    expectedScope: workspaceScopeSchema,
    operation: z.literal('relationUndo'),
    input: z.strictObject({
      document,
      request_id: id,
      event_id: id,
      expected_state_revision: revision,
      kind: z.enum(['source', 'policy']),
      reason: z.string().trim().min(1).max(1000),
    }),
  }),
  z.strictObject({
    connectionId,
    expectedScope: workspaceScopeSchema,
    operation: z.literal('relationRequest'),
    input: z.strictObject({ document, request_id: id }),
  }),
  z.strictObject({
    connectionId,
    expectedScope: workspaceScopeSchema,
    operation: z.literal('cleanupPreview'),
    input: pageInput,
  }),
  z.strictObject({
    connectionId,
    expectedScope: workspaceScopeSchema,
    operation: z.literal('cleanupHistory'),
    input: pageInput,
  }),
  z.strictObject({
    connectionId,
    expectedScope: workspaceScopeSchema,
    operation: z.literal('cleanupRequest'),
    input: z.strictObject({ document, request_id: id }),
  }),
  z.strictObject({
    connectionId,
    expectedScope: workspaceScopeSchema,
    operation: z.literal('cleanupApply'),
    input: z.strictObject({
      document,
      request_id: id,
      preview_revision: revision,
      item_ids: z
        .array(revision)
        .min(1)
        .max(50)
        .refine(
          (values: string[]): boolean => new Set(values).size === values.length,
        ),
      reason: z.string().trim().min(1).max(1000),
    }),
  }),
  z.strictObject({
    connectionId,
    expectedScope: workspaceScopeSchema,
    operation: z.literal('cleanupUndo'),
    input: z.strictObject({
      document,
      request_id: id,
      event_id: id,
      expected_state_revision: revision,
      reason: z.string().trim().min(1).max(1000),
    }),
  }),
  z.strictObject({
    connectionId,
    expectedScope,
    operation: z.literal('search'),
    input: z.strictObject({
      query: z.string().min(1).max(200),
      group_sources: z.boolean().optional(),
      include_status: z.boolean().optional(),
      limit: z.number().int().min(1).max(50).optional(),
    }),
  }),
  z.strictObject({
    connectionId,
    expectedScope,
    operation: z.literal('ontology'),
    input: documentInput,
  }),
  z.strictObject({
    connectionId,
    expectedScope,
    operation: z.literal('context'),
    input: z.strictObject({ documents }),
  }),
  z.strictObject({
    connectionId,
    expectedScope,
    operation: z.literal('ontologySearch'),
    input: ontologySearchInputSchema,
  }),
  z.strictObject({
    connectionId,
    expectedScope,
    operation: z.literal('ontologyTypes'),
    input: ontologyTypesInputSchema,
  }),
  z.strictObject({
    connectionId,
    expectedScope,
    operation: z.literal('ontologyNeighbors'),
    input: ontologyNeighborsInputSchema,
  }),
  z.strictObject({
    connectionId,
    expectedScope,
    operation: z.literal('ontologyGlossary'),
    input: ontologyGlossaryInputSchema,
  }),
  z.strictObject({
    connectionId,
    expectedScope,
    // 할 일 묶음 조회: 관계 판단·추출 상태와 본인의 내용 확인을 시간순으로 합칩니다.
    operation: z.literal('todo'),
    input: z.strictObject({
      kind: z.enum(['all', 'relation', 'content', 'extract']),
      document: document.nullable(),
      text: z.string().max(200),
      states: z
        .array(z.enum(['unreviewed', 'defer', 'pending']))
        .min(1)
        .max(3),
      limit,
      cursor,
    }),
  }),
  z.strictObject({
    connectionId,
    expectedScope,
    // 소식: 최근 7일 안에 다른 사람이 저장한 문서와 관계 추출 요약(사람마다 읽음·지움).
    operation: z.literal('newsQuery'),
    input: z.strictObject({ limit }),
  }),
  z.strictObject({
    connectionId,
    expectedScope,
    operation: z.literal('newsSeen'),
    input: z.strictObject({}),
  }),
  z.strictObject({
    connectionId,
    expectedScope,
    operation: z.literal('newsDismiss'),
    input: z.strictObject({
      keys: z.array(z.string().min(1).max(600)).min(1).max(100),
    }),
  }),
  z.strictObject({
    connectionId,
    expectedScope,
    // 같은 것인지 문서에 적혀 있지 않은 두 이름과 사람이 정한 답.
    operation: z.literal('topicNames'),
    input: z.strictObject({}),
  }),
  z.strictObject({
    connectionId,
    expectedScope,
    operation: z.literal('answerTopicNames'),
    input: z.strictObject({
      names: z.array(z.string().min(1).max(400)).length(2),
      answer: z.enum(['same', 'different', 'explained', 'unknown']).nullable(),
      note: z.string().min(1).max(1000).optional(),
    }),
  }),
  z.strictObject({
    connectionId,
    expectedScope,
    operation: z.literal('history'),
    input: z.strictObject({
      ...aggregate,
      job_ids: z.array(text).max(8).optional(),
    }),
  }),
  z.strictObject({
    connectionId,
    expectedScope,
    operation: z.literal('questionContext'),
    input: questionContextInput,
  }),
  z.strictObject({
    connectionId,
    expectedScope,
    operation: z.literal('saveDocument'),
    input: z.strictObject({
      document,
      content,
      expected_revision: revision.nullable(),
      /** 서버 작성 기록에 남길 바뀐 내용 한 줄입니다(예: ‘본문 2줄 수정’). */
      reason: z.string().min(1).max(2000).optional(),
    }),
  }),
  z.strictObject({
    connectionId,
    expectedScope,
    operation: z.literal('documentVersions'),
    input: pageInput,
  }),
  z.strictObject({
    connectionId,
    expectedScope: workspaceScopeSchema,
    operation: z.literal('trashDocument'),
    input: z.strictObject({ document, expected_revision: revision }),
  }),
  z.strictObject({
    connectionId,
    expectedScope: workspaceScopeSchema,
    operation: z.literal('restoreTrashedDocument'),
    input: z.strictObject({ document, expected_revision: revision }),
  }),
  z.strictObject({
    connectionId,
    expectedScope: workspaceScopeSchema,
    operation: z.literal('trashSource'),
    input: z.strictObject({
      source_id: id,
      expected_registration_revision: revision,
    }),
  }),
  z.strictObject({
    connectionId,
    expectedScope: workspaceScopeSchema,
    operation: z.literal('restoreTrashedSource'),
    input: z.strictObject({
      source_id: id,
      expected_registration_revision: revision,
    }),
  }),
  z.strictObject({
    connectionId,
    expectedScope: workspaceScopeSchema,
    // 휴지통 여러 개를 한 요청으로 복원합니다. 서버가 항목마다 따로 처리·보고합니다.
    operation: z.literal('restoreTrashMany'),
    input: z.strictObject({
      items: z
        .array(
          z.union([
            z.strictObject({
              kind: z.literal('wiki'),
              document,
              expected_revision: revision,
            }),
            z.strictObject({
              kind: z.literal('source'),
              source_id: id,
              expected_registration_revision: revision,
            }),
          ]),
        )
        .min(1)
        .max(RESTORE_TRASH_BATCH_LIMIT),
    }),
  }),
  z.strictObject({
    connectionId,
    expectedScope: workspaceScopeSchema,
    operation: z.literal('documentTrash'),
    input: z.strictObject({}),
  }),
  z.strictObject({
    connectionId,
    expectedScope: workspaceScopeSchema,
    operation: z.literal('sourceTrash'),
    input: z.strictObject({}),
  }),
  z.strictObject({
    connectionId,
    expectedScope: workspaceScopeSchema,
    // 제목이 정확히 같은 등록 원본(휴지통 제외)을 최근 것부터 찾습니다.
    operation: z.literal('sourcesByTitle'),
    input: z.strictObject({
      title: z.string().trim().min(1).max(200),
      limit: z.number().int().min(1).max(50).optional(),
    }),
  }),
  z.strictObject({
    connectionId,
    expectedScope,
    operation: z.literal('documentVersion'),
    input: z.strictObject({ document, history_id: historyId }),
  }),
  z.strictObject({
    connectionId,
    expectedScope,
    operation: z.literal('restoreDocument'),
    input: z.strictObject({
      document,
      history_id: historyId,
      expected_revision: revision,
    }),
  }),
  z.strictObject({
    connectionId,
    expectedScope,
    operation: z.literal('review'),
    input: z.strictObject({
      ...claimBase,
      action: z.enum(['accept', 'edit', 'reject', 'defer']),
      replacement: knowledgeValueSchema.nullable().optional(),
    }),
  }),
  z.strictObject({
    connectionId,
    expectedScope,
    operation: z.literal('reviewUndo'),
    input: undoInput,
  }),
  z.strictObject({
    connectionId,
    expectedScope,
    operation: z.literal('policy'),
    input: z.strictObject({
      ...claimBase,
      replacement: knowledgeValueSchema,
      entities: z.array(knowledgeValueSchema).max(500).nullable().optional(),
    }),
  }),
  z.strictObject({
    connectionId,
    expectedScope,
    operation: z.literal('policyUndo'),
    input: undoInput,
  }),
  z.strictObject({
    connectionId,
    expectedScope,
    operation: z.literal('conversations'),
    input: personalPage,
  }),
  z.strictObject({
    connectionId,
    expectedScope,
    operation: z.literal('conversation'),
    input: recordInput,
  }),
  z.strictObject({
    connectionId,
    expectedScope,
    // 대화의 마지막 답을 이 사람만 읽음으로 둡니다(대화 기록은 바뀌지 않음).
    operation: z.literal('conversationRead'),
    input: z.strictObject({ record_id: id, answer_id: id }),
  }),
  z.strictObject({
    connectionId,
    expectedScope,
    operation: z.literal('createConversation'),
    input: z.strictObject(creation),
  }),
  z.strictObject({
    connectionId,
    expectedScope,
    operation: z.literal('appendTurn'),
    input: z
      .strictObject({
        record_id: id,
        request_id: id,
        expected_revision: revision,
        role: z.enum(['user', 'assistant']),
        content: z.string().max(65536),
        status: z.enum(['complete', 'failed']).optional(),
        context_request: questionContextInput.nullable().optional(),
        reply_to: id.nullable().optional(),
        template_ref: z.strictObject({ id, revision }).nullable().optional(),
        clarification_turn_id: id.optional(),
      })
      .refine(
        (value: {
          role: 'user' | 'assistant';
          context_request?: unknown;
          reply_to?: string | null;
          template_ref?: { id: string; revision: string } | null;
          clarification_turn_id?: string;
          status?: 'complete' | 'failed';
          content: string;
        }): boolean =>
          value.role === 'user'
            ? (value.clarification_turn_id !== undefined
                ? value.context_request == null &&
                  value.template_ref == null &&
                  value.content.length <= 16000 &&
                  !!value.content.trim()
                : value.context_request != null) &&
              value.reply_to == null &&
              value.status !== 'failed' &&
              value.content.length > 0
            : value.reply_to != null &&
              value.context_request == null &&
              value.template_ref == null &&
              value.clarification_turn_id === undefined &&
              (value.content.length > 0 || value.status === 'failed'),
        '질문은 명시 맥락, 답변은 저장된 질문 참조가 필요합니다.',
      ),
  }),
  z.strictObject({
    connectionId,
    expectedScope,
    operation: z.literal('savedResult'),
    input: recordInput,
  }),
  z.strictObject({
    connectionId,
    expectedScope,
    operation: z.literal('createSavedResult'),
    input: z
      .strictObject({
        ...creation,
        content: z.string().max(65536).nullable().optional(),
        context_request: questionContextInput.nullable().optional(),
        conversation_id: id.nullable().optional(),
        turn_id: id.nullable().optional(),
      })
      .refine(
        (value: {
          content?: string | null;
          context_request?: unknown;
          conversation_id?: string | null;
          turn_id?: string | null;
        }): boolean =>
          (value.content != null &&
            value.context_request != null &&
            value.conversation_id == null &&
            value.turn_id == null) ||
          (value.conversation_id != null &&
            value.turn_id != null &&
            value.content == null &&
            value.context_request == null),
        '직접 작성 결과와 저장된 답변 중 하나만 선택합니다.',
      ),
  }),
  z.strictObject({
    connectionId,
    expectedScope,
    operation: z.literal('comparison'),
    input: recordInput,
  }),
  z.strictObject({
    connectionId,
    expectedScope,
    operation: z.literal('personalReceipt'),
    input: z.strictObject({
      kind: z.enum(['conversations', 'saved-results', 'comparisons']),
      request_id: id,
      record_id: id.nullable().optional(),
    }),
  }),
]);
export type WorkspaceRequest = z.infer<typeof workspaceRequestSchema>;
export type WorkspaceOperation = WorkspaceRequest['operation'];
const operation = z.enum(
  workspaceRequestSchema.options.map(
    (
      entry: (typeof workspaceRequestSchema.options)[number],
    ): WorkspaceOperation => entry.shape.operation.value,
  ),
);
const response = z.object({
  connectionId,
  operation,
  data: knowledgeValueSchema,
  access: documentListPageSchema.shape.access,
  traceId: id,
});
const error = z.object({
  code: z.string().regex(/^[a-z0-9_]{1,128}$/),
  message: text,
  status: z.number().int().min(100).max(599).optional(),
  traceId: id.optional(),
  retry: z.enum(['none', 'read_again', 'same_basis', 'reconcile']).optional(),
  cleanupWarningCount: z.number().int().min(0).optional(),
});
const result = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), data: response }),
  z.object({ ok: z.literal(false), error }),
]);
export type WorkspaceResult = z.infer<typeof result>;
export type WorkspaceBridge = {
  execute: (request: WorkspaceRequest) => Promise<WorkspaceResult>;
};

/** 요청은 명시한 업무와 필드만 허용하며 임의 경로·주체·관점 입력을 거부합니다. */
export function parseWorkspaceRequest(value: unknown): WorkspaceRequest {
  return workspaceRequestSchema.parse(value);
}

/** 응답의 전체 업무 JSON과 조회 범위를 공개 계약으로 다시 검사합니다. */
export function parseWorkspaceResult(value: unknown): WorkspaceResult {
  return result.parse(value);
}
