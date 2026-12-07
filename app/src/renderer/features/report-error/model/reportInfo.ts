import type { VocAttachments } from '@contracts/voc.contract';

/** 오류 보고에 함께 보낼 수 있는 정보 한 줄입니다. 사용자가 보고 끌 수 있게 보낼 글 그대로 보입니다. */
export type ReportInfoItem = {
  key: 'app' | 'screen' | 'errors' | 'diagnostics' | 'screenshot';
  label: string;
  /** 화면에 보이는 짧은 값입니다. */
  summary: string;
  /** 보고 글 끝에 붙는 값입니다. */
  detail: string;
  /** 칸별로 따로 보낼 값(최근 실패 알림은 한 건씩)입니다. */
  values?: string[];
  /** 화면 사진의 작은 미리 보기입니다. */
  preview?: string;
  /** 처음에 꺼 둡니다(화면 사진). */
  defaultOff?: boolean;
};

/** 도움말 메뉴가 찍어 둔 화면 사진입니다. 사진 바이트는 main에만 있습니다. */
export type ReportScreenshot = { id: string; preview: string };
/** 도움말 메뉴가 오류 보고로 넘기는 출발 화면입니다. */
export type ReportFrom = {
  path: string;
  screen: string;
  screenshot?: ReportScreenshot;
};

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
  const shot = 'screenshot' in value ? value.screenshot : null;
  const id = shot && typeof shot === 'object' && 'id' in shot ? shot.id : null;
  const preview =
    shot && typeof shot === 'object' && 'preview' in shot ? shot.preview : null;
  const screenshot =
    typeof id === 'string' &&
    /^[a-f0-9]{32}$/.test(id) &&
    typeof preview === 'string' &&
    preview.startsWith('data:image/png;base64,') &&
    preview.length <= 512 * 1024
      ? { id, preview }
      : undefined;
  return {
    path,
    screen: screen.trim() || path,
    ...(screenshot ? { screenshot } : {}),
  };
}

/** 고른 정보를 서버가 칸별로 보관하도록 나눕니다. 화면 사진은 따로 보냅니다. */
export function reportAttachments(
  items: readonly ReportInfoItem[],
  chosen: ReadonlySet<ReportInfoItem['key']>,
): VocAttachments | undefined {
  const value: VocAttachments = {};
  for (const item of items) {
    if (!chosen.has(item.key)) continue;
    if (item.key === 'app') value.app = item.detail.slice(0, 200);
    else if (item.key === 'screen') value.screen = item.detail.slice(0, 2400);
    else if (item.key === 'diagnostics')
      value.diagnostics = item.detail.slice(0, 20000);
    else if (item.key === 'errors')
      value.errors = (item.values ?? [item.detail])
        .slice(0, 3)
        .map((error: string): string => error.slice(0, 2000));
  }
  return Object.keys(value).length > 0 ? value : undefined;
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
