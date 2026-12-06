import { useEffect, useState } from 'react';
import type { JSX } from 'react';
import { useLocation, useNavigate } from 'react-router';
import {
  BookOpenIcon,
  ChevronUpIcon,
  CircleAlertIcon,
  CircleQuestionMarkIcon,
} from 'lucide-react';
import { readAppVersion } from '@renderer/platform/appInfo';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@renderer/shared/ui/kit';
import styles from './AppShell.module.scss';

type HelpMenuProps = {
  /** 사이드바가 접혀 글자를 숨기는 중인지 */
  compact: boolean;
  onNavigate: () => void;
};

/** 사이드바 아래 도움말 메뉴입니다. 사용자 가이드·오류 보고와 앱 버전을 한곳에 모읍니다. */
export function HelpMenu({ compact, onNavigate }: HelpMenuProps): JSX.Element {
  const navigate = useNavigate();
  const location = useLocation();
  const [version, setVersion] = useState<string | null>(null);
  useEffect((): (() => void) => {
    let active = true;
    void readAppVersion().then(
      (next: string | null): void => {
        if (active) setVersion(next);
      },
      (): void => undefined,
    );
    return (): void => {
      active = false;
    };
  }, []);
  /** 메뉴 항목은 주소 이동만 하고, 작은 창이면 사이드바를 닫습니다. */
  const go = (path: string): void => {
    onNavigate();
    void navigate(path);
  };
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className={`${styles.settingsLink} ${styles.menuButton}`}
          aria-label="도움말"
          title={compact ? '도움말' : undefined}
        >
          <CircleQuestionMarkIcon size={18} />
          <span className={styles.navigationText}>도움말</span>
          <ChevronUpIcon size={14} className={styles.navigationText} />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" className="w-56">
        <DropdownMenuItem onSelect={(): void => go('/guide')}>
          <BookOpenIcon />
          사용자 가이드
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={(): void => {
            onNavigate();
            // 오류 보고에 ‘보고 전 화면’으로 붙일 수 있게 지금 화면 이름과 주소를 넘깁니다.
            void navigate('/report', {
              state: {
                reportFrom: {
                  path: `${location.pathname}${location.search}`,
                  screen: document.title.replace(/ · LLM Wiki$/, ''),
                },
              },
            });
          }}
        >
          <CircleAlertIcon />
          오류 보고…
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem disabled>LLM Wiki {version ?? ''}</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
