/** 오류 보고에 함께 보낼 수 있는 정보 한 줄입니다. 사용자가 보고 끌 수 있게 보낼 글 그대로 보입니다. */
export type ReportInfoItem = {
  key: 'app' | 'screen' | 'errors' | 'diagnostics';
  label: string;
  /** 화면에 보이는 짧은 값입니다. */
  summary: string;
  /** 보고 글 끝에 붙는 값입니다. */
  detail: string;
};

/** 도움말 메뉴가 오류 보고로 넘기는 출발 화면입니다. */
export type ReportFrom = { path: string; screen: string };

/** 주소 상태에서 출발 화면을 읽습니다. 앱 안 경로와 짧은 이름만 받아들입니다. */
export function reportFromState(state: unknown): ReportFrom | null {
  if (!state || typeof state !== 'object' || !('reportFrom' in state))
    return null;
  const value: unknown = state.reportFrom;
  if (!value || typeof value !== 'object') return null;
  const path = 'path' in value ? value.path : null;
  const screen = 'screen' in value ? value.screen : null;
  if (
    typeof path !== 'string' ||
    typeof screen !== 'string' ||
    path.length > 2048 ||
    screen.length > 200 ||
    !/^\/(?!\/)[^\s\\]*$/.test(path) ||
    path.startsWith('/report')
  )
    return null;
  return { path, screen: screen.trim() || path };
}

/** 고른 정보만 사람이 읽을 수 있는 글로 보고 끝에 붙입니다. 아무것도 고르지 않으면 쓴 글만 보냅니다. */
export function composeReport(
  content: string,
  items: readonly ReportInfoItem[],
  chosen: ReadonlySet<ReportInfoItem['key']>,
): string {
  const lines = items
    .filter((item: ReportInfoItem): boolean => chosen.has(item.key))
    .map((item: ReportInfoItem): string => `- ${item.label}: ${item.detail}`);
  if (lines.length === 0) return content;
  return `${content.trimEnd()}\n\n---\n함께 보낸 정보\n${lines.join('\n')}\n`;
}

/** 서버 접수 번호(32자리)는 앞 8자리만 보여 줍니다. 대화에서 말하기 쉬운 길이입니다. */
export function shortReceipt(reportId: string): string {
  return reportId.slice(0, 8).toUpperCase();
}
