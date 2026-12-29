import { z } from 'zod';
import { knowledgeValueSchema } from '@contracts/knowledge.contract';
import type { KnowledgeValue } from '@contracts/knowledge.contract';
import { resolutionBindingSchema } from '@contracts/analysisProposals.contract';

const id = z.string().regex(/^[a-f0-9]{32}$/);
const revision = z.string().regex(/^[a-f0-9]{64}$/);
const json = z.json();
export const candidateRefSchema = z.object({
  candidate_id: id,
  candidate_revision: revision,
});
const proposalClaimSchema = z
  .object({
    claim_id: revision,
    collection: z.enum(['relations', 'attributes', 'relation_candidates']),
    value: knowledgeValueSchema,
    decision: z.string(),
  })
  .catchall(json);
export const proposalSchema = z
  .object({
    proposal_id: id,
    state_revision: revision,
    input_revision: revision,
    basis_status: z.enum(['current', 'changed_or_unavailable']),
    basis: z
      .object({
        target_document: z.string(),
        documents: z.array(knowledgeValueSchema),
        previous: z
          .object({
            status: z.string(),
            graph: knowledgeValueSchema.nullable(),
            claims: z.array(proposalClaimSchema),
            source: knowledgeValueSchema.nullable(),
            source_restoration: z.string(),
          })
          .catchall(json),
      })
      .catchall(json),
    candidate_ref: candidateRefSchema.nullable(),
    submission: knowledgeValueSchema.nullable(),
    preview_claims: z.array(proposalClaimSchema),
    missing_claims: z.array(proposalClaimSchema),
    sentence_ranges: z
      .array(
        z.tuple([
          z.int().nonnegative(),
          z.int().positive(),
          z.int().positive(),
        ]),
      )
      .optional(),
    resolution_bindings: z.array(resolutionBindingSchema).optional(),
    decisions: z.array(knowledgeValueSchema),
    events: z.array(knowledgeValueSchema),
    applications: z.record(z.string(), knowledgeValueSchema),
    submission_schema: knowledgeValueSchema,
    rules_components: z.record(z.string(), z.string()),
    human_approval: z.literal(false),
    semantic_validation: z.string(),
  })
  .catchall(json);
export const proposalValidationSchema = z
  .object({
    proposal_id: id,
    state_revision: revision,
    candidate_ref: candidateRefSchema,
    automatic: z.string(),
    semantic: z.string(),
    human_approval: z.literal(false),
  })
  .catchall(json);
export type ProposalRecord = z.infer<typeof proposalSchema>;
export type ProposalClaim = z.infer<typeof proposalClaimSchema>;
export type ProposalValidation = z.infer<typeof proposalValidationSchema>;

/** 텍스트 JSON은 유효한 객체만 받으며 의미·인용 검사는 서버가 수행합니다. */
export function parseObject(text: string): KnowledgeValue | null {
  try {
    const parsed = knowledgeValueSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
export const decisionFieldsSchema = z
  .object({
    action: z.enum(['exclude', 'keep', 'reextract', 'sentence']),
    reason: z.string().trim().max(1000),
    sentenceStart: z.string().optional(),
    evidence: z.string().max(65536),
    replacement: z.string(),
    checkedWhole: z.boolean(),
    // 아직 판단하지 않은 나머지 사라진 관계에도 같은 판단(제외·다시 추출)을 남깁니다.
    applyToRest: z.boolean().optional(),
  })
  .superRefine(
    (
      value: {
        action: string;
        reason: string;
        evidence: string;
        sentenceStart?: string;
        replacement: string;
        checkedWhole: boolean;
      },
      context: z.RefinementCtx,
    ): void => {
      if (value.action === 'sentence' && !value.sentenceStart)
        context.addIssue({
          code: 'custom',
          path: ['sentenceStart'],
          message: '현재 본문에서 한 문장을 선택해 주세요.',
        });
      if (value.action !== 'sentence' && !value.reason)
        context.addIssue({
          code: 'custom',
          path: ['reason'],
          message: '판단 이유를 입력해 주세요.',
        });
      if (value.action === 'exclude' && !value.checkedWhole)
        context.addIssue({
          code: 'custom',
          path: ['checkedWhole'],
          message:
            '현재 전체 원문을 확인해야 이번 비교에서 제외할 수 있습니다.',
        });
      if (value.action === 'keep') {
        const replacement = parseObject(value.replacement);
        if (
          !value.evidence ||
          !replacement ||
          replacement.evidence !== value.evidence
        )
          context.addIssue({
            code: 'custom',
            path: ['replacement'],
            message:
              '현재 원문의 정확한 인용과 같은 evidence를 가진 전체 복구 항목을 입력해 주세요.',
          });
      }
    },
  );
export type DecisionFields = z.infer<typeof decisionFieldsSchema>;
export const completionFieldsSchema = z.object({
  reason: z.string().trim().min(1).max(1000),
  reviewed: z.array(revision).max(100),
  confirmed: z
    .boolean()
    .refine((value: boolean): boolean => value, '완료 범위를 확인해 주세요.'),
});
export type CompletionFields = z.infer<typeof completionFieldsSchema>;

/** 현재 후보와 정확히 같은 서버 검사가 통과일 때만 참입니다. */
export function automaticCheckPassed(
  record: ProposalRecord,
  validation: ProposalValidation | null,
): boolean {
  return (
    !!validation &&
    validation.automatic === 'passed' &&
    validation.proposal_id === record.proposal_id &&
    validation.state_revision === record.state_revision &&
    validation.candidate_ref.candidate_revision ===
      record.candidate_ref?.candidate_revision
  );
}
/** 반영은 통과한 검사의 후보와 입력 기준까지 지금과 같아야 합니다. */
export function canApplyProposal(
  record: ProposalRecord,
  validation: ProposalValidation,
): boolean {
  return (
    automaticCheckPassed(record, validation) &&
    record.basis_status === 'current' &&
    validation.candidate_ref.candidate_id === record.candidate_ref?.candidate_id
  );
}
const confirmedApplicationSchema = z.object({
  saved: z.literal(true),
  receipt: z.object({
    source_revision: revision,
    graph_revision: revision,
    candidate_ref: candidateRefSchema,
    human_approval: z.literal(false),
    cleanup_failures: z.array(z.json()),
  }),
});
/** 실제 저장 함수의 확인 기록이 없는 pending/false 응답을 완료로 해석하지 않습니다. */
export function confirmedApplication(receipt: KnowledgeValue | null): boolean {
  return confirmedApplicationSchema.safeParse(receipt).success;
}
/** 고정 현재 원문은 target 문서의 실제 캡처에서만 꺼냅니다. */
export function currentProposalSource(
  record: ProposalRecord,
): KnowledgeValue | null {
  const target = record.basis.documents.find(
    (item: KnowledgeValue): boolean =>
      item.document === record.basis.target_document,
  );
  const parsed = knowledgeValueSchema.safeParse(target?.source);
  return parsed.success ? parsed.data : null;
}
