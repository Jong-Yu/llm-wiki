import type { JSX } from 'react';
import { useNavigate } from 'react-router';
import { Tabs, TabsList, TabsTrigger } from '@renderer/shared/ui/kit';

type DocumentTaskTabsProps = {
  value: 'now' | 'log';
  nowPath: string;
  logPath: string;
  state?: unknown;
  /** 불러오는 중에는 자리만 잡고 누를 수 없게 둡니다. */
  disabled?: boolean;
};

/** 시안 JB-01: ‘현재 작업 / 처리 기록’ 탭. 각 탭은 자기 주소를 가지므로 고르면 그 화면으로 옮깁니다(D-186). */
export function DocumentTaskTabs({
  value,
  nowPath,
  logPath,
  state,
  disabled = false,
}: DocumentTaskTabsProps): JSX.Element {
  const navigate = useNavigate();
  return (
    <Tabs
      value={value}
      onValueChange={(next: string): void => {
        if (next === value) return;
        void navigate(next === 'log' ? logPath : nowPath, { state });
      }}
    >
      <TabsList>
        <TabsTrigger value="now" className="text-sm" disabled={disabled}>
          현재 작업
        </TabsTrigger>
        <TabsTrigger value="log" className="text-sm" disabled={disabled}>
          처리 기록
        </TabsTrigger>
      </TabsList>
    </Tabs>
  );
}
