/** 맨 앞의 `---`로 둘러싼 문서 정보가 끝나는 줄 번호(1부터)를 찾고, 없으면 0입니다. */
export function frontMatterEnd(lines: string[]): number {
  if (lines[0]?.trim() !== '---') return 0;
  return (
    lines.findIndex(
      (line: string, index: number): boolean =>
        index > 0 && line.trim() === '---',
    ) + 1
  );
}
