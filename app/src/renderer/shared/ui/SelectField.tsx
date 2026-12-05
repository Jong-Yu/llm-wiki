import type { JSX } from 'react';
import { Field } from './Field';
import type { FieldControlProps, FieldPresentationProps } from './Field';
import { SelectInput } from './SelectInput';
import type { SelectInputProps } from './SelectInput';

export type SelectFieldProps = SelectInputProps & FieldPresentationProps;

/** option children과 네이티브 select의 선택·키보드 동작을 유지합니다. */
export function SelectField({
  label,
  description,
  error,
  id,
  required,
  'aria-describedby': describedBy,
  'aria-invalid': invalid,
  ...props
}: SelectFieldProps): JSX.Element {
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
        <SelectInput {...props} {...controlProps} required={required} />
      )}
    </Field>
  );
}
