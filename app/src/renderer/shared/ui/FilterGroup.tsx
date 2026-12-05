import type { JSX, ReactNode } from 'react';
import { Button } from './Button';
import styles from './FilterGroup.module.scss';

export type FilterOption<Value extends string> = {
  value: Value;
  label: string;
  count?: number | null;
};

export type FilterGroupProps<Value extends string> = {
  label: string;
  options: readonly FilterOption<Value>[];
  value: Value;
  onValueChange: (value: Value) => void;
  size?: 'default' | 'small';
  disabled?: boolean;
  className?: string;
  children?: ReactNode;
};

/** 같은 목록에 적용할 조건 하나를 선택하며, 건수가 아직 없으면 자리를 유지합니다. */
export function FilterGroup<Value extends string>({
  label,
  options,
  value,
  onValueChange,
  size = 'default',
  disabled,
  className,
  children,
}: FilterGroupProps<Value>): JSX.Element {
  return (
    <div
      className={[styles.group, className].filter(Boolean).join(' ')}
      role="group"
      aria-label={label}
      data-size={size}
    >
      {options.map((option: FilterOption<Value>): JSX.Element => (
        <Button
          key={option.value}
          className={styles.option}
          variant="surface"
          size={size}
          aria-pressed={value === option.value}
          disabled={disabled}
          onClick={(): void => {
            if (option.value !== value) onValueChange(option.value);
          }}
        >
          {option.label}
          {option.count !== undefined && (
            <span
              className={styles.count}
              aria-label={
                option.count === null ? '개수 확인 중' : `${option.count}개`
              }
            >
              {option.count ?? '—'}
            </span>
          )}
        </Button>
      ))}
      {children}
    </div>
  );
}
