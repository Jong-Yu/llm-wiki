/**
 * 앱 내부 통신 오류 원문(`Error invoking remote method '…': Error: …`)을 화면에 그대로 내보이지 않게
 * 사람이 읽을 문장만 남깁니다. 연결이 끊겨 응답이 오지 않은 경우는 한 가지 말로 묶습니다.
 */
export function friendlyError(message: string): string {
  const text = message
    .replace(/^Error invoking remote method '[^']*':\s*/u, '')
    .replace(/^(?:[A-Za-z]*Error:\s*)+/u, '')
    .trim();
  if (
    text === '' ||
    /reply was never sent|ECONNREFUSED|ECONNRESET|fetch failed|Failed to fetch|net::ERR_/u.test(
      text,
    )
  )
    return '서버에 연결할 수 없습니다.';
  return text;
}
