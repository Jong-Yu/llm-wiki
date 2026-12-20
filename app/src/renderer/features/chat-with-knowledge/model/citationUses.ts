import { z } from 'zod';

/** 서버가 답변과 함께 저장한 인용 번호 한 곳의 AI 구절과 서버 대조 결과입니다(D-178). */
export const citationUseSchema = z.object({
  citation: z.number().int().min(1),
  at: z.number().int().min(0),
  excerpt: z.string().nullable(),
  match: z.enum([
    'verified',
    'not_found',
    'no_excerpt',
    'unparsed',
    'no_quote',
  ]),
});
export type CitationUse = z.infer<typeof citationUseSchema>;
export type QuoteRange = { start: number; end: number };

const USE_LINK = /^#chat-use-(\d+)$/;
// 서버(core/common/excerpt_match.py)와 같은 글자 차이만 무시합니다.
// 모두 한 글자 단위(BMP) 기호라 split('')로 나눠도 됩니다.
const IGNORED = new Set('"\'“”‘’「」『』《》〈〉`*_|~'.split(''));
const ELLIPSIS = /\.{3,}|…/u;

/** 본문 `[n]` 위치가 실제로 맞는 인용 사용만 남깁니다. 어긋나면 번호를 누를 수 없게 둡니다. */
export function validUses(
  content: string,
  uses: readonly CitationUse[] | undefined,
  total: number,
  body: string = content,
): CitationUse[] {
  // 파일 지시문을 뺀 본문이 저장된 답변의 끝과 완전히 일치할 때만 번호 위치를 옮깁니다.
  if (!uses || !content.endsWith(body)) return [];
  const offset = content.length - body.length;
  let previous = -1;
  for (const use of uses) {
    const label = `[${use.citation}]`;
    if (
      use.citation > total ||
      use.at < offset ||
      use.at <= previous ||
      content.slice(use.at, use.at + label.length) !== label
    )
      return [];
    previous = use.at;
  }
  return offset
    ? uses.map((use: CitationUse): CitationUse => ({
        ...use,
        at: use.at - offset,
      }))
    : [...uses];
}

/** 인용 번호를 누를 수 있는 Markdown 링크로 바꿉니다. 뒤에서부터 바꿔 위치를 유지합니다. */
export function linkCitationUses(
  content: string,
  uses: readonly CitationUse[],
): string {
  let result = content;
  for (let index = uses.length - 1; index >= 0; index -= 1) {
    const use = uses[index];
    const label = `[${use.citation}]`;
    result =
      result.slice(0, use.at) +
      `[\\[${use.citation}\\]](#chat-use-${index})` +
      result.slice(use.at + label.length);
  }
  return result;
}

/** 답변 본문 링크가 인용 번호 링크이면 그 순번을 돌려줍니다. */
export function citationUseIndex(href: string | undefined): number | null {
  const found = href ? USE_LINK.exec(href) : null;
  return found ? Number(found[1]) : null;
}

/** 대조 기준 글자와 원문 위치를 함께 만듭니다. */
function normalizedWithOrigins(text: string): {
  value: string;
  origins: number[];
} {
  let value = '';
  const origins: number[] = [];
  let index = 0;
  for (const character of text) {
    for (const part of character.normalize('NFKC').toLowerCase()) {
      if (/\s/u.test(part) || IGNORED.has(part)) continue;
      value += part;
      for (let i = 0; i < part.length; i += 1) origins.push(index);
    }
    index += character.length;
  }
  return { value, origins };
}

/** 서버가 찾은 구절을 원문 인용문 안에서 다시 찾아 칠할 범위를 돌려줍니다. 못 찾으면 빈 목록입니다. */
export function excerptRanges(quote: string, excerpt: string): QuoteRange[] {
  const haystack = normalizedWithOrigins(quote);
  const ranges: QuoteRange[] = [];
  let position = 0;
  for (const raw of excerpt.split(ELLIPSIS)) {
    const piece = normalizedWithOrigins(raw).value;
    if (!piece) continue;
    const found = haystack.value.indexOf(piece, position);
    if (found < 0) return [];
    const last = haystack.origins[found + piece.length - 1];
    // 마지막 글자가 두 단위(이모지 등)여도 끝까지 칠합니다.
    const width = (quote.codePointAt(last) ?? 0) > 0xffff ? 2 : 1;
    ranges.push({ start: haystack.origins[found], end: last + width });
    position = found + piece.length;
  }
  return ranges;
}
