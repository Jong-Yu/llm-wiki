import { z } from 'zod';
import { sentenceTargetSchema } from '@contracts/analysisProposals.contract';
import type { KnowledgeValue } from '@contracts/knowledge.contract';
import { currentProposalSource } from './analysisProposal.schema';
import type { ProposalClaim, ProposalRecord } from './analysisProposal.schema';

export type ProposalSentence = {
  start: number;
  end: number;
  line: number;
  text: string;
};
export type SentenceSelection = {
  options: ProposalSentence[];
  match: 'unique' | 'multiple' | 'changed' | 'unavailable';
};

/** 옛 인용의 문자열을 읽되 실제 실행 문구는 현재 본문에서만 가져옵니다. */
export function evidenceText(claim: ProposalClaim): string {
  const evidence = claim.value.evidence;
  if (typeof evidence === 'string') return evidence;
  return evidence &&
    typeof evidence === 'object' &&
    !Array.isArray(evidence) &&
    typeof evidence.quote === 'string'
    ? evidence.quote
    : '';
}

/** 인용 당시 행과 사용자가 선택한 최신 행이 다를 때 둘을 구분합니다. */
export function evidenceLine(claim: ProposalClaim): number | null {
  const evidence = claim.value.evidence;
  return evidence &&
    typeof evidence === 'object' &&
    !Array.isArray(evidence) &&
    typeof evidence.start_line === 'number'
    ? evidence.start_line
    : null;
}

/** 서버의 전체 파일 문자 위치를 JS의 UTF-16 위치로 바꾸고 옛 인용에 걸친 문장을 찾습니다. */
export function sentenceSelection(
  record: ProposalRecord,
  claim: ProposalClaim,
): SentenceSelection {
  const sourceText = currentProposalSource(record)?.content;
  const unavailable: SentenceSelection = { options: [], match: 'unavailable' };
  if (typeof sourceText !== 'string' || !record.sentence_ranges?.length)
    return unavailable;
  const content = sourceText;
  const quote = evidenceText(claim);
  const options: ProposalSentence[] = [];
  const matches: ProposalSentence[] = [];
  let position = 0;
  let offset = 0;
  /** 범위가 정렬돼 있으므로 이모지 앞뒤에서도 원문을 한 번만 순회합니다. */
  function advance(to: number): number {
    while (position < to && offset < content.length) {
      offset += (content.codePointAt(offset) ?? 0) > 0xffff ? 2 : 1;
      position++;
    }
    return offset;
  }
  let occurrence = -1;
  for (const [start, end, line] of record.sentence_ranges) {
    if (start < position || end <= start || end > content.length)
      return unavailable;
    const left = advance(start);
    const right = advance(end);
    if (position !== end) return unavailable;
    const item = { start, end, line, text: content.slice(left, right) };
    options.push(item);
    if (!quote) continue;
    if (options.length === 1) occurrence = content.indexOf(quote, left);
    while (occurrence >= 0 && occurrence + quote.length <= left)
      occurrence = content.indexOf(quote, occurrence + 1);
    if (occurrence >= 0 && occurrence < right) matches.push(item);
  }
  if (matches.length === 0) return { options, match: 'changed' };
  return {
    options: matches,
    match: matches.length === 1 ? 'unique' : 'multiple',
  };
}

const sentenceLinkSchema = z.object({
  execution_id: z.string(),
  mode: z.literal('candidate'),
  currentness: z.string().optional(),
  result_ref: z.object({
    sentence_target: sentenceTargetSchema,
    sentence_line: z.int().positive(),
    added_claim_ids: z.array(z.string()),
  }),
});
export type SentenceLink = z.infer<typeof sentenceLinkSchema>;

/** 실제로 연결한 문장 결과만 찾습니다. 새 후보의 관계 대응을 이름 유사성으로 추정하지 않습니다. */
export function sentenceLink(
  record: ProposalRecord,
  executionId: unknown,
): SentenceLink | null {
  if (!Array.isArray(record.result_links)) return null;
  for (const value of record.result_links) {
    const parsed = sentenceLinkSchema.safeParse(value);
    if (parsed.success && parsed.data.execution_id === executionId)
      return parsed.data;
  }
  return null;
}

/** 새 ID를 골라야 하는 재추출 요청은 실제 연결이 기록될 때까지 반영을 막습니다. */
export function needsSentenceBinding(
  record: ProposalRecord,
  decision: KnowledgeValue,
): boolean {
  return (
    decision.action === 'reextract' &&
    !!decision.sentence_target &&
    !record.resolution_bindings?.some(
      (
        binding: NonNullable<ProposalRecord['resolution_bindings']>[number],
      ): boolean => binding.decision_id === decision.decision_id,
    )
  );
}
