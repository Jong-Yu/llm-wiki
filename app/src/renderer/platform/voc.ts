import type {
  VocSubmitRequest,
  VocSubmitResult,
} from '@contracts/voc.contract';

/**
 * 지금 앱 창을 찍어 둡니다. 찍지 못하거나 이 환경에서 지원하지 않으면 null입니다.
 * 사진은 main에만 남고, 보고 화면에서 사용자가 켤 때만 보냅니다.
 */
export async function captureScreen(): Promise<{
  screenshotId: string;
  previewDataUrl: string;
} | null> {
  try {
    const result = await window.wiki?.voc?.capture?.({});
    return result?.ok ? result.data : null;
  } catch {
    return null;
  }
}

/** 오류 보고 전송만 공개하고 인증 정보는 main에 둡니다. */
export async function submitErrorReport(
  request: VocSubmitRequest,
): Promise<VocSubmitResult> {
  if (!window.wiki?.voc)
    throw new Error('오류 보고를 지원하는 최신 앱에서 실행해 주세요.');
  return window.wiki.voc.submit(request);
}
