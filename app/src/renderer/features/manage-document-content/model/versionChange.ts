/** 버전마다 ‘무엇이 바뀌었는지’ 한 줄로 적고 읽습니다(시안 DH-04 ‘19:52 · 본문 2줄 수정’, D-186). */

/** 앞쪽 `---` 머리말(제목·태그·설명)과 본문을 나눕니다. 머리말이 없으면 전체가 본문입니다. */
function split(content: string): { head: string; body: string[] } {
  const text = content.replace(/\r\n/g, '\n');
  const match = /^---\n[\s\S]*?\n---\n?/.exec(text);
  const head = match ? match[0] : '';
  return { head, body: text.slice(head.length).split('\n') };
}

/** 앞뒤가 같은 줄을 뺀 가운데 부분의 줄 수로 바뀐 줄을 셉니다. */
function changedLines(before: string[], after: string[]): number {
  let start = 0;
  while (
    start < before.length &&
    start < after.length &&
    before[start] === after[start]
  )
    start += 1;
  let end = 0;
  while (
    end < before.length - start &&
    end < after.length - start &&
    before[before.length - 1 - end] === after[after.length - 1 - end]
  )
    end += 1;
  return Math.max(before.length - start - end, after.length - start - end);
}

/** 사람이 저장할 때 서버 작성 기록(reason)에 남길 한 줄입니다. 바뀐 것이 없으면 null입니다. */
export function editReason(before: string, after: string): string | null {
  const a = split(before);
  const b = split(after);
  const lines = changedLines(a.body, b.body);
  const info = a.head !== b.head;
  if (lines > 0 && info) return `본문 ${lines}줄 · 문서 정보 수정`;
  if (lines > 0) return `본문 ${lines}줄 수정`;
  if (info) return '문서 정보 수정';
  return null;
}

const SYSTEM_REASONS: Record<string, string> = {
  preserve_source: '원본에서 처음 등록',
  analysis_wiki: '분석 결과로 저장',
  'Apply personal result draft': 'AI 초안 반영',
};

/** 기록된 reason을 화면 말로 바꿉니다. 모르는 영어 코드는 만든 경로(사람·AI)로 대신합니다. */
export function describeChange(
  reason: string | null | undefined,
  origin: unknown,
): string {
  const kind =
    origin && typeof origin === 'object' && !Array.isArray(origin)
      ? (origin as { kind?: unknown }).kind
      : origin;
  const fallback =
    kind === 'ai' ? 'AI 작성' : kind === 'human' ? '사람 수정' : '';
  const text = reason?.trim() ?? '';
  if (!text) return fallback;
  if (SYSTEM_REASONS[text]) return SYSTEM_REASONS[text];
  if (/^Restore\b/.test(text)) return '이전 버전으로 되돌림';
  return /[가-힣]/.test(text) ? text : fallback;
}
