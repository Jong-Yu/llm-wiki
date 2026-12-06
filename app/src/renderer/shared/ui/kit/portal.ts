import { createContext, useContext } from 'react';

/**
 * 팝오버·메뉴·창을 테마가 적용된 앱 틀 안에 띄우도록 포털 대상을 넘깁니다.
 * 값이 없으면 Radix 기본값(document.body)을 씁니다.
 */
export const PortalContainerContext = createContext<HTMLElement | null>(null);

export function usePortalContainer(
  container?: HTMLElement | null,
): HTMLElement | undefined {
  const provided = useContext(PortalContainerContext);
  return container ?? provided ?? undefined;
}
