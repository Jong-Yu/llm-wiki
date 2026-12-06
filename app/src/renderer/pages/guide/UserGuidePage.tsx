import { useEffect, useRef, useState } from 'react';
import type { JSX } from 'react';
import { Link, useSearchParams } from 'react-router';
import {
  GuideChecklist,
  guideScenes,
  useGuideProgress,
} from '@renderer/features/follow-user-guide';
import { ToggleGroup, ToggleGroupItem } from '@renderer/shared/ui/kit';
import styles from './UserGuidePage.module.scss';

type UserGuidePageProps = { standalone?: boolean };
type GuideMode = 'read' | 'do';

/** 로그인한 앱 안의 가이드 — 읽어 보기(내장 가이드)와 따라 하기(체크 목록)를 오갑니다. */
function InAppGuide(): JSX.Element {
  const [params, setParams] = useSearchParams();
  const mode: GuideMode = params.get('mode') === 'do' ? 'do' : 'read';
  const { progress, toggle } = useGuideProgress();
  return (
    <section className={styles.page} aria-label="사용자 가이드">
      <div className={styles.modes}>
        <ToggleGroup
          type="single"
          aria-label="가이드 보기 방식"
          value={mode}
          onValueChange={(value: string): void => {
            if (value !== 'read' && value !== 'do') return;
            setParams(value === 'do' ? { mode: 'do' } : {}, { replace: true });
          }}
        >
          <ToggleGroupItem value="read">
            읽어 보기 · {guideScenes.length}장면
          </ToggleGroupItem>
          <ToggleGroupItem value="do">
            따라 하기 · {progress.doneCount} / {guideScenes.length}
          </ToggleGroupItem>
        </ToggleGroup>
      </div>
      {mode === 'do' ? (
        <div className={styles.follow}>
          <div className="mx-auto max-w-page">
            <GuideChecklist progress={progress} onToggle={toggle} />
          </div>
        </div>
      ) : (
        <GuideFrame />
      )}
    </section>
  );
}

/** 업무 bridge에 접근할 수 없는 프레임에서 앱에 포함한 오프라인 가이드를 읽습니다. */
function GuideFrame(): JSX.Element {
  const [entry, setEntry] = useState('index.html');
  const frame = useRef<HTMLIFrameElement>(null);
  const lastScene = useRef('');
  const source = new URL(`user-guide/${entry}`, document.baseURI).href;
  useEffect((): (() => void) => {
    /** 불투명 출처의 자기 프레임에서 온 고정 문서 이동만 처리합니다. */
    const navigateGuide = (event: MessageEvent<unknown>): void => {
      if (
        event.source !== frame.current?.contentWindow ||
        event.origin !== 'null'
      )
        return;
      const input = event.data;
      if (
        !input ||
        typeof input !== 'object' ||
        !('kind' in input) ||
        input.kind !== 'wiki-user-guide-navigation' ||
        !('page' in input) ||
        (input.page !== 'index.html' && input.page !== 'reference.html') ||
        !('fragment' in input) ||
        typeof input.fragment !== 'string' ||
        input.fragment.length > 500 ||
        (input.fragment !== '' && !input.fragment.startsWith('#'))
      )
        return;
      if (
        'scene' in input &&
        typeof input.scene === 'string' &&
        /^[a-z-]{1,80}$/.test(input.scene)
      )
        lastScene.current = `#${input.scene}`;
      const fragment =
        input.fragment ||
        (input.page === 'index.html' ? lastScene.current : '');
      setEntry(`${input.page}${fragment}`);
    };
    window.addEventListener('message', navigateGuide);
    return (): void => window.removeEventListener('message', navigateGuide);
  }, []);
  return (
    <iframe
      ref={frame}
      className={styles.frame}
      src={source}
      title="LLM Wiki 화면 사용자 가이드"
      sandbox="allow-scripts allow-popups"
      referrerPolicy="no-referrer"
    />
  );
}

/** 사용자 가이드 화면입니다. 로그인 전에는 읽어 보기만, 앱 안에서는 따라 하기도 보입니다. */
export function UserGuidePage({
  standalone = false,
}: UserGuidePageProps): JSX.Element {
  if (!standalone) return <InAppGuide />;
  return (
    <section className={styles.page} data-standalone aria-label="사용자 가이드">
      <header className={styles.heading}>
        <h1>사용자 가이드</h1>
        <Link to="/documents">로그인으로 돌아가기</Link>
      </header>
      <GuideFrame />
    </section>
  );
}
