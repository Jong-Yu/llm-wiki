import { z } from 'zod';

export type TermAnswer = 'same' | 'different' | 'explained' | 'unknown';
export type TermNames = {
  names: string[];
  answer: TermAnswer | null;
  answered_at: string | null;
  mine: boolean;
};
export const termNamesSchema = z.object({
  items: z.array(
    z.object({
      names: z.array(z.string().min(1)).length(2),
      answer: z.enum(['same', 'different', 'explained', 'unknown']).nullable(),
      answered_at: z.string().nullable(),
      mine: z.boolean(),
    }),
  ),
});

/** 답변이 두 이름을 각각 적었는지 봅니다. 긴 이름 안에 든 짧은 이름은 따로 세지 않습니다. */
function mentionsBoth(content: string, names: string[]): boolean {
  const [short, long] = names
    .map((name: string): string => name.toLowerCase())
    .sort((left: string, right: string): number => left.length - right.length);
  const text = content.toLowerCase();
  return text.includes(long) && text.replaceAll(long, ' ').includes(short);
}

/** 이 답변 아래에 둘 짝 하나입니다. 이 답변을 보고 내가 답한 짝을 먼저, 없으면 아직 물을 짝을 고릅니다. */
export function termForAnswer(
  items: TermNames[],
  content: string,
  recordedAt: string | undefined,
): TermNames | undefined {
  const near = items.filter((item: TermNames): boolean =>
    mentionsBoth(content, item.names),
  );
  return (
    near.find(
      (item: TermNames): boolean =>
        item.mine &&
        Date.parse(item.answered_at ?? '') > Date.parse(recordedAt ?? ''),
    ) ?? near.find((item: TermNames): boolean => item.answer === null)
  );
}

/** 끝 글자의 받침에 맞는 조사를 고르고, 한글이 아니면 둘 다 적습니다. */
function particle(name: string, closed: string, open: string): string {
  const code = name.charCodeAt(name.length - 1) - 0xac00;
  if (code < 0 || code > 11171) return `${closed}(${open})`;
  return code % 28 ? closed : open;
}

export function termQuestion([first, second]: string[]): string {
  return `‘${first}’${particle(first, '과', '와')} ‘${second}’${particle(second, '은', '는')} 같은 것인가요?`;
}
