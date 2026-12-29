import { z } from 'zod';
import type {
  KnowledgeJson,
  KnowledgeValue,
} from '@contracts/knowledge.contract';
import type { CorrectionBasis } from './ontologyMap.types';
import { displayValue, valueObject } from './buildOntologyGraph';

export const ontologyCorrectionSchema = z.object({
  subject: z.string(),
  object: z.string(),
  label: z
    .string()
    .trim()
    .min(1, '관계 또는 속성 이름을 입력해 주세요.')
    .max(4096),
  value: z.string().max(4096),
  condition: z.string().max(4096),
  // 화면에 칸이 없으므로 비어도 막지 않고 저장할 때 ‘근거 정정’으로 채웁니다.
  reason: z.string().trim().max(1000),
});
export type OntologyCorrectionValues = z.infer<typeof ontologyCorrectionSchema>;

/** 원문의 start~end 줄(1부터)을 줄 바꿈까지 그대로 잘라 서버가 같은 글을 찾게 합니다. */
export function sourceSlice(body: string, start: number, end: number): string {
  return body
    .split('\n')
    .slice(start - 1, end)
    .join('\n')
    .replace(/\r$/, '');
}

/** 저장된 근거의 시작·끝 줄(1부터)을 읽습니다. 없으면 강조하지 않습니다. */
export function evidenceRange(basis: CorrectionBasis): [number, number] | null {
  const evidence = valueObject(basis.assertion.value.evidence);
  const start = evidence?.start_line;
  const end = evidence?.end_line ?? start;
  return typeof start === 'number' && typeof end === 'number'
    ? [start, end]
    : null;
}

/** 처음 읽은 유효값에서만 초안을 만들고 새 판본으로 자동 교체하지 않습니다. */
export function correctionDefaults(
  basis: CorrectionBasis,
): OntologyCorrectionValues {
  const value = basis.assertion.value;
  const condition = valueObject(value.qualifiers)?.condition;
  // 지도에 표시한 번역 대신 원래 관계·속성 이름을 편집합니다.
  const label =
    basis.assertion.collection === 'attributes'
      ? value.property
      : value.predicate;
  return {
    subject: typeof value.subject === 'string' ? value.subject : '',
    object: typeof value.object === 'string' ? value.object : '',
    label: typeof label === 'string' ? label : '',
    value: displayValue(value.value),
    condition: typeof condition === 'string' ? condition : '',
    // 수정 이유 칸은 두지 않고 정해진 이유로 저장합니다(12-17 사용자 결정, 시안 OD-03).
    reason: '근거 정정',
  };
}

/** 서버 입력 형식으로 인용 위치만 변환하며 모든 의미·맥락 필드를 보존합니다. */
function toAssertionInput(value: KnowledgeJson): KnowledgeJson {
  if (Array.isArray(value))
    return value.map((item: KnowledgeJson): KnowledgeJson =>
      toAssertionInput(item),
    );
  if (value === null || typeof value !== 'object') return value;
  const result: KnowledgeValue = {};
  for (const [key, item] of Object.entries(value)) {
    if (key === 'status') continue;
    const evidence = key === 'evidence' ? valueObject(item) : null;
    result[key] =
      evidence && typeof evidence.quote === 'string'
        ? evidence.quote
        : toAssertionInput(item);
  }
  return result;
}

/** 사용자가 편집한 필드만 바꾸며 방향·단위·극성·양태·출처·관점을 유지합니다. */
export function buildCorrection(
  basis: CorrectionBasis,
  values: OntologyCorrectionValues,
  /** 원문 줄을 눌러 바꾼 근거 인용입니다. 서버가 원문에서 다시 찾아 줄을 정합니다. */
  evidence?: string,
): KnowledgeValue {
  const result = valueObject(toAssertionInput(basis.assertion.value));
  if (!result) throw new Error('수정 기준을 확인할 수 없습니다.');
  if (evidence !== undefined) {
    if (!evidence.trim()) throw new Error('근거가 되는 원문 줄을 골라 주세요.');
    result.evidence = evidence;
  }
  for (const field of ['subject', 'object'] as const) {
    if (typeof result[field] !== 'string') continue;
    if (
      !basis.assertion.knowledge.machineGraph.entities.some(
        (
          entity: (typeof basis.assertion.knowledge.machineGraph.entities)[number],
        ): boolean => entity.id === values[field],
      )
    )
      throw new Error('현재 원문 그래프의 개념을 선택해 주세요.');
    result[field] = values[field];
  }
  if (basis.assertion.collection === 'attributes') {
    result.property = values.label;
    if (typeof result.value === 'number') {
      const number = Number(values.value);
      if (!values.value.trim() || !Number.isFinite(number))
        throw new Error('속성 값에는 올바른 숫자를 입력해 주세요.');
      result.value = number;
    } else if (typeof result.value === 'string') result.value = values.value;
  } else result.predicate = values.label;
  const qualifiers = valueObject(result.qualifiers);
  if (qualifiers)
    result.qualifiers = {
      ...qualifiers,
      condition: values.condition.trim() || null,
    };
  return result;
}
