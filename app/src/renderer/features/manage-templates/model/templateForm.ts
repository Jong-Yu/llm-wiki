import { z } from 'zod';
import type { TemplateMetadata } from '@contracts/templates.contract';

export const MAX_NAME = 200;
export const MAX_INSTRUCTIONS = 12_000;
export const MAX_EXAMPLES = 8;
export const MAX_EXAMPLE = 200;

export const templateFormSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, '템플릿 이름을 입력해 주세요.')
    .max(MAX_NAME, '200자 이내로 입력해 주세요.'),
  filename: z.string().min(1, '양식 파일을 선택해 주세요.'),
  instructions: z
    .string()
    .max(MAX_INSTRUCTIONS, '지침은 12,000자 이내로 입력해 주세요.'),
  // 갤러리 상세의 ‘이렇게 물어보세요’. 빈 줄은 저장할 때 뺍니다.
  examples: z
    .array(
      z.object({
        text: z
          .string()
          .trim()
          .max(MAX_EXAMPLE, '예시 질문은 200자 이내로 입력해 주세요.')
          .refine(
            (value: string): boolean => !/[\r\n]/.test(value),
            '예시 질문은 한 줄씩 입력해 주세요.',
          ),
      }),
    )
    .max(MAX_EXAMPLES, '예시 질문은 8개까지 넣을 수 있습니다.'),
});
export type TemplateFormValues = z.infer<typeof templateFormSchema>;

/** 등록은 빈 입력, 편집은 읽은 판본의 이름·파일·지침·예시 질문으로 시작합니다. */
export function templateFormValues(
  template?: TemplateMetadata,
): TemplateFormValues {
  return template
    ? {
        name: template.name,
        filename: template.filename,
        instructions: template.instructions,
        examples: template.exampleQuestions.map(
          (text: string): { text: string } => ({ text }),
        ),
      }
    : { name: '', filename: '', instructions: '', examples: [] };
}

/** 저장할 예시 질문: 앞뒤 공백을 지우고 빈 줄과 같은 질문은 뺍니다. */
export function exampleQuestions(values: TemplateFormValues): string[] {
  return [
    ...new Set(
      values.examples
        .map((item: { text: string }): string => item.text.trim())
        .filter(Boolean),
    ),
  ];
}

/** 최신 판본에 사용자가 기준에서 바꾼 항목만 얹습니다. 질문 목록은 삭제·순서 변경까지 초안대로 둡니다. */
export function mergeLatest(
  draft: TemplateFormValues,
  basis: TemplateMetadata | undefined,
  latest: TemplateMetadata,
  filename: string | undefined,
): TemplateFormValues {
  const current = templateFormValues(latest);
  const examplesChanged =
    JSON.stringify(exampleQuestions(draft)) !==
    JSON.stringify(basis?.exampleQuestions);
  return {
    name: draft.name === basis?.name ? current.name : draft.name,
    filename: filename ?? current.filename,
    instructions:
      draft.instructions === basis?.instructions
        ? current.instructions
        : draft.instructions,
    examples: examplesChanged ? draft.examples : current.examples,
  };
}
