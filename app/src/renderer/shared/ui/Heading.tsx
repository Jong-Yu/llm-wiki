import type { ComponentProps, JSX } from 'react';
import styles from './Heading.module.scss';

const elements = {
  1: 'h1',
  2: 'h2',
  3: 'h3',
  4: 'h4',
  5: 'h5',
  6: 'h6',
} as const;

export type HeadingLevel = keyof typeof elements;

type HeadingProps = ComponentProps<'h2'> & {
  level?: HeadingLevel;
  size?: 'section' | 'page';
};

/** 문서의 제목 단계와 화면에서의 글자 크기를 각각 지정합니다. */
export function Heading({
  level = 2,
  size = 'section',
  className,
  ...props
}: HeadingProps): JSX.Element {
  const Element = elements[level];
  return (
    <Element
      {...props}
      className={[styles.root, className].filter(Boolean).join(' ')}
      data-size={size}
    />
  );
}
