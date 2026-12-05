import type { JSX, ReactNode } from 'react';

type PropertyItemProps = {
  label: ReactNode;
  children: ReactNode;
  valueClassName?: string;
};

/** 속성 이름과 값을 목록의 연속된 용어·설명 쌍으로 표시합니다. */
export function PropertyItem({
  label,
  children,
  valueClassName,
}: PropertyItemProps): JSX.Element {
  return (
    <>
      <dt>{label}</dt>
      <dd className={valueClassName}>{children}</dd>
    </>
  );
}
