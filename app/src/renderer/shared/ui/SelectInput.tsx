import type { ComponentPropsWithRef, JSX } from 'react';
import styles from './FieldControl.module.scss';

export type SelectInputProps = ComponentPropsWithRef<'select'>;

/** 네이티브 선택 상자를 필드와 목록 도구줄에서 같은 모양으로 사용합니다. */
export function SelectInput({
  className,
  ...props
}: SelectInputProps): JSX.Element {
  return (
    <select
      {...props}
      className={[styles.select, className].filter(Boolean).join(' ')}
    />
  );
}
