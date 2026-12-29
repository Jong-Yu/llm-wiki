import type { FontDemand, FontResolver } from '@silurus/ooxml/pptx';
import boldUrl from 'pretendard/dist/web/static/woff2/Pretendard-Bold.woff2?url';
import regularUrl from 'pretendard/dist/web/static/woff2/Pretendard-Regular.woff2?url';

type FontFace = { family: string; data: ArrayBuffer; weight: string };

const KOREAN =
  /\p{Script=Hangul}|malgun|gulim|dotum|apple ?(?:sd ?)?gothic|nanum|pretendard|paperlogy|spoqa|noto sans (?:cjk )?kr/iu;
const SERIF = /바탕|명조|궁서|batang|myeongjo|gungsuh|serif/iu;
const BOLD = /bold|black|heavy|볼드/iu;
const SAMPLE = '가나다 한글 ABC 123';

/** 기본 글꼴 두 가지와 폭이 모두 같으면 이 PC에 없는 글꼴로 봅니다. */
function isInstalled(family: string): boolean {
  const context = new OffscreenCanvas(1, 1).getContext('2d');
  if (!context) return false;
  const width = (font: string): number => {
    context.font = `40px ${font}`;
    return context.measureText(SAMPLE).width;
  };
  return ['monospace', 'serif'].some(
    (base: string): boolean =>
      width(`${JSON.stringify(family)}, ${base}`) !== width(base),
  );
}

/**
 * 이 PC에 없는 한글 고딕 글꼴만 앱의 Pretendard로 대신합니다.
 * 얇은 글꼴도 보통 굵기로 그려 작은 화면에서 읽히게 하고, 이름이 굵은 글꼴은 굵게 유지합니다.
 */
export const koreanFonts: FontResolver = async (
  demand: FontDemand,
): Promise<Awaited<ReturnType<FontResolver>>> => {
  const missing = demand.authoredFamilies.filter(
    (family: string): boolean =>
      KOREAN.test(family) && !SERIF.test(family) && !isInstalled(family),
  );
  if (!missing.length) return [];
  const [regular, bold] = await Promise.all(
    [regularUrl, boldUrl].map(async (url: string): Promise<ArrayBuffer> =>
      (await fetch(url)).arrayBuffer(),
    ),
  );
  return missing.flatMap((family: string): FontFace[] => [
    { family, data: BOLD.test(family) ? bold : regular, weight: '400' },
    { family, data: bold, weight: '700' },
  ]);
};
