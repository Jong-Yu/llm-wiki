import { requestServer, sendWhenFree } from './serverFetch';
import { z } from 'zod';
import { apiFailure, readApiJsonBody } from './readApi';
import type { ApiFailure, ReadApiResult } from './readApi';

const metadataSchema = z.object({
  error: z.object({ code: z.string().regex(/^[a-z0-9_]{1,128}$/) }),
  meta: z.object({ trace_id: z.string().regex(/^[a-f0-9]{32}$/) }),
});

type Rejection = readonly [code: string, message: string];
const VERSION_CONFLICT: Rejection = [
  'conflict',
  '다른 원본 판본이 먼저 등록됐습니다. 판본 목록을 새로 조회한 뒤 변경 내용을 다시 확인해 주세요.',
];
const REJECTIONS: Record<number, Rejection> = {
  401: ['unauthorized', '개인 토큰이 올바르지 않거나 만료되었습니다.'],
  403: ['forbidden', '이 작업 공간에 원본을 등록할 권한이 없습니다.'],
  409: [
    'request_conflict',
    '같은 등록 요청의 내용이 다릅니다. 기존 등록 상태를 확인해 주세요.',
  ],
  413: ['source_limit', '원본 크기 또는 서버 보관 한도를 초과했습니다.'],
  415: [
    'unsupported_source',
    '지원되는 문서·이미지 형식과 실제 파일 내용이 일치하는지 확인해 주세요.',
  ],
  422: ['invalid_source', '원본 제목·형식·UTF-8 내용을 확인해 주세요.'],
};

/** 저장 완료를 확인할 수 없는 요청은 재등록 대신 같은 영수증을 조회하게 합니다. */
export function registrationUnknown(traceId?: string): ApiFailure {
  return apiFailure(
    'outcome_unknown',
    '등록 결과를 확인하지 못했습니다. 다시 등록하지 말고 등록 상태를 확인해 주세요.',
    undefined,
    traceId,
  );
}

/** 저장소가 바빠 아무것도 저장하지 않은 응답인지 봅니다. */
function storageBusy(status: number, value: unknown): boolean {
  const parsed = metadataSchema.safeParse(value);
  return (
    status === 503 &&
    parsed.success &&
    parsed.data.error.code === 'storage_busy'
  );
}

/** main이 정한 주소로 전송하며 전송 오류/5xx는 성공 여부 미확인으로 보존합니다. */
export async function writeSourceApi(
  url: string,
  token: string,
  body: FormData | string,
  controller: AbortController,
): Promise<ReadApiResult> {
  const send = async (): Promise<{ response: Response; value: unknown }> => {
    const response = await requestServer(url, {
      method: 'POST',
      token,
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(60_000)]),
      body,
    });
    return { response, value: await readApiJsonBody(response) };
  };
  try {
    const { response, value } = await sendWhenFree(
      send,
      (sent: { response: Response; value: unknown }): boolean =>
        storageBusy(sent.response.status, sent.value),
      controller.signal,
    );
    if ([200, 201, 202].includes(response.status)) return { ok: true, value };
    const parsed = metadataSchema.safeParse(value);
    const traceId = parsed.success ? parsed.data.meta.trace_id : undefined;
    if (response.status >= 500) return registrationUnknown(traceId);
    const code = parsed.success ? parsed.data.error.code : null;
    // 판본 충돌과 같은 요청 번호의 내용 충돌은 다음 행동이 다릅니다.
    const [failureCode, message] =
      response.status === 409 && code === 'conflict'
        ? VERSION_CONFLICT
        : (REJECTIONS[response.status] ?? [
            'registration_rejected',
            '서버에서 원본 등록을 거부했습니다.',
          ]);
    return apiFailure(failureCode, message, response.status, traceId);
  } catch {
    return registrationUnknown();
  }
}
