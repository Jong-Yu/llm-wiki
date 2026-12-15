import type { ComponentPropsWithRef, JSX } from 'react';
import { Badge as KitBadge } from './kit/Badge';

export type BadgeTone = 'neutral' | 'success' | 'warning' | 'danger';
type BadgeProps = ComponentPropsWithRef<'span'> & { tone?: BadgeTone };

// 옛 배지 이름을 시안 공통 배지(kit)의 의미 변형으로 옮깁니다.
const VARIANT = {
  neutral: 'neutral',
  success: 'success',
  warning: 'warning',
  danger: 'destructive',
} as const;

/** 종류나 상태를 짧은 문구로 표시합니다. 상태의 의미와 이동은 화면에서 정합니다. */
export function Badge({ tone = 'neutral', ...props }: BadgeProps): JSX.Element {
  return <KitBadge {...props} data-tone={tone} variant={VARIANT[tone]} />;
}
