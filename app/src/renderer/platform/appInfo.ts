/** 도움말 메뉴에 보일 앱 버전을 읽습니다. bridge가 없거나 실패하면 null입니다. */
export async function readAppVersion(): Promise<string | null> {
  const result = await window.wiki?.app.getInfo();
  return result?.ok ? result.data.version : null;
}
