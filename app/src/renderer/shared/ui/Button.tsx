import type { JSX, ComponentPropsWithRef } from 'react';
import { Button as KitButton } from './kit/Button';

export type ButtonProps = ComponentPropsWithRef<'button'> & {
  variant?: 'primary' | 'secondary' | 'surface' | 'ghost';
  size?: 'default' | 'small';
};

// 옛 단추 이름을 시안 공통 단추(kit)의 변형으로 옮깁니다. 주=주황 채움, 보조·표면=테두리 단추.
const VARIANT = {
  primary: 'default',
  secondary: 'outline',
  surface: 'outline',
  ghost: 'ghost',
} as const;

/** 표시와 네이티브 버튼 동작만 맡습니다. 폼 제출은 type="submit"으로 명시합니다. */
export function Button({
  type = 'button',
  variant = 'primary',
  size = 'default',
  ...props
}: ButtonProps): JSX.Element {
  return (
    <KitButton
      {...props}
      type={type}
      variant={VARIANT[variant]}
      size={size === 'small' ? 'sm' : 'default'}
    />
  );
}
