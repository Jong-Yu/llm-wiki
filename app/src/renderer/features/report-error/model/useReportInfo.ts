import { useEffect, useState } from 'react';
import type { RuntimeSnapshot } from '@contracts/runtime.contract';
import { readAppVersion } from '@renderer/platform/appInfo';
import { executeRuntime } from '@renderer/platform/runtime';
import { toast } from '@renderer/shared/ui/kit';
import type { ReportFrom, ReportInfoItem } from './reportInfo';

const platformNames: Readonly<Record<string, string>> = {
  darwin: 'macOS',
  win32: 'Windows',
  linux: 'Linux',
};

/** 이번 실행에서 사용자에게 보인 실패 알림 중 최근 3개의 제목입니다. */
function recentFailures(): string[] {
  return toast
    .getHistory()
    .flatMap((item: ReturnType<typeof toast.getHistory>[number]): string[] =>
      'type' in item &&
      item.type === 'error' &&
      'title' in item &&
      typeof item.title === 'string'
        ? [
            typeof item.description === 'string'
              ? `${item.title} (${item.description})`
              : item.title,
          ]
        : [],
    )
    .slice(-3)
    .reverse();
}

function clip(value: string, size: number): string {
  return value.length > size ? `${value.slice(0, size - 1)}…` : value;
}

/** 진단은 확인 항목의 이름·결과와 짧은 설명만 담습니다. 응답 본문·계정은 들어 있지 않습니다. */
function diagnostics(snapshot: RuntimeSnapshot): string {
  const checks = snapshot.checks.map(
    (check: RuntimeSnapshot['checks'][number]): string =>
      `${check.name} ${check.status}${check.detail ? ` (${clip(check.detail, 80)})` : ''}`,
  );
  return [
    `AI ${snapshot.activeProvider}${snapshot.activeModel ? ` · ${snapshot.activeModel}` : ''}`,
    ...checks,
  ].join(' · ');
}

type Loaded = { version: string | null; snapshot: RuntimeSnapshot | null };

/** 보고에 붙일 수 있는 정보를 읽기로만 모읍니다. 읽지 못한 항목은 목록에서 뺍니다. */
export function useReportInfo(from: ReportFrom | null): {
  items: readonly ReportInfoItem[];
  loading: boolean;
} {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [failures] = useState<string[]>(recentFailures);
  useEffect((): (() => void) => {
    let active = true;
    void Promise.all([
      readAppVersion().catch((): null => null),
      executeRuntime({ operation: 'read' }).catch((): null => null),
    ]).then(
      ([version, snapshot]: [string | null, RuntimeSnapshot | null]): void => {
        if (active) setLoaded({ version, snapshot });
      },
    );
    return (): void => {
      active = false;
    };
  }, []);
  const items: ReportInfoItem[] = [];
  if (loaded?.version || loaded?.snapshot) {
    const app = `LLM Wiki ${loaded.version ?? '버전 모름'}`;
    const os = loaded.snapshot
      ? (platformNames[loaded.snapshot.platform] ?? loaded.snapshot.platform)
      : null;
    const value = os ? `${app} · ${os}` : app;
    items.push({
      key: 'app',
      label: '앱 버전 · 운영체제',
      summary: value,
      detail: value,
    });
  }
  if (from)
    items.push({
      key: 'screen',
      label: '보고 전 화면',
      summary: from.screen,
      detail: `${from.screen} (${from.path})`,
    });
  if (failures.length > 0)
    items.push({
      key: 'errors',
      label: `최근 실패 알림 ${failures.length}건`,
      summary: failures[0],
      detail: failures.join(' / '),
      values: failures,
    });
  if (loaded?.snapshot) {
    const value = diagnostics(loaded.snapshot);
    items.push({
      key: 'diagnostics',
      label: '진단 정보',
      summary: clip(value, 90),
      detail: value,
    });
  }
  if (from?.screenshot)
    items.push({
      key: 'screenshot',
      label: '화면 사진',
      summary: '오류 보고를 열기 직전의 앱 화면',
      detail: '함께 보냄',
      preview: from.screenshot.preview,
      defaultOff: true,
    });
  return { items, loading: loaded === null };
}
