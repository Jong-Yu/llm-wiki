import type { BrowserWindow } from 'electron';
import {
  SOURCE_VISUAL_PREVIEW_CHANNELS,
  sourceVisualPreviewRequestSchema,
  sourceVisualPreviewReleaseSchema,
  sourceVisualPreviewResultSchema,
  sourceVisualPreviewReleaseResultSchema,
} from '@contracts/sourceVisualPreviews.contract';
import type {
  SourceVisualPreviewResult,
  SourceVisualPreviewReleaseResult,
} from '@contracts/sourceVisualPreviews.contract';
import type { SourceVisualPreviewService } from '@main/backend/SourceVisualPreviewService';
import { createIpcRegistrar } from './registerIpcHandlers';

/** 최상위 앱 창의 검증된 미리보기 요청만 현재 범위의 임시 파일에 접근합니다. */
export function registerSourceVisualPreviewHandlers(
  getWindow: () => BrowserWindow | null,
  rendererLocation: string,
  service: SourceVisualPreviewService,
): void {
  const { register } = createIpcRegistrar(getWindow, rendererLocation, {
    invalidRequest: '원본 미리보기 요청을 확인해 주세요.',
    unexpected: {
      code: 'source_preview_failed',
      message: '원본 미리보기를 표시하지 못했습니다.',
    },
  });
  register(
    SOURCE_VISUAL_PREVIEW_CHANNELS.read,
    1,
    async (value: unknown): Promise<SourceVisualPreviewResult> =>
      sourceVisualPreviewResultSchema.parse(
        await service.read(sourceVisualPreviewRequestSchema.parse(value)),
      ),
  );
  register(
    SOURCE_VISUAL_PREVIEW_CHANNELS.release,
    1,
    async (value: unknown): Promise<SourceVisualPreviewReleaseResult> =>
      sourceVisualPreviewReleaseResultSchema.parse(
        await service.release(
          sourceVisualPreviewReleaseSchema.parse(value).previewId,
        ),
      ),
  );
}
