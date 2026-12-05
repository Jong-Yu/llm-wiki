import type { JSX } from 'react';
import { Field } from './Field';
import type { FieldControlProps, FieldPresentationProps } from './Field';
import { TextInput } from './TextInput';
import type { TextInputProps } from './TextInput';

export type TextFieldProps = TextInputProps & FieldPresentationProps;

/** 네이티브 input의 값·이벤트·ref를 유지하는 한 줄 입력입니다. */
export function TextField({
  label,
  description,
  error,
  id,
  required,
  'aria-describedby': describedBy,
  'aria-invalid': invalid,
  ...props
}: TextFieldProps): JSX.Element {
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
      {(controlProps: FieldControlProps): JSX.Element => (
        <TextInput {...props} {...controlProps} required={required} />
      )}
    </Field>
  );
}
