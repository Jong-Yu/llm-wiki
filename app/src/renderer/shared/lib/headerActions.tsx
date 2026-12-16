import { createContext, useContext } from 'react';
import type { JSX, ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useWorkspaceActivity } from './workspaceActivity';

// undefined: 앱 Header가 없는 곳(단독 표시)이라 버튼을 제자리에 그립니다. null: Header 자리가 아직 준비 중입니다.
const HeaderActionsContext = createContext<HTMLElement | null | undefined>(
  undefined,
);
// 앱 Header 왼쪽(돌아가기 · 제목) 자리입니다. 덧씌운 작업 화면이 위치 경로 대신 자기 제목을 놓습니다.
const HeaderTitleContext = createContext<HTMLElement | null | undefined>(
  undefined,
);
type HeaderActionsProviderProps = {
  node: HTMLElement | null;
  titleNode?: HTMLElement | null;
  children: ReactNode;
};
type HeaderActionsProps = { children: ReactNode };

/** 앱 Header의 오른쪽 버튼 자리를 화면들에 전달합니다. */
export function HeaderActionsProvider({
  node,
  titleNode,
  children,
}: HeaderActionsProviderProps): JSX.Element {
  return (
    <HeaderActionsContext value={node}>
      <HeaderTitleContext value={titleNode}>{children}</HeaderTitleContext>
    </HeaderActionsContext>
  );
}

/** 앱 Header 왼쪽 자리가 있는지 알려 줍니다. 없으면 화면이 제목을 제자리에 그립니다. */
export function useHeaderTitleSlot(): boolean {
  return useContext(HeaderTitleContext) !== undefined;
}

/**
 * 시안 PageHeader ‘← 돌아갈 곳 | 제목’을 앱 Header 왼쪽에 놓습니다. 이 자리가 차 있으면
 * Header는 위치 경로와 뒤로 단추를 숨깁니다. 보이는 활성 화면에서만 그립니다.
 */
export function HeaderTitle({
  children,
}: HeaderActionsProps): JSX.Element | null {
  const node = useContext(HeaderTitleContext);
  const active = useWorkspaceActivity();
  if (node === undefined) return <>{children}</>;
  return node && active ? createPortal(children, node) : null;
}

/**
 * 화면의 주 행동(최대 3개)을 Header 오른쪽에 놓습니다.
 * 보관만 되고 보이지 않는 화면의 버튼이 Header에 남지 않도록 활성 화면에서만 그립니다.
 */
export function HeaderActions({
  children,
}: HeaderActionsProps): JSX.Element | null {
  const node = useContext(HeaderActionsContext);
  const active = useWorkspaceActivity();
  if (node === undefined) return <>{children}</>;
  return node && active ? createPortal(children, node) : null;
}
