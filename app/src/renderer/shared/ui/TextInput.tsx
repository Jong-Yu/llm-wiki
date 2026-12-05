import type { ComponentPropsWithRef, JSX } from 'react';
import styles from './FieldControl.module.scss';

export type TextInputProps = Omit<ComponentPropsWithRef<'input'>, 'children'>;

/** 한 줄 입력의 값·이벤트·ref를 네이티브 컨트롤에 전달합니다. */
export function TextInput({
  type = 'text',
  className,
  ...props
}: TextInputProps): JSX.Element {
  return (
    <input
      {...props}
      type={type}
      className={[styles.control, className].filter(Boolean).join(' ')}
    />
  );
}
