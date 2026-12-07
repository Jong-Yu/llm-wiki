import { z } from 'zod';

export const VOC_CHANNELS = {
  submit: 'voc:submit',
  capture: 'voc:capture',
} as const;

const screenshotId = z.string().regex(/^[a-f0-9]{32}$/);
/** 사용자가 끄지 않은 함께 보낼 정보입니다. 서버가 칸별로 따로 보관합니다. */
export const vocAttachmentsSchema = z.strictObject({
  app: z.string().min(1).max(200).optional(),
  screen: z.string().min(1).max(2400).optional(),
  errors: z.array(z.string().min(1).max(2000)).min(1).max(3).optional(),
  diagnostics: z.string().min(1).max(20000).optional(),
});

/** 서버의 JSON 수신 경계만 검사하고 입력한 보고 내용은 그대로 보존합니다. */
export const vocSubmitSchema = z.strictObject({
  connectionId: z.string().min(1).max(256),
  content: z
    .string()
    .max(8 * 1024 * 1024)
    .refine((value: string): boolean => value.trim().length > 0)
    .refine(
      (value: string): boolean =>
        new TextEncoder().encode(JSON.stringify({ content: value }))
          .byteLength <=
        2 * 1024 * 1024,
    ),
  attachments: vocAttachmentsSchema.optional(),
  /** 도움말 메뉴에서 찍어 둔 화면 사진입니다. 사진 바이트는 main에만 있습니다. */
  screenshotId: screenshotId.optional(),
});
export const vocReceiptSchema = z.object({
  report_id: z.string().regex(/^[a-f0-9]{32}$/),
  created_at: z.iso.datetime({ offset: true }),
  /** 옛 서버라 함께 보낼 정보·사진을 빼고 글만 보냈을 때 true입니다. */
  text_only: z.boolean().optional(),
});
const failure = z.object({
  ok: z.literal(false),
  error: z.object({
    code: z.string().min(1).max(128),
    message: z.string().max(4096),
    status: z.number().optional(),
    traceId: z.string().optional(),
  }),
});
export const vocSubmitResultSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), data: vocReceiptSchema }),
  failure,
]);
export const vocCaptureSchema = z.strictObject({});
export const vocCaptureResultSchema = z.discriminatedUnion('ok', [
  z.object({
    ok: z.literal(true),
    data: z.object({
      screenshotId,
      /** 보고 화면에 보일 작은 그림입니다. */
      previewDataUrl: z
        .string()
        .startsWith('data:image/png;base64,')
        .max(512 * 1024),
    }),
  }),
  failure,
]);
export type VocAttachments = z.infer<typeof vocAttachmentsSchema>;
export type VocSubmitRequest = z.infer<typeof vocSubmitSchema>;
export type VocSubmitResult = z.infer<typeof vocSubmitResultSchema>;
export type VocCaptureRequest = z.infer<typeof vocCaptureSchema>;
export type VocCaptureResult = z.infer<typeof vocCaptureResultSchema>;
export type VocBridge = {
  submit: (request: VocSubmitRequest) => Promise<VocSubmitResult>;
  /** 지금 앱 창을 찍어 main에 잠시 둡니다. 보낼지는 보고 화면에서 고릅니다. */
  capture: (request: VocCaptureRequest) => Promise<VocCaptureResult>;
};
