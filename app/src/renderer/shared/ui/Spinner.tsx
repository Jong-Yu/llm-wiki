import type { JSX } from 'react';
import { Icon } from './Icon';
import styles from './Spinner.module.scss';

type SpinnerProps = { size?: number };

/** 처리 중임을 나타내는 장식 아이콘입니다. 상태 이름은 옆 문구가 전달합니다. */
export function Spinner({ size }: SpinnerProps): JSX.Element {
  return <Icon name="loader-circle" size={size} className={styles.spin} />;
}
