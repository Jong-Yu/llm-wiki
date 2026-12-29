import type { JSX, ReactNode } from 'react';
import { Button as KitButton } from '@renderer/shared/ui/kit';
import { Icon } from '@renderer/shared/ui/Icon';
import styles from './OntologyMapLayout.module.scss';

type OntologyMapLayoutProps = {
  index: ReactNode;
  children: ReactNode;
  details: ReactNode;
  detailsLabel: string;
  /** 머리에 보이는 제목입니다. 없으면 detailsLabel을 씁니다(시안 SidePanel: 유형 · 이름). */
  detailsTitle?: { kicker: string; title: string } | null;
  closeLabel: string;
  detailsOpen: boolean;
  onCloseDetails: () => void;
};

/**
 * 개념 목록·그래프(·상세)를 나란히 둡니다.
 * 목록은 넓은 화면에서만 보입니다(CSS 컨테이너 쿼리).
 */
export function OntologyMapLayout({
  index,
  children,
  details,
  detailsLabel,
  detailsTitle,
  closeLabel,
  detailsOpen,
  onCloseDetails,
}: OntologyMapLayoutProps): JSX.Element {
  return (
    <div className={styles.layout} data-details-open={detailsOpen}>
      <section
        className={`${styles.panel} ${styles.index}`}
        aria-label="개념 목록"
        data-pane="index"
      >
        {index}
      </section>
      <div className={styles.center}>
        <section
          className={`${styles.panel} ${styles.graph}`}
          aria-label="그래프"
          data-pane="main"
        >
          {children}
        </section>
      </div>
      <section
        className={`${styles.panel} ${styles.details}`}
        aria-label={detailsLabel}
        data-pane="details"
        hidden={!detailsOpen}
      >
        <header className={styles.detailsHeading}>
          {detailsTitle ? (
            <div className="grid min-w-0 gap-0.5">
              <span className="text-xs font-medium text-muted-foreground">
                {detailsTitle.kicker}
              </span>
              <h2 className="truncate">{detailsTitle.title}</h2>
            </div>
          ) : (
            <h2>{detailsLabel}</h2>
          )}
          <KitButton
            variant="ghost"
            size="icon-sm"
            type="button"
            onClick={onCloseDetails}
            aria-label={closeLabel}
            title={closeLabel}
          >
            <Icon name="x" />
          </KitButton>
        </header>
        <div className={styles.detailsBody}>{details}</div>
      </section>
    </div>
  );
}
