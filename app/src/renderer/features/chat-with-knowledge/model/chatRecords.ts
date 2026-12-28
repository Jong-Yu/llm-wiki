import type { KnowledgeValue } from '@contracts/knowledge.contract';
import type { QuestionSession } from '@contracts/questionRuns.contract';
import { ChatRequestError, requestChat } from '../api/knowledgeChat.api';
import { chatEnvelopeSchema, chatTurns } from './chatState';
import type { ChatEnvelope } from './chatState';

/** 소유 범위와 요청 ID를 확인한 개인 기록만 화면에 받아들입니다. */
export function personalRecord(
  session: QuestionSession,
  value: KnowledgeValue,
  kind: 'conversations' | 'saved-results',
  requestId?: string,
): ChatEnvelope {
  const result = chatEnvelopeSchema.parse(value);
  if (
    result.record.kind !== kind ||
    result.record.tenant !== session.expectedScope.tenant ||
    result.record.user_id !== session.expectedScope.userId ||
    (requestId && !result.record.requests[requestId])
  )
    throw new ChatRequestError(
      'outcome_unknown',
      '동일 요청의 저장 기록을 확인하지 못했습니다.',
      undefined,
      true,
    );
  if (kind === 'conversations') chatTurns(result);
  return result;
}
/** 실제 저장된 대화만 다시 읽으며 새 질문이나 답변을 만들지 않습니다. */
export async function readConversation(
  session: QuestionSession,
  id: string,
): Promise<ChatEnvelope> {
  const value = personalRecord(
    session,
    await requestChat({
      ...session,
      operation: 'conversation',
      input: { record_id: id },
    }),
    'conversations',
  );
  if (value.record.id !== id)
    throw new ChatRequestError(
      'invalid_response',
      '다른 대화의 응답을 받았습니다.',
    );
  return value;
}
