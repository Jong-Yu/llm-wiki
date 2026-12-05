import type { ComponentProps, JSX } from 'react';
import styles from './PropertyList.module.scss';

type PropertyListProps = ComponentProps<'dl'>;

/** 속성 쌍을 이름 열과 줄바꿈할 수 있는 값 열에 맞춥니다. */
export function PropertyList({
  className,
  ...props
}: PropertyListProps): JSX.Element {
  return (
    <dl
      {...props}
      className={[styles.root, className].filter(Boolean).join(' ')}
    />
  );
}
