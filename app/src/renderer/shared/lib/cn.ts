import { clsx } from 'clsx';
import type { ClassValue } from 'clsx';
import { extendTailwindMerge } from 'tailwind-merge';

// ui.css에서 좁힌 글자 눈금의 md를 글자 크기로 알려 색 class와 겹쳐 지워지지 않게 합니다.
const mergeClasses = extendTailwindMerge({
  extend: { theme: { text: ['md'] } },
});

/** 조건부 class를 합치고 같은 속성의 Tailwind class는 뒤의 값만 남깁니다. */
export function cn(...inputs: ClassValue[]): string {
  return mergeClasses(clsx(inputs));
}
