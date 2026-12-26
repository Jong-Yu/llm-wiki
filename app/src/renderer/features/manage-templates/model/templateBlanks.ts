import type { TemplateDetail } from '@contracts/templates.contract';

/** 양식의 ‘[결재자]’ 같은 빈칸 하나입니다. 지침에 그 이름이 없으면 채우는 법이 빠진 것으로 봅니다. */
export type TemplateBlank = {
  instruction: string | null;
  name: string;
  placeholder: string;
  location: string | null;
  explained: boolean;
};

/** 미리보기와 빈칸 목록이 같은 자리표시를 인식합니다. */
export const PLACEHOLDER = /\[([^[\]\n]{1,40})\]|\{\{([^{}\n]{1,40})\}\}/g;

/**
 * 서버가 준 양식 글자 칸에서 대괄호와 이중 중괄호 자리를 골라 빈칸 목록을 만듭니다(시안 TP-07).
 * 같은 이름은 처음 나온 자리 하나로 합칩니다.
 */
export function templateBlanks(
  generation: TemplateDetail['generation'],
  instructions: string,
): TemplateBlank[] {
  const found = new Map<string, TemplateBlank>();
  const lines = instructions.split(/\r?\n/u);
  for (const field of generation.fields)
    for (const match of field.text.matchAll(PLACEHOLDER)) {
      const name = (match[1] ?? match[2]).trim();
      if (!name || found.has(name)) continue;
      // 다른 지침 속의 같은 단어보다 해당 빈칸으로 시작하는 줄을 먼저 찾습니다.
      const line =
        lines.find((value: string): boolean => {
          const first = value.trimStart().replace(/^[-*•]\s+/u, '');
          return first.startsWith(match[0]) || first.startsWith(name);
        }) ??
        lines.find((value: string): boolean => value.includes(match[0])) ??
        lines.find((value: string): boolean => value.includes(name));
      found.set(name, {
        instruction: line?.trim() ?? null,
        name,
        placeholder: match[0],
        location: field.location ?? null,
        explained: line !== undefined,
      });
    }
  return [...found.values()];
}

type TemplateField = TemplateDetail['generation']['fields'][number];

/** 반복 표시가 있는 Word 양식에서 서버가 돌려준 조건·반복 표 한 곳입니다. */
export type TemplateTag =
  | { kind: 'table'; name: string; columns: string[] }
  | { kind: 'choice'; name: string };

/**
 * 서버(core/modules/templates/tagged.py)가 붙인 위치 이름으로만 구별합니다.
 * 일반 양식의 칸이나 읽을 수 없는 머리글은 null이며 원래 글자를 그대로 보여 줍니다.
 */
export function templateTag(field: TemplateField): TemplateTag | null {
  const found = /^(반복 표|조건) · (.+)$/u.exec(field.location ?? '');
  const name = found?.[2];
  if (!name) return null;
  if (found[1] === '조건') return { kind: 'choice', name };
  const header = /^\| (.+) \|\n\|(?: --- \|)+$/u.exec(field.text)?.[1];
  return header ? { kind: 'table', name, columns: header.split(' | ') } : null;
}

/** 양식 순서대로 모은 조건과 반복 표입니다. */
export function templateTags(
  generation: TemplateDetail['generation'],
): TemplateTag[] {
  return generation.fields.flatMap((field: TemplateField): TemplateTag[] => {
    const tag = templateTag(field);
    return tag ? [tag] : [];
  });
}
