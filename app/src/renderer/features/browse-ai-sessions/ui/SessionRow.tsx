import type { JSX, ReactNode } from 'react';
import { Link } from 'react-router';
import type { AiActivity } from '@contracts/aiSessions.contract';
import { Icon } from '@renderer/shared/ui/Icon';
import { kindLabel } from '../model/sessionPresentation';
import styles from './AiSessions.module.scss';

type SessionRowProps = {
  kind: AiActivity['kind'];
  title: string;
  target?: string;
  status: string;
  href?: string | null;
  linkTitle?: string;
  onOpen?: () => void;
  actions?: ReactNode;
};

/** 세션 한 건의 종류·대상·상태와 열기 링크를 정렬하고 추가 행동을 같은 행에 둡니다. */
export function SessionRow({
  kind,
  title,
  target,
  status,
  href,
  linkTitle = title,
  onOpen,
  actions,
}: SessionRowProps): JSX.Element {
  return (
    <li>
      <div>
        <h3>
          <span className={styles.kind}>{kindLabel(kind)}</span>
          <span className={styles.rowTitle} title={title}>
            {title}
          </span>
        </h3>
        {target && (
          <p className={styles.rowTarget} title={target}>
            {target}
          </p>
        )}
      </div>
      <span className={styles.rowState}>{status}</span>
      <div className={styles.rowActions}>
        {href ? (
          <Link to={href} aria-label={`열기 · ${linkTitle}`} onClick={onOpen}>
            열기 <Icon name="arrow-right" size={14} />
          </Link>
        ) : (
          <span>대상 확인 필요</span>
        )}
        {actions}
      </div>
    </li>
  );
}
