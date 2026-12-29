import type { QuestionSession } from '@contracts/questionRuns.contract';
import { requestChat } from './knowledgeChat.api';
import { termNamesSchema } from '../model/termNames';
import type { TermAnswer, TermNames } from '../model/termNames';

/** 확인이 필요한 용어 짝과 이미 남긴 답을 함께 읽습니다. */
export async function readTermNames(
  session: QuestionSession,
): Promise<TermNames[]> {
  const value = await requestChat({
    ...session,
    operation: 'topicNames',
    input: {},
  });
  return termNamesSchema.parse(value).items;
}

/** 사람의 답을 남기거나 null로 자기 답을 되돌립니다. */
export async function answerTermNames(
  session: QuestionSession,
  names: string[],
  answer: TermAnswer | null,
  note?: string,
): Promise<void> {
  await requestChat({
    ...session,
    operation: 'answerTopicNames',
    input: { names, answer, ...(note ? { note } : {}) },
  });
}
