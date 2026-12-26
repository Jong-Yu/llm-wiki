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
const IGNORED = new Set('"\'“”‘’「」『』《》〈〉`*_|'.split(''));
const STRIKE =
  /(?<![~\\])~~(?![\s~])((?:[^~\r\n]|~(?!~))+)(?<![\s\\])~~(?!~)/gu;
const ELLIPSIS = /\.{3,}|…/u;
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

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
  const converted: CitationUse[] = [];
  // 서버의 코드 포인트 위치를 본문 순서대로 한 번만 훑어 UTF-16 위치로 바꿉니다.
  let point = 0;
  let at = 0;
  for (const use of uses) {
    if (use.citation > total || use.at < point) return [];
    while (point < use.at && at < content.length) {
      at += (content.codePointAt(at) ?? 0) > 0xffff ? 2 : 1;
      point += 1;
    }
    const label = `[${use.citation}]`;
    if (at < offset || !content.startsWith(label, at)) return [];
    converted.push({ ...use, at: at - offset });
    point += label.length;
    at += label.length;
  }
  return converted;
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

/** 서버의 casefold처럼 확장 문자와 끝 시그마를 통일하고 점 없는 i와 체로키 문자는 구별합니다. */
function caseFold(character: string): string {
  if (character === 'ı') return character;
  if (character === 'ẞ') return 'ss';
  if (/\p{Script=Cherokee}/u.test(character)) return character.toUpperCase();
  return character.toUpperCase().toLowerCase();
}

/** 전체 문자열을 정규화하되 분해한 길이를 기준으로 원문 글자의 시작과 끝을 연결합니다. */
function normalizedWithOrigins(text: string): {
  value: string;
  origins: QuoteRange[];
} {
  // 한글 자모의 결합과 호환 문자의 확장 모두 같은 분해 문자열을 거칩니다.
  const decomposed: QuoteRange[] = [];
  for (const { segment, index } of graphemes.segment(text)) {
    const range = { start: index, end: index + segment.length };
    const length = segment.normalize('NFKD').length;
    for (let i = 0; i < length; i += 1) decomposed.push(range);
  }
  let value = '';
  const origins: QuoteRange[] = [];
  let index = 0;
  // 취소선 양끝만 같은 길이의 공백으로 바꿔 범위 기호와 원문 위치를 보존합니다.
  for (const character of text.replace(STRIKE, '  $1  ').normalize('NFKC')) {
    const start = decomposed[index].start;
    index += character.normalize('NFD').length;
    const range = { start, end: decomposed[index - 1].end };
    for (const part of caseFold(character)) {
      if (/\p{White_Space}/u.test(part) || IGNORED.has(part)) continue;
      value += part;
      for (let i = 0; i < part.length; i += 1) origins.push(range);
    }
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
    const start = haystack.origins[found].start;
    const end = haystack.origins[found + piece.length - 1].end;
    // 한 글자에서 확장된 두 조각이 같은 원문을 중복 표시하지 않게 합니다.
    const previous = ranges.at(-1);
    if (previous && previous.end > start) previous.end = end;
    else ranges.push({ start, end });
    position = found + piece.length;
  }
  return ranges;
}
