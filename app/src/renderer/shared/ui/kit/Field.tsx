import type { JSX, ReactNode } from 'react';
import { cn } from '../../lib/cn';
import { Label } from './Label';

export type FieldProps = {
  label?: ReactNode;
  htmlFor?: string;
  description?: ReactNode;
  /** 값이 있으면 도움말 대신 오류를 보여 줍니다. */
  error?: ReactNode;
  className?: string;
  children: ReactNode;
};

/** 입력칸 + 이름 + 도움말/오류를 한 묶음으로 */
export function Field({
  label,
  htmlFor,
  description,
  error,
  className,
  children,
}: FieldProps): JSX.Element {
  return (
    <div data-slot="field" className={cn('grid gap-2', className)}>
      {label ? <Label htmlFor={htmlFor}>{label}</Label> : null}
      {children}
      {error ? (
        <p data-slot="field-error" className="text-xs text-destructive">
          {error}
        </p>
      ) : description ? (
        <p
          data-slot="field-description"
          className="text-xs text-muted-foreground"
        >
          {description}
        </p>
      ) : null}
    </div>
  );
}
