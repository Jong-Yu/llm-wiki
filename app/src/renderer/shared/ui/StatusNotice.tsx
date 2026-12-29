import type { JSX, ComponentPropsWithRef, ReactNode } from 'react';
import styles from './StatusNotice.module.scss';
import { Icon } from './Icon';
import type { IconName } from './Icon';

type StatusNoticeProps = Omit<ComponentPropsWithRef<'div'>, 'title'> & {
  tone?: 'info' | 'success' | 'warning' | 'error';
  title?: ReactNode;
  action?: ReactNode;
  /** bar(기본): 왼쪽 막대와 아이콘, box: 제목 색으로만 상태를 알리는 둥근 테두리 상자(채팅 시안). */
  variant?: 'bar' | 'box';
};

const toneIcons: Record<NonNullable<StatusNoticeProps['tone']>, IconName> = {
  info: 'info',
  success: 'circle-check',
  warning: 'triangle-alert',
  error: 'circle-alert',
};

/** 호출자가 결정한 상태와 동작을 표시하며 업무 성공/권한을 판단하지 않습니다. */
export function StatusNotice({
  tone = 'info',
  title,
  action,
  variant = 'bar',
  children,
  className,
  role,
  ...props
}: StatusNoticeProps): JSX.Element {
  return (
    <div
      {...props}
      role={role ?? (tone === 'error' ? 'alert' : 'status')}
      className={[
        styles.notice,
        styles[tone],
        variant === 'box' && styles.box,
        className,
      ]
        .filter(Boolean)
        .join(' ')}
    >
      {variant === 'bar' && (
        <Icon name={toneIcons[tone]} className={styles.icon} size={18} />
      )}
      <div className={styles.content}>
        {title != null && <strong className={styles.title}>{title}</strong>}
        {children != null && <div>{children}</div>}
      </div>
      {action != null && <div className={styles.action}>{action}</div>}
    </div>
  );
}
