import { randomUUID } from 'node:crypto';
import type { BrowserWindow } from 'electron';
import {
  VOC_CHANNELS,
  vocCaptureResultSchema,
  vocCaptureSchema,
  vocSubmitSchema,
  vocSubmitResultSchema,
} from '@contracts/voc.contract';
import type {
  VocBridge,
  VocCaptureResult,
  VocSubmitRequest,
  VocSubmitResult,
} from '@contracts/voc.contract';
import type { ConnectionService } from '@main/backend/ConnectionService';
import { createIpcRegistrar } from './registerIpcHandlers';
import type { IpcContracts } from './registerIpcHandlers';

const contracts = {
  submit: {
    channel: VOC_CHANNELS.submit,
    request: vocSubmitSchema,
    result: vocSubmitResultSchema,
  },
  capture: {
    channel: VOC_CHANNELS.capture,
    request: vocCaptureSchema,
    result: vocCaptureResultSchema,
  },
} satisfies IpcContracts<VocBridge, typeof VOC_CHANNELS>;
const MAX_SCREENSHOT_BYTES = 4 * 1024 * 1024;
const KEEP_MS = 30 * 60 * 1000;
type Shot = { id: string; png: Uint8Array; at: number };

/** 허용된 앱 창의 보고만 현재 로그인 연결에 전달합니다. 화면 사진은 가장 최근 한 장만 잠시 둡니다. */
export function registerVocHandlers(
  getWindow: () => BrowserWindow | null,
  rendererLocation: string,
  service: Pick<ConnectionService, 'submitVoc'>,
): void {
  const { validated } = createIpcRegistrar(getWindow, rendererLocation, {
    invalidRequest: '보고 내용을 확인해 주세요.',
    unexpected: {
      code: 'voc_unavailable',
      message: '보고 결과를 확인하지 못했습니다. 입력한 내용은 유지됩니다.',
    },
  });
  let shot: Shot | null = null;
  validated(contracts.capture, async (): Promise<VocCaptureResult> => {
    const window = getWindow();
    if (!window || window.isDestroyed())
      return {
        ok: false,
        error: { code: 'capture_failed', message: '화면을 찍지 못했습니다.' },
      };
    const image = await window.webContents.capturePage();
    let png: Buffer = Buffer.alloc(0);
    // 4 MiB 안에 들도록 너비를 줄여 가며 담습니다.
    for (const width of [1600, 1200, 900]) {
      const size = image.getSize();
      png =
        size.width > width ? image.resize({ width }).toPNG() : image.toPNG();
      if (png.byteLength <= MAX_SCREENSHOT_BYTES) break;
    }
    if (image.isEmpty() || png.byteLength > MAX_SCREENSHOT_BYTES)
      return {
        ok: false,
        error: { code: 'capture_failed', message: '화면을 찍지 못했습니다.' },
      };
    shot = {
      id: randomUUID().replaceAll('-', ''),
      png: Uint8Array.from(png),
      at: Date.now(),
    };
    const preview = image.resize({ width: 320 }).toPNG();
    return {
      ok: true,
      data: {
        screenshotId: shot.id,
        previewDataUrl: `data:image/png;base64,${preview.toString('base64')}`,
      },
    };
  });
  validated(
    contracts.submit,
    async (request: VocSubmitRequest): Promise<VocSubmitResult> => {
      let png: Uint8Array | undefined;
      if (request.screenshotId) {
        if (
          !shot ||
          shot.id !== request.screenshotId ||
          Date.now() - shot.at > KEEP_MS
        )
          return {
            ok: false,
            error: {
              code: 'screenshot_expired',
              message:
                '찍어 둔 화면 사진이 없어졌습니다. 화면 사진을 끄고 보내거나, 문제 화면에서 다시 오류 보고를 열어 주세요.',
            },
          };
        png = shot.png;
      }
      const result = await service.submitVoc(request, png);
      if (result.ok && request.screenshotId) shot = null;
      return result;
    },
  );
}
