import type { TemplateDetail } from '@contracts/templates.contract';

/** 양식의 ‘[결재자]’ 같은 빈칸 하나입니다. 지침에 그 이름이 없으면 채우는 법이 빠진 것으로 봅니다. */
export type TemplateBlank = {
  name: string;
  location: string | null;
  explained: boolean;
};

/**
 * 서버가 준 양식 글자 칸에서 [대괄호] 자리만 골라 빈칸 목록을 만듭니다(시안 TP-07).
 * 같은 이름은 처음 나온 자리 하나로 합칩니다.
 */
export function templateBlanks(
  generation: TemplateDetail['generation'],
  instructions: string,
): TemplateBlank[] {
  const found = new Map<string, TemplateBlank>();
  for (const field of generation.fields)
    for (const match of field.text.matchAll(/\[([^[\]\n]{1,40})\]/g)) {
      const name = match[1].trim();
      if (!name || found.has(name)) continue;
      found.set(name, {
        name,
        location: field.location ?? null,
        explained: instructions.includes(name),
      });
    }
  return [...found.values()];
}
