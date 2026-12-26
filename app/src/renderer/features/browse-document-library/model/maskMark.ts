/** 서버와 변환기가 값을 가린 자리에 남기는 표시가 있는지 봅니다. */
export function hasMaskMark(content: string | null | undefined): boolean {
  return /\[(?:비밀번호|인증키|주민등록번호) 가림\]/.test(content ?? '');
}
