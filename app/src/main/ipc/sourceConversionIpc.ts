import type { RecoveryService } from '@main/backend/RecoveryService';
import { app } from 'electron';
import type { BrowserWindow } from 'electron';
import { join } from 'node:path';
import {
  SOURCE_CONVERSION_CHANNELS,
  sourceConversionStartSchema,
  sourceConversionReadSchema,
  sourceConversionCancelSchema,
  parseSourceConversionResult,
} from '@contracts/sourceConversion.contract';
import type { SourceConversionResult } from '@contracts/sourceConversion.contract';
import { SourceConversionService } from '@main/backend/SourceConversionService';
import type { ConnectionService } from '@main/backend/ConnectionService';
import { createIpcRegistrar } from './registerIpcHandlers';

/** 서비스 응답도 화면으로 보내기 전에 계약과 대조합니다. */
async function checked(
  result: Promise<SourceConversionResult>,
): Promise<SourceConversionResult> {
  return parseSourceConversionResult(await result);
}

/** 기존 연결 인스턴스와 허용 창을 재사용하며 셸/파일 경로 입력을 열지 않습니다. */
export function registerSourceConversionHandlers(
  connection: ConnectionService,
  getWindow: () => BrowserWindow | null,
  rendererLocation: string,
  recovery?: RecoveryService,
  providedService?: SourceConversionService,
): () => Promise<void> {
  const service =
    providedService ??
    new SourceConversionService(
      connection,
      {
        workRoot: join(app.getPath('userData'), 'source-conversions'),
      },
      recovery,
    );
  const { register } = createIpcRegistrar(getWindow, rendererLocation, {
    invalidRequest: '변환 요청 입력을 확인해 주세요.',
    unexpected: {
      code: 'conversion_unavailable',
      message: '변환 상태를 확인할 수 없습니다. 상태를 다시 조회해 주세요.',
    },
  });
  register(
    SOURCE_CONVERSION_CHANNELS.start,
    1,
    (value: unknown): Promise<SourceConversionResult> =>
      checked(service.start(sourceConversionStartSchema.parse(value))),
  );
  register(
    SOURCE_CONVERSION_CHANNELS.read,
    1,
    (value: unknown): Promise<SourceConversionResult> =>
      checked(service.read(sourceConversionReadSchema.parse(value))),
  );
  register(
    SOURCE_CONVERSION_CHANNELS.cancel,
    1,
    (value: unknown): Promise<SourceConversionResult> =>
      checked(service.cancel(sourceConversionCancelSchema.parse(value))),
  );
  return (): Promise<void> => service.stop();
}
