import type { KnowledgeValue } from '@contracts/knowledge.contract';
import type { ChatLocation } from './chatNavigation';
import type { ChatTurn } from './chatState';
import type { ChatMessage } from './chatTranscript';
import { validUses } from './citationUses';
import type { CitationUse } from './citationUses';

export type EvidenceView = {
  title: string;
  /** 근거를 고른 답변입니다. 이 대화에서 찾지 못하면 없습니다. */
  turn?: ChatTurn;
  citations: KnowledgeValue[];
  total: number;
  /** 한 근거만 볼 때 본문에 적힌 번호입니다. */
  citationNumber?: number;
  /** 본문의 인용 번호로 열었을 때 그 자리의 구절입니다. */
  use?: CitationUse;
};

/** 주소가 가리키는 답변과 근거를 고릅니다. 다른 답변의 근거로 대신하지 않습니다. */
export function selectEvidenceView(
  transcript: readonly ChatMessage[],
  location: ChatLocation,
): EvidenceView | null {
  if (!location.answer) return null;
  const message = transcript.find(
    (item: ChatMessage): boolean => item.turn.id === location.answer,
  );
  const turn = message?.turn;
  const all = message?.citations ?? [];
  if (location.evidence === 'all')
    return {
      title: '답변에 사용한 근거',
      turn,
      citations: all,
      total: all.length,
    };
  const index = Number(location.evidence);
  const citation =
    Number.isInteger(index) && index >= 0 ? all[index] : undefined;
  // 번호가 다른 근거를 가리키면 구절을 넘기지 않습니다.
  const use =
    turn && location.use !== undefined
      ? validUses(turn.content, turn.citation_uses, all.length)[
          Number(location.use)
        ]
      : undefined;
  return {
    title: citation ? `인용 ${index + 1}` : '근거를 찾을 수 없습니다',
    turn,
    citations: citation ? [citation] : [],
    total: all.length,
    citationNumber: citation ? index + 1 : undefined,
    use: use?.citation === index + 1 ? use : undefined,
  };
}
