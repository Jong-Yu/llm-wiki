import type { JSX, ReactNode } from 'react';
import styles from './KnowledgeChat.module.scss';

type AssistantMessageProps = { children: ReactNode; saved?: boolean };
/** 저장된 답변만 article로 구분합니다. 왼쪽은 늘 AI라 아이콘 없이 본문만 둡니다. */
export function AssistantMessage({
  children,
  saved = false,
}: AssistantMessageProps): JSX.Element {
  const Element = saved ? 'article' : 'div';
  return (
    <Element className={styles.assistant}>
      <div className={styles.answer}>
        {saved && <span className={styles.srOnly}>답변</span>}
        {children}
      </div>
    </Element>
  );
}
