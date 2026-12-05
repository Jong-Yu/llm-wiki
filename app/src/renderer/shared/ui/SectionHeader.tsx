import type { JSX, ReactNode } from 'react';
import { Heading } from './Heading';
import type { HeadingLevel } from './Heading';
import styles from './SectionHeader.module.scss';

type SectionHeaderProps = {
  title: string;
  headingLevel?: HeadingLevel;
  headingId?: string;
  headingLabel?: string;
  actions?: ReactNode;
  className?: string;
};

/** 제목 옆에 해당 섹션이나 패널을 조작하는 행동을 배치합니다. */
export function SectionHeader({
  title,
  headingLevel,
  headingId,
  headingLabel,
  actions,
  className,
}: SectionHeaderProps): JSX.Element {
  return (
    <header className={[styles.root, className].filter(Boolean).join(' ')}>
      <Heading level={headingLevel} id={headingId} aria-label={headingLabel}>
        {title}
      </Heading>
      {actions}
    </header>
  );
}
