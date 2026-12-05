import type { ComponentPropsWithRef, JSX } from 'react';
import styles from './Badge.module.scss';

export type BadgeTone = 'neutral' | 'success' | 'warning' | 'danger';
type BadgeProps = ComponentPropsWithRef<'span'> & { tone?: BadgeTone };

/** 종류나 상태를 짧은 문구로 표시합니다. 상태의 의미와 이동은 화면에서 정합니다. */
export function Badge({
  tone = 'neutral',
  className,
  ...props
}: BadgeProps): JSX.Element {
  return (
    <span
      {...props}
      data-tone={tone}
      className={[styles.badge, className].filter(Boolean).join(' ')}
    />
  );
}
