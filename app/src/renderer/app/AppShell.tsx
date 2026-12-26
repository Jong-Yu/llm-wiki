import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type {
  FocusEvent,
  JSX,
  KeyboardEvent,
  MouseEvent,
  ReactNode,
} from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import {
  DownloadIcon,
  FileTextIcon,
  ChevronRightIcon,
  FilesIcon,
  ListTodoIcon,
  MessageSquareIcon,
  NetworkIcon,
  RefreshCwIcon,
  SettingsIcon,
  ShieldIcon,
  WifiOffIcon,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type {
  ConnectionResult,
  ConnectionSnapshot,
} from '@contracts/connection.contract';
import { connectionGateway } from '@renderer/platform/connection';
import { installUpdate, readUpdateStatus } from '@renderer/platform/update';
import type { UpdateStatus } from '@contracts/update.contract';
import { Icon } from '@renderer/shared/ui/Icon';
import { StatusNotice } from '@renderer/shared/ui/StatusNotice';
import { BrandMark } from '@renderer/shared/ui/BrandMark';
import { TaskTray } from '@renderer/features/browse-ai-sessions';
import { useTodoCount } from '@renderer/features/browse-review-queue';
import {
  Alert,
  AlertActions,
  AlertDescription,
  AlertTitle,
  Button,
  PortalContainerContext,
  Toaster,
  TooltipProvider,
} from '@renderer/shared/ui/kit';
import styles from './AppShell.module.scss';
import { useResolvedTheme } from '@renderer/shared/theme/useThemePreference';
import { useRouteTitles } from '@renderer/shared/lib/routeTitle';
import { ServerUnreachableContext } from '@renderer/shared/lib/serverReachability';
import { HeaderActionsProvider } from '@renderer/shared/lib/headerActions';
import { documentEvidenceReturnTo } from '@renderer/shared/lib/documentEvidence';
import { workflowReturnTo } from '@renderer/shared/lib/workflowNavigation';
import { WorkspaceSwitcher } from './WorkspaceSwitcher';
import { WorkspacePicker } from './WorkspacePicker';
import { HelpMenu } from './HelpMenu';
import { AiStatusMenu } from './AiStatusMenu';
import {
  workspaceBreadcrumb,
  workspaceParentLocation,
  workspacePageKey,
} from './workspaceNavigation';
import type { WorkspaceCrumb } from './workspaceNavigation';

type AppShellProps = { children: ReactNode };
type NavigationItem = {
  path: string;
  label: string;
  icon: LucideIcon;
  routes: readonly string[];
};
type ConnectionDisplay =
  | { status: 'loading' }
  | { status: 'ready'; snapshot: ConnectionSnapshot; checking?: boolean }
  | { status: 'error' };

/**
 * 개선 시안의 주 메뉴 5개입니다(도움말·설정을 더해 7개). 검토함·알림은 '할 일'로,
 * AI 세션·휴지통은 '문서' 아래로 모였습니다. 새 할 일 화면(작업 1)과 문서 탭(작업 3)이
 * 생기기 전까지는 기존 화면을 머리줄의 구간 탭으로 오갑니다.
 */
const navigation: readonly NavigationItem[] = [
  {
    path: '/review',
    label: '할 일',
    icon: ListTodoIcon,
    routes: ['/review', '/notifications'],
  },
  {
    path: '/documents',
    label: '문서',
    icon: FilesIcon,
    routes: [
      '/documents',
      '/documents/trash',
      '/register',
      '/document',
      '/source',
      '/analysis-proposals',
      '/tasks',
      '/jobs',
      '/sessions',
      '/sessions/history',
    ],
  },
  {
    path: '/ontology',
    label: '온톨로지',
    icon: NetworkIcon,
    routes: ['/ontology'],
  },
  {
    path: '/chat',
    label: 'AI 채팅',
    icon: MessageSquareIcon,
    routes: ['/chat', '/artifact'],
  },
  {
    path: '/templates',
    label: '템플릿',
    icon: FileTextIcon,
    routes: ['/templates'],
  },
];

const pageTitles: Readonly<Record<string, string>> = {
  '/report': '오류 보고',
  '/notifications': '소식',
  '/documents': '문서',
  '/documents/trash': '휴지통',
  '/templates': '템플릿',
  '/register': '문서 등록',
  '/document': '문서 상세',
  '/source': '등록 원본 상세',
  '/review': '할 일',
  '/ontology': '온톨로지',
  '/chat': 'AI 채팅',
  '/artifact': '산출물',
  '/analysis-proposals': '관계 추출 결과',
  '/sessions': 'AI 세션',
  '/sessions/history': '지난 기록',
  '/jobs': '분석 작업',
  '/tasks': '작업',
  '/settings': '연결 설정',
  '/guide': '사용자 가이드',
  '/admin': '관리자',
};

/** 작업 공간의 자료를 보여 주는 화면입니다. 설정·가이드·오류 보고·관리자는 고르지 않아도 열립니다. */
const workspaceDataRoutes: readonly string[] = [
  '/documents',
  '/document',
  '/source',
  '/register',
  '/templates',
  '/review',
  '/notifications',
  '/ontology',
  '/chat',
  '/artifact',
];

/** 하위 영역이 여럿이라 헤더·본문 영역을 각각 별도 패널로 나누는 화면입니다. */
const splitPanelRoutes: readonly string[] = ['/ontology'];
/** 서버가 끊겨도 작성 중인 입력이 남는 화면입니다. 끊김 상자는 여기서만 보입니다. 채팅은 입력칸 위에서 직접 알립니다. */
const inputRoutes: readonly string[] = ['/register', '/document', '/templates'];

/** 공개 연결 상태만 관찰하며 화면의 권한·자료 조회는 각 feature에 맡깁니다. */
function useConnectionDisplay(path: string): ConnectionDisplay {
  const [display, setDisplay] = useState<ConnectionDisplay>({
    status: 'loading',
  });
  const unreachable =
    display.status === 'ready' &&
    display.snapshot.status === 'connected' &&
    display.snapshot.serverUnreachable === true;
  // 끊김 안내가 떠 있는 동안에는 다른 화면의 요청이 성공해 안내가 풀리는지 주기적으로 다시 읽습니다.
  useEffect((): (() => void) | void => {
    if (!unreachable) return;
    const poll = window.setInterval((): void => {
      window.dispatchEvent(new Event('wiki-connection-changed'));
    }, 8000);
    return (): void => window.clearInterval(poll);
  }, [unreachable]);

  useEffect((): (() => void) => {
    let active = true;
    let pending = false;

    /** 중복 요청과 이전 경로의 늦은 응답이 현재 연결 표시를 덮지 않게 합니다. */
    const refresh = (): void => {
      if (!active || pending || document.visibilityState === 'hidden') return;
      pending = true;
      // 잠깐의 새로고침은 상태줄을 깜빡이지 않고, 응답이 늦으면 기존 선택을 유지한 채 확인 중을 표시합니다.
      const delayed = window.setTimeout((): void => {
        if (active && pending)
          setDisplay((prior: ConnectionDisplay): ConnectionDisplay =>
            prior.status === 'ready'
              ? { ...prior, checking: true }
              : { status: 'loading' },
          );
      }, 250);
      void connectionGateway
        .getState()
        .then(
          (result: ConnectionResult): void => {
            if (active)
              setDisplay(
                result.ok
                  ? { status: 'ready', snapshot: result.data }
                  : { status: 'error' },
              );
          },
          (): void => {
            if (active) setDisplay({ status: 'error' });
          },
        )
        .finally((): void => {
          window.clearTimeout(delayed);
          pending = false;
        });
    };

    refresh();
    // getState는 네트워크 요청 없이 main의 공개 snapshot을 읽습니다.
    // 실제 권한 재확인은 각 feature의 자료 요청이 담당합니다.
    window.addEventListener('focus', refresh);
    window.addEventListener('wiki-connection-changed', refresh);
    document.addEventListener('visibilitychange', refresh);
    return (): void => {
      active = false;
      window.removeEventListener('focus', refresh);
      window.removeEventListener('wiki-connection-changed', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [path]);

  return display;
}

/** Header 오른쪽 버튼 자리 요소를 만듭니다. */
function createActionsNode(className: string): HTMLDivElement {
  const node = document.createElement('div');
  node.className = className;
  return node;
}
/** 좁은 폭의 메뉴 열림 상태를 자리 요소에 표시합니다. */
function setActionsOpenFlag(node: HTMLDivElement, open: boolean): void {
  node.dataset.open = String(open);
}
/** 새 화면의 탐색·테마·현재 연결 표시만 조립하는 공통 앱 프레임입니다. */
export function AppShell({ children }: AppShellProps): JSX.Element {
  const location = useLocation();
  // 시안 OD-08: 관계 정리는 문서에서 들어가는 작업이라 메뉴는 ‘문서’를 켭니다(머리줄 뒤로 가기도 문서).
  const activeRoute =
    location.pathname === '/ontology' &&
    new URLSearchParams(location.search).get('view') === 'cleanup'
      ? '/document'
      : location.pathname;
  const todoCount = useTodoCount();
  const todoBadge = todoCount !== null && todoCount > 99 ? '99+' : todoCount;
  const content = useRef<HTMLDivElement>(null);
  // 본문에 보이는 큰 제목(h1)이 있으면 그것이 화면 제목이고, 위쪽 위치 글자는 일반 글자입니다.
  // 큰 제목이 없는 화면(채팅·온톨로지 지도 등)만 위쪽 글자가 화면 제목을 맡습니다(시안 TP-06·AR-01).
  const [bodyTitled, setBodyTitled] = useState<boolean>(false);
  useEffect((): (() => void) | undefined => {
    const root = content.current;
    if (!root) return undefined;
    const check = (): void => {
      setBodyTitled(
        [...root.querySelectorAll('h1')].some(
          (heading: HTMLHeadingElement): boolean =>
            !heading.closest('[hidden]'),
        ),
      );
    };
    check();
    const observer = new MutationObserver(check);
    observer.observe(root, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['hidden'],
    });
    return (): void => observer.disconnect();
  }, []);
  // 화면이 Header 오른쪽에 놓는 버튼의 자리와, 좁은 폭에서 그 버튼을 접는 메뉴 상태입니다.
  // 첫 그림부터 쓸 수 있도록 자리 요소를 미리 만들고, Header가 그려질 때 붙입니다.
  const [actionsNode] = useState<HTMLDivElement>((): HTMLDivElement =>
    createActionsNode(styles.topbarActions),
  );
  const [titleNode] = useState<HTMLDivElement>((): HTMLDivElement => {
    const node = document.createElement('div');
    node.className = styles.topbarTitle ?? '';
    return node;
  });
  const [actionsOpen, setActionsOpen] = useState(false);
  useEffect((): (() => void) => {
    setActionsOpenFlag(actionsNode, actionsOpen);
    const close = (): void => setActionsOpen(false);
    actionsNode.addEventListener('click', close);
    return (): void => actionsNode.removeEventListener('click', close);
  }, [actionsNode, actionsOpen]);
  const explorerToggle = useRef<HTMLButtonElement>(null);
  const menuClose = useRef<HTMLButtonElement>(null);
  const pageKey = workspacePageKey(location.pathname, location.search);
  const routeTitles = useRouteTitles();
  const routeParams = new URLSearchParams(location.search);
  // 문서·원본 상세는 화면이 알려 준 제목을 탭 제목에도 씁니다.
  const detailTitle =
    location.pathname === '/document' || location.pathname === '/source'
      ? (workspaceBreadcrumb(
          location.pathname,
          location.search,
          (key: string): string | undefined => routeTitles.get(key),
        ).at(-1)?.label ?? null)
      : null;
  const previousDestination = useRef({
    pathname: location.pathname,
    pageKey,
  });
  // 화면을 숨기며 잃은 초점만 복구하고 탭·필터·입력 중의 초점은 유지합니다.
  useLayoutEffect((): void => {
    const previous = previousDestination.current;
    previousDestination.current = { pathname: location.pathname, pageKey };
    document.title = `${detailTitle ?? pageTitles[location.pathname] ?? '화면을 찾을 수 없음'} · LLM Wiki`;
    if (previous.pathname === location.pathname && previous.pageKey === pageKey)
      return;
    const focused = document.activeElement;
    if (
      focused === document.body ||
      (focused instanceof HTMLElement &&
        focused.closest('[data-workspace-route][hidden]'))
    )
      content.current?.focus({ preventScroll: true });
  }, [location.pathname, pageKey, detailTitle]);
  useEffect((): (() => void) => {
    return (): void => {
      document.title = 'LLM Wiki';
    };
  }, []);
  const theme = useResolvedTheme();
  // 팝오버·메뉴·창이 테마 값을 받도록 kit 부품의 포털 대상을 앱 틀 요소로 둡니다.
  const [shellRoot, setShellRoot] = useState<HTMLDivElement | null>(null);
  // 대화상자 등 앱 틀 밖에 그려지는 요소도 같은 테마 토큰을 쓰도록 문서 루트에 표시합니다.
  useEffect((): (() => void) => {
    document.documentElement.dataset.wikiTheme = theme;
    return (): void => {
      delete document.documentElement.dataset.wikiTheme;
    };
  }, [theme]);
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(
    (): boolean => window.matchMedia('(min-width: 900px)').matches,
  );
  useEffect((): (() => void) => {
    const media = window.matchMedia('(min-width: 900px)');
    const resize = (event: MediaQueryListEvent): void =>
      setSidebarOpen(event.matches);
    media.addEventListener('change', resize);
    return (): void => media.removeEventListener('change', resize);
  }, []);
  // 겹쳐 열린 메뉴 뒤에 키보드 초점이 남지 않도록 보이는 닫기 버튼으로 옮깁니다.
  useEffect((): void => {
    if (sidebarOpen && !window.matchMedia('(min-width: 900px)').matches)
      menuClose.current?.focus();
  }, [sidebarOpen]);
  // 접힌 사이드바에 마우스·키보드 초점이 닿으면 본문을 밀지 않는 임시 오버레이로 펼칩니다.
  const [hoverRequested, setHoverRequested] = useState<boolean>(false);
  const [update, setUpdate] = useState<UpdateStatus>({ state: 'idle' });
  const [installing, setInstalling] = useState<boolean>(false);
  // 내려받기가 끝나면 설정 위에 업데이트 항목을 보여 주기 위해 주기적으로 상태를 읽습니다.
  useEffect((): (() => void) => {
    let active = true;
    const refresh = (): void => {
      void readUpdateStatus()
        .then((next: UpdateStatus): void => {
          if (active) setUpdate(next);
        })
        .catch((): void => undefined);
    };
    refresh();
    const timer = window.setInterval(refresh, 30_000);
    return (): void => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);
  // 고정으로 펼친 상태에서는 임시 펼침을 쓰지 않습니다.
  const hoverOpen = hoverRequested && !sidebarOpen;
  const hoverTimer = useRef<number | null>(null);
  const clearHoverTimer = (): void => {
    if (hoverTimer.current !== null) window.clearTimeout(hoverTimer.current);
    hoverTimer.current = null;
  };
  useEffect((): (() => void) => clearHoverTimer, []);
  /** 우연한 통과로 펼쳐지지 않도록 지연 후 펼칩니다. 초점은 즉시 펼칩니다. */
  const requestHoverOpen = (delay: number): void => {
    if (sidebarOpen || !window.matchMedia('(min-width: 900px)').matches) return;
    clearHoverTimer();
    if (delay === 0) setHoverRequested(true);
    else
      hoverTimer.current = window.setTimeout((): void => {
        setHoverRequested(true);
      }, delay);
  };
  const closeHoverOpen = (): void => {
    clearHoverTimer();
    setHoverRequested(false);
  };
  const splitPanels = splitPanelRoutes.includes(location.pathname);
  const connection = useConnectionDisplay(location.pathname);
  const snapshot = connection.status === 'ready' ? connection.snapshot : null;
  const connected = snapshot?.status === 'connected';
  const serverUnreachable = connected && snapshot.serverUnreachable === true;
  const selection =
    snapshot?.status === 'connected' ? snapshot.selection : null;
  // 시안 FR-05: 작업 공간 자료 화면에서 아직 고른 작업 공간이 없으면 본문에서 고르게 합니다.
  const needsWorkspace =
    snapshot?.status === 'connected' &&
    !selection &&
    snapshot.workspaces.length > 0 &&
    workspaceDataRoutes.includes(location.pathname);
  const checkingConnection =
    connection.status === 'loading' ||
    (connection.status === 'ready' && connection.checking);
  const connectionLabel = checkingConnection
    ? '서버 확인 중…'
    : connection.status === 'error'
      ? '서버 연결 실패'
      : serverUnreachable
        ? '서버 연결 끊김'
        : connected
          ? '서버 연결됨'
          : '서버 연결 안 됨';

  /** 작은 창에서 목적지를 열면 본문을 가리고 있던 탐색기를 접습니다. */
  const openDestination = (): void => {
    if (!window.matchMedia('(min-width: 900px)').matches) setSidebarOpen(false);
  };

  const knownBreadcrumb = workspaceBreadcrumb(
    location.pathname,
    location.search,
    (key: string): string | undefined => routeTitles.get(key),
  );
  // 시안 NF-03: 없는 주소는 머리글에 ‘찾을 수 없음’을 보입니다.
  const breadcrumb: readonly WorkspaceCrumb[] =
    knownBreadcrumb.length === 0 && !(location.pathname in pageTitles)
      ? [{ label: '찾을 수 없음' }]
      : knownBreadcrumb;
  const navigate = useNavigate();
  const [switching, setSwitching] = useState<boolean>(false);
  /** 하위 화면에서만 뒤로가기를 보입니다. 맨 위 메뉴 화면은 돌아갈 곳이 없습니다. */
  // 시안 OD-01: 온톨로지 지도는 위치 경로(온톨로지 › 문서)로 돌아가므로 뒤로 단추를 두지 않습니다.
  const canGoUp =
    (location.pathname !== '/ontology' &&
      breadcrumb
        .slice(0, -1)
        .some((crumb: WorkspaceCrumb): boolean => !!crumb.to)) ||
    workflowReturnTo(location.state) !== null;
  const returnTo =
    workflowReturnTo(location.state) ??
    (location.pathname === '/document'
      ? documentEvidenceReturnTo(location.state)
      : null);
  // 다른 화면에서 건너왔으면 뒤로 단추에 출발 화면 이름을 붙입니다(예: ← AI 채팅).
  // 그 밖의 하위 화면은 시안처럼 위 단계 이름을 단추에 붙이고(← 문서 | 문서 등록) 위치 경로에서는 뺍니다.
  const contentReview =
    location.pathname === '/documents' && routeParams.has('workflowId');
  const parentCrumb: WorkspaceCrumb | undefined = contentReview
    ? breadcrumb[0]
    : breadcrumb[breadcrumb.length - 2];
  const registrationReturn =
    returnTo?.startsWith('/documents?') && /[?&](taskId|jobId)=/.test(returnTo);
  const backLabel = registrationReturn
    ? '등록 진행'
    : returnTo
      ? (pageTitles[returnTo.split(/[?#]/)[0] ?? ''] ?? null)
      : canGoUp && parentCrumb
        ? parentCrumb.label
        : null;
  const backName = backLabel ? `${backLabel} · 뒤로가기` : '뒤로가기';
  const visibleCrumbs: readonly WorkspaceCrumb[] =
    canGoUp && backLabel !== null
      ? breadcrumb.slice(contentReview ? 1 : -1)
      : breadcrumb;
  /** 근거 문서는 검증된 탐색 위치로, 나머지는 주소 기록과 무관하게 위치 경로의 위 단계로 돌아갑니다. */
  const goBack = (): void => {
    if (returnTo) {
      void navigate(returnTo);
      return;
    }
    void navigate(
      parentCrumb?.to ??
        workspaceParentLocation(location.pathname, location.search),
    );
  };

  return (
    <div
      ref={setShellRoot}
      className={`wiki-theme ${styles.appShell}`}
      data-wiki-theme={theme}
      data-sidebar-open={sidebarOpen}
      data-sidebar-hover={hoverOpen}
      data-panels-split={splitPanels}
    >
      <PortalContainerContext value={shellRoot}>
        <TooltipProvider>
          <a
            className={styles.skipLink}
            href="#app-content"
            onClick={(event: MouseEvent<HTMLAnchorElement>): void => {
              event.preventDefault();
              openDestination();
              content.current?.focus();
            }}
          >
            본문으로 이동
          </a>
          <aside
            id="workspace-navigation"
            className={styles.sidebar}
            aria-label="작업 공간 메뉴"
            onMouseEnter={(): void => requestHoverOpen(200)}
            onMouseLeave={closeHoverOpen}
            onFocus={(event: FocusEvent<HTMLElement>): void => {
              if (event.target.matches(':focus-visible')) requestHoverOpen(0);
            }}
            onBlur={(event: FocusEvent<HTMLElement>): void => {
              if (!event.currentTarget.contains(event.relatedTarget)) {
                closeHoverOpen();
                openDestination();
              }
            }}
            onKeyDown={(event: KeyboardEvent<HTMLElement>): void => {
              if (event.key === 'Escape') {
                event.preventDefault();
                closeHoverOpen();
                setSidebarOpen(false);
                explorerToggle.current?.focus();
              }
            }}
          >
            <div className={styles.brandRow}>
              <Link
                to="/documents"
                className={styles.brand}
                aria-label="LLM Wiki 문서"
                onClick={openDestination}
              >
                <BrandMark />
                <span className={styles.navigationText}>LLM Wiki</span>
              </Link>
              <button
                type="button"
                className={styles.sidebarToggle}
                aria-label={sidebarOpen ? '메뉴 접기' : '메뉴 펼치기'}
                title={sidebarOpen ? '메뉴 접기' : '메뉴 펼치기'}
                aria-expanded={sidebarOpen}
                ref={explorerToggle}
                aria-controls="workspace-navigation"
                onClick={(): void => {
                  closeHoverOpen();
                  setSidebarOpen(!sidebarOpen);
                }}
              >
                <Icon name="panel-left" size={16} />
              </button>
              <button
                type="button"
                className={styles.mobileClose}
                ref={menuClose}
                aria-label="메뉴 닫기"
                onClick={(): void => {
                  setSidebarOpen(false);
                  explorerToggle.current?.focus();
                }}
              >
                <Icon name="x" />
              </button>
            </div>
            {snapshot?.status === 'connected' ? (
              <WorkspaceSwitcher
                connectionId={snapshot.connectionId}
                workspaces={snapshot.workspaces}
                currentId={selection?.tenant ?? null}
                onNavigate={(): void => {
                  openDestination();
                  void navigate('/documents');
                }}
                onSwitchingChange={setSwitching}
              />
            ) : (
              <Link
                to="/settings"
                className={styles.workspace}
                aria-label="작업 공간 선택 · 설정"
                title="작업 공간 설정"
                onClick={openDestination}
              >
                <Icon name="folder-open" />
                <span className={styles.navigationText}>작업 공간 선택</span>
                <Icon name="chevron-right" className={styles.workspaceArrow} />
              </Link>
            )}
            <nav className={styles.navigation} aria-label="기본 메뉴">
              {navigation.map((item: NavigationItem): JSX.Element => (
                <Link
                  key={item.path}
                  to={item.path}
                  aria-label={
                    item.path === '/review' && todoBadge
                      ? `${item.label} ${todoBadge}`
                      : item.label
                  }
                  aria-description={
                    item.path === '/review' && todoBadge === '99+'
                      ? `전체 ${todoCount}건`
                      : undefined
                  }
                  title={!sidebarOpen && !hoverOpen ? item.label : undefined}
                  aria-current={
                    item.routes.includes(activeRoute) ? 'page' : undefined
                  }
                  onClick={openDestination}
                >
                  <item.icon size={20} strokeWidth={1.75} aria-hidden="true" />
                  <span className={styles.navigationText}>{item.label}</span>
                  {item.path === '/review' && todoCount ? (
                    <>
                      <span
                        className={styles.navigationBadge}
                        aria-hidden="true"
                      >
                        {` ${todoBadge}`}
                      </span>
                      <span
                        className={styles.navigationDot}
                        aria-hidden="true"
                      />
                    </>
                  ) : null}
                </Link>
              ))}
            </nav>
            <div className={styles.sidebarBottom}>
              {snapshot?.status === 'connected' && snapshot.isAdmin ? (
                <Link
                  to="/admin"
                  className={styles.settingsLink}
                  aria-label="관리자"
                  title="관리자"
                  aria-current={
                    location.pathname === '/admin' ? 'page' : undefined
                  }
                  onClick={openDestination}
                >
                  <ShieldIcon size={20} strokeWidth={1.75} aria-hidden="true" />
                  <span className={styles.navigationText}>관리자</span>
                </Link>
              ) : null}
              <HelpMenu
                compact={!sidebarOpen && !hoverOpen}
                onNavigate={openDestination}
              />
              <Link
                to="/settings"
                className={styles.settingsLink}
                aria-label="설정"
                title="설정"
                aria-current={
                  location.pathname === '/settings' ? 'page' : undefined
                }
                onClick={openDestination}
              >
                <SettingsIcon size={20} strokeWidth={1.75} aria-hidden="true" />
                <span className={styles.navigationText}>설정</span>
              </Link>
            </div>
          </aside>
          <div className={styles.main}>
            <header className={styles.topbar}>
              <div
                className={styles.topbarTitleSlot}
                ref={(host: HTMLDivElement | null): void => {
                  if (host && !host.contains(titleNode))
                    host.replaceChildren(titleNode);
                }}
              />
              {canGoUp && (
                <button
                  type="button"
                  className={styles.backButton}
                  data-labelled={backLabel !== null}
                  aria-label={backName}
                  title={backName}
                  onClick={goBack}
                >
                  <Icon name="arrow-left" size={16} />
                  {backLabel}
                </button>
              )}
              {canGoUp && backLabel && (
                <span className={styles.backSeparator} aria-hidden="true" />
              )}
              {visibleCrumbs.length > 0 && (
                <nav className={styles.breadcrumb} aria-label="현재 위치">
                  <ol>
                    {visibleCrumbs.map(
                      (crumb: WorkspaceCrumb, index: number): JSX.Element => {
                        const last = index === visibleCrumbs.length - 1;
                        return (
                          <li key={`${index}:${crumb.label}`}>
                            {index > 0 && (
                              <span
                                className={styles.crumbSeparator}
                                aria-hidden="true"
                              >
                                <ChevronRightIcon size={14} />
                              </span>
                            )}
                            {crumb.to && !last ? (
                              <Link to={crumb.to} onClick={openDestination}>
                                {crumb.label}
                              </Link>
                            ) : last && bodyTitled ? (
                              <span
                                className={styles.crumbCurrent}
                                aria-current="page"
                              >
                                {crumb.label}
                              </span>
                            ) : last ? (
                              <h1
                                className={styles.crumbCurrent}
                                aria-current="page"
                              >
                                {crumb.label}
                              </h1>
                            ) : (
                              <span>{crumb.label}</span>
                            )}
                          </li>
                        );
                      },
                    )}
                  </ol>
                </nav>
              )}
              <div
                className={styles.topbarActionsSlot}
                hidden={needsWorkspace}
                ref={(host: HTMLDivElement | null): void => {
                  if (host && !host.contains(actionsNode))
                    host.replaceChildren(actionsNode);
                }}
              />
              <button
                type="button"
                className={styles.actionsToggle}
                aria-label="화면 메뉴"
                title="화면 메뉴"
                aria-expanded={actionsOpen}
                onClick={(): void =>
                  setActionsOpen((open: boolean): boolean => !open)
                }
              >
                <Icon name="ellipsis" size={18} />
              </button>
            </header>
            <div
              role={location.pathname === '/register' ? undefined : 'main'}
              id="app-content"
              ref={content}
              className={styles.content}
              data-workspace-container
              tabIndex={-1}
            >
              {/* 시안 CH-29 · FR-11: 입력이 남는 화면(등록·문서·템플릿)에서만 위 상자로 알립니다. 채팅은 입력칸 위에 두고, 다른 화면은 아래 줄 표시만 둡니다. */}
              {serverUnreachable && inputRoutes.includes(location.pathname) && (
                <Alert variant="destructive" role="alert">
                  <WifiOffIcon />
                  <AlertTitle>서버와 연결이 끊겼습니다</AlertTitle>
                  <AlertDescription>
                    저장하지 않은 입력은 그대로 남아 있습니다. 연결 상태는
                    자동으로 다시 확인합니다.
                  </AlertDescription>
                  <AlertActions>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={(): void => {
                        window.dispatchEvent(
                          new Event('wiki-connection-changed'),
                        );
                      }}
                    >
                      <RefreshCwIcon />
                      다시 연결
                    </Button>
                    <Button variant="ghost" size="sm" asChild>
                      <Link to="/settings">설정 열기</Link>
                    </Button>
                  </AlertActions>
                </Alert>
              )}
              {switching && (
                <StatusNotice tone="info" title="작업 공간을 바꾸는 중" />
              )}
              {needsWorkspace && snapshot?.status === 'connected' && (
                <WorkspacePicker
                  description={
                    location.pathname === '/chat'
                      ? '질문은 고른 작업 공간의 문서에서 근거를 찾습니다.'
                      : '문서는 작업 공간마다 따로 있습니다.'
                  }
                  connectionId={snapshot.connectionId}
                  userId={snapshot.userId}
                  workspaces={snapshot.workspaces}
                />
              )}
              {/* 전환이 실패해도 입력 중인 화면이 사라지지 않도록 숨기기만 합니다. */}
              <div
                hidden={switching || needsWorkspace}
                className={styles.contentInner}
              >
                <HeaderActionsProvider node={actionsNode} titleNode={titleNode}>
                  <ServerUnreachableContext value={serverUnreachable}>
                    {children}
                  </ServerUnreachableContext>
                </HeaderActionsProvider>
              </div>
            </div>
          </div>
          <footer className={styles.statusbar} aria-label="작업 공간 상태">
            <Link to="/settings" className={styles.connection}>
              <span
                className={
                  checkingConnection
                    ? styles.checkingDot
                    : connected && !serverUnreachable
                      ? styles.connectedDot
                      : styles.disconnectedDot
                }
                aria-hidden="true"
              />
              <span>{connectionLabel}</span>
            </Link>
            <div className={styles.sessionStatus}>
              {update.state === 'ready' && (
                <button
                  type="button"
                  data-slot="update-chip"
                  className="focus-ring inline-flex h-6 items-center gap-1 rounded-full border border-input/60 bg-background px-2 text-xs font-medium text-primary shadow-sm hover:bg-accent disabled:opacity-60"
                  disabled={installing}
                  onClick={(): void => {
                    setInstalling(true);
                    void installUpdate().catch((): void =>
                      setInstalling(false),
                    );
                  }}
                >
                  <DownloadIcon className="size-3" aria-hidden="true" />
                  {installing
                    ? '업데이트 중'
                    : `새 버전 ${update.version ?? ''} · 다시 시작`}
                </button>
              )}
              <TaskTray
                key={
                  snapshot?.status === 'connected'
                    ? JSON.stringify([
                        snapshot.connectionId,
                        snapshot.userId,
                        snapshot.selection?.tenant,
                        snapshot.selection?.profile,
                        snapshot.accessRevision ?? snapshot.policyRevision,
                      ])
                    : 'disconnected'
                }
                connectionId={
                  snapshot?.status === 'connected'
                    ? snapshot.connectionId
                    : null
                }
              />
              <AiStatusMenu />
            </div>
          </footer>
          <Toaster position="bottom-right" offset={40} />
        </TooltipProvider>
      </PortalContainerContext>
    </div>
  );
}
