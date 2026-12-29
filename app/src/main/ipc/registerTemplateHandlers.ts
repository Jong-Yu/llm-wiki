import type { BrowserWindow } from 'electron';
import {
  TEMPLATES_CHANNELS,
  templateListRequestSchema,
  templateChooseFileSchema,
  templateDropFileSchema,
  templateReadRequestSchema,
  templateSaveRequestSchema,
  templateArchiveRequestSchema,
  templateOriginalRequestSchema,
  templatePrepareResultRequestSchema,
  templateDownloadResultRequestSchema,
  templateStarRequestSchema,
} from '@contracts/templates.contract';
import type { TemplateService } from '@main/backend/TemplateService';
import { createIpcRegistrar } from './registerIpcHandlers';

/** 허용된 앱 프레임에서만 파일 선택·고정판 생성 API를 호출합니다. */
export function registerTemplateHandlers(
  getWindow: () => BrowserWindow | null,
  rendererLocation: string,
  service: TemplateService,
): void {
  const { register } = createIpcRegistrar(getWindow, rendererLocation, {
    invalidRequest: '템플릿 요청을 확인해 주세요.',
    unexpected: {
      code: 'invalid_request',
      message: '템플릿 요청을 확인해 주세요. 입력 내용은 유지됩니다.',
    },
  });
  register(TEMPLATES_CHANNELS.list, 1, (value: unknown): Promise<unknown> =>
    service.list(templateListRequestSchema.parse(value)),
  );
  register(TEMPLATES_CHANNELS.read, 1, (value: unknown): Promise<unknown> =>
    service.read(templateReadRequestSchema.parse(value)),
  );
  register(
    TEMPLATES_CHANNELS.chooseFile,
    1,
    (value: unknown): Promise<unknown> =>
      service.chooseFile(
        templateChooseFileSchema.parse(value),
        getWindow() ?? undefined,
      ),
  );
  register(
    TEMPLATES_CHANNELS.dropFile,
    1,
    (value: unknown): Promise<unknown> => {
      const request = templateDropFileSchema.parse(value);
      const { filename, bytes, previousFileId, ...session } = request;
      return service.selectBytes(session, filename, bytes, previousFileId);
    },
  );
  register(TEMPLATES_CHANNELS.save, 1, (value: unknown): Promise<unknown> =>
    service.save(templateSaveRequestSchema.parse(value)),
  );
  register(TEMPLATES_CHANNELS.archive, 1, (value: unknown): Promise<unknown> =>
    service.archive(templateArchiveRequestSchema.parse(value)),
  );
  register(
    TEMPLATES_CHANNELS.downloadOriginal,
    1,
    (value: unknown): Promise<unknown> =>
      service.downloadOriginal(
        templateOriginalRequestSchema.parse(value),
        getWindow() ?? undefined,
      ),
  );
  register(
    TEMPLATES_CHANNELS.prepareResult,
    1,
    (value: unknown): Promise<unknown> =>
      service.prepareResult(templatePrepareResultRequestSchema.parse(value)),
  );
  register(
    TEMPLATES_CHANNELS.downloadResult,
    1,
    (value: unknown): Promise<unknown> =>
      service.downloadResult(
        templateDownloadResultRequestSchema.parse(value),
        getWindow() ?? undefined,
      ),
  );
  register(TEMPLATES_CHANNELS.star, 1, (value: unknown): Promise<unknown> =>
    service.star(templateStarRequestSchema.parse(value)),
  );
  register(
    TEMPLATES_CHANNELS.thumbnail,
    1,
    (value: unknown): Promise<unknown> =>
      service.thumbnail(templateOriginalRequestSchema.parse(value)),
  );
}
