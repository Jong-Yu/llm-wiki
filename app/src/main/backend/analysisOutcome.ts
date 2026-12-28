import { z } from 'zod';
import {
  analysisInputLimitCodeSchema,
  analysisInputLimitMessage,
} from '@contracts/analysis.contract';
import type { AnalysisLocal } from '@contracts/analysis.contract';
import { isAiRuntimePreparationFailure } from '@contracts/runtime.contract';

const failureSchema = z.object({
  ok: z.literal(false),
  error: z.object({ code: z.string() }),
});

/** 같은 안내를 쓰는 실행기 오류 코드를 한 줄로 묶습니다. */
const failureGroups: readonly (readonly [readonly string[], string])[] = [
  [
    ['segmented_review_incomplete'],
    '일부 내용의 관계를 확인하지 못해 분석을 마치지 못했습니다. 저장한 Wiki 본문은 보존했습니다. 분석을 다시 시작하면 확인되지 않은 결과를 새로 검토합니다.',
  ],
  [
    [
      'segmented_source_limit',
      'segmented_context_limit',
      'segmented_diagnostic_limit',
      'segmented_artifact_limit',
    ],
    '문서를 나누어 처리했지만 전체 입력이나 결과가 현재 분석 한도를 넘었습니다. 저장한 본문과 처리 기록은 보존했습니다. 원본과 함께 선택한 참고 문서의 범위를 확인해 주세요.',
  ],
  [
    ['segmented_semantic_check_unavailable'],
    '큰 문서의 구간 분석에서는 별도 의미 검사 옵션을 아직 지원하지 않습니다. 본문은 보존했으며 분석 설정을 확인해야 합니다.',
  ],
  [
    ['segmented_retry_limit'],
    '같은 문서의 분석 재시도 한도에 도달했습니다. 본문과 이전 처리 기록은 보존했습니다. 원본과 분석 결과를 확인해 주세요.',
  ],
  [
    ['ai_cli_not_found', 'ai_cli_unavailable', 'ai_preflight_failed'],
    '선택한 개인 AI CLI를 찾거나 실행할 수 없습니다. 설치 경로와 로그인 상태를 확인해 주세요.',
  ],
  [
    [
      'analysis_job_changed',
      'job_conflict',
      'analysis_basis_changed',
      'input_basis_changed',
      'plan_context_changed',
      'plan_profile_changed',
      'analysis_saved_output_changed',
    ],
    '작업·입력 기준이 변경되어 실행을 멈췄습니다. 저장 결과를 보존했으며 최신 기준을 다시 확인해야 합니다.',
  ],
  [
    ['analysis_result_unconfirmed', 'analysis_resume_unconfirmed'],
    '이전 단계의 저장 영수증을 확정할 수 없어 실행을 멈췄습니다. 결과를 먼저 확인해 주세요.',
  ],
  [
    ['ai_rate_limited'],
    'AI 사용 한도에 도달해 멈췄습니다. 끝난 부분은 보관했습니다. 사용량이 회복된 뒤 다시 시작하면 이어서 진행합니다.',
  ],
  [
    ['ai_timeout'],
    '개인 AI 응답 시간이 초과되었습니다. 서버에 먼저 저장된 결과를 확인해 주세요.',
  ],
  [
    ['ai_login_or_execution_failed', 'ai_cli_incompatible'],
    '선택한 개인 AI의 로그인 또는 실행 준비를 확인해 주세요. 저장된 결과는 서버 조회로 확인할 수 있습니다.',
  ],
];
const failureMessages = new Map<string, string>(
  failureGroups.flatMap(
    ([codes, message]: readonly [readonly string[], string]): [
      string,
      string,
    ][] => codes.map((code: string): [string, string] => [code, message]),
  ),
);

/** 분석 실행기의 종료 코드와 오류 코드를 화면 안내로 바꿉니다. 원격 오류 문구나 로컬 경로는 공개하지 않습니다. */
export function analysisOutcome(
  exitCode: number | null,
  stderr: string,
): Pick<AnalysisLocal, 'message' | 'failureCode'> {
  const fallback =
    exitCode === 0
      ? '로컬 실행이 끝났습니다. 서버 저장 결과를 확인해 주세요.'
      : '로컬 분석이 중단되었습니다. 이미 저장된 결과와 실패 단계를 확인해 주세요.';
  let code: string;
  try {
    code = failureSchema.parse(JSON.parse(stderr)).error.code;
  } catch {
    // 오류 코드를 남기지 않고 끝난 실행은 종료 코드만으로 안내합니다.
    return { message: fallback };
  }
  const inputLimit = analysisInputLimitCodeSchema.safeParse(code);
  if (inputLimit.success)
    return { message: analysisInputLimitMessage, failureCode: inputLimit.data };
  if (isAiRuntimePreparationFailure(code))
    return {
      message:
        '개인 AI CLI 설치·로그인 문제가 아니라 이 PC에서 실행을 준비하는 단계(프로세스·작업 폴더 보호)에서 멈췄습니다. 이미 저장된 결과와 실패 단계를 확인해 주세요.',
    };
  return { message: failureMessages.get(code) ?? fallback };
}
