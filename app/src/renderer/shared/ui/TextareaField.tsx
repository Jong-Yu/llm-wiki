import type { ComponentPropsWithRef, JSX } from 'react';
import { Field } from './Field';
import type { FieldControlProps, FieldPresentationProps } from './Field';
import styles from './FieldControl.module.scss';

export type TextareaFieldProps = ComponentPropsWithRef<'textarea'> &
  FieldPresentationProps;

/** 여러 줄 입력과 라벨·도움말·오류를 연결하고 네이티브 값·이벤트·ref를 보존합니다. */
export function TextareaField({
  label,
  description,
  error,
  id,
  required,
  className,
  'aria-describedby': describedBy,
  'aria-invalid': invalid,
  ...props
}: TextareaFieldProps): JSX.Element {
  return (
    <Field
      id={id}
      label={label}
      description={description}
      error={error}
      required={required}
      aria-describedby={describedBy}
      aria-invalid={invalid}
    >
      {(control: FieldControlProps): JSX.Element => (
        <textarea
          {...props}
          {...control}
          required={required}
          className={[styles.textarea, className].filter(Boolean).join(' ')}
        />
      )}
    </Field>
  );
}
