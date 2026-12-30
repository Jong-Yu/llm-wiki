import type { Plugin } from 'vite';

type Fix = { module: string; from: string; to: string };

/** 한국어 Excel이 서식 문자열 없이 번호만 적는 날짜·시각 서식입니다(ECMA-376 18.8.30 ko-kr). */
const KOREAN_FORMATS: Record<number, string> = {
  27: 'yyyy"年" mm"月" dd"日"',
  28: 'mm-dd',
  29: 'mm-dd',
  30: 'mm-dd-yy',
  31: 'yyyy"년" mm"월" dd"일"',
  32: 'h"시" mm"분"',
  33: 'h"시" mm"분" ss"초"',
  34: 'yyyy-mm-dd',
  35: 'yyyy-mm-dd',
  36: 'yyyy"年" mm"月" dd"日"',
  50: 'yyyy"年" mm"月" dd"日"',
  51: 'mm-dd',
  52: 'yyyy-mm-dd',
  53: 'yyyy-mm-dd',
  54: 'mm-dd',
  55: 'yyyy-mm-dd',
  56: 'yyyy-mm-dd',
  57: 'yyyy"年" mm"月" dd"日"',
  58: 'mm-dd',
};

/** @silurus/ooxml 0.92.0이 한국 문서를 다르게 읽는 곳입니다. 새 판에서 고쳐지면 지웁니다. */
const fixes: Fix[] = [
  // h"시" mm"분"의 mm을 달로 읽어 6시 3분이 6시 12분으로 보이던 것을 막습니다.
  {
    module: 'chart-number-format-',
    from: 'j+=n[M++];M<n.length&&M++,P=!1}else if(t==="[")',
    to: 'j+=n[M++];M<n.length&&M++}else if(t==="[")',
  },
  // mm"분" ss"초"처럼 뒤에 초가 오면 분입니다. mmmm 같은 달 이름은 분이 아닙니다.
  {
    module: 'chart-number-format-',
    from: 'if(P||/^:s/i.test(t))',
    to: 'if(e<=2&&(P||/^:s/i.test(t)||/^"[^"]*"\\s*s/i.test(t)))',
  },
  {
    module: 'number-format-',
    from: '58:\'[$-411]ggge"年"m"月"d"日"\'}',
    to: `...${JSON.stringify(KOREAN_FORMATS)}}`,
  },
];

/** 문서 보기 도구의 알려진 오류를 묶을 때 고칩니다. 고칠 곳이 없으면 빌드를 멈춰 알립니다. */
export function officeViewerFixes(): Plugin {
  const applied = new Set<Fix>();
  return {
    name: 'wiki-office-viewer-fixes',
    transform(code: string, id: string): { code: string; map: null } | null {
      if (!id.includes('@silurus/ooxml/dist/')) return null;
      const name = id.slice(id.lastIndexOf('/') + 1);
      let result = code;
      for (const fix of fixes) {
        if (!name.startsWith(fix.module) || !result.includes(fix.from))
          continue;
        result = result.replace(fix.from, (): string => fix.to);
        applied.add(fix);
      }
      return result === code ? null : { code: result, map: null };
    },
    buildEnd(error?: Error): void {
      if (error || this.meta.watchMode) return;
      const missed = fixes.find((fix: Fix): boolean => !applied.has(fix));
      if (missed)
        this.error(`office viewer fix no longer applies: ${missed.from}`);
    },
  };
}
