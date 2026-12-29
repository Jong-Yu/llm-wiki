import { useEffect, useState } from 'react';
import type { JSX } from 'react';
import { DownloadIcon } from 'lucide-react';
import { installUpdate, readUpdateStatus } from '@renderer/platform/update';
import type { UpdateStatus } from '@contracts/update.contract';

/** 내려받기가 끝난 새 버전을 알리고 다시 시작해 설치합니다. */
export function UpdateButton(): JSX.Element | null {
  const [update, setUpdate] = useState<UpdateStatus>({ state: 'idle' });
  const [installing, setInstalling] = useState<boolean>(false);
  // 내려받기가 끝나면 단추를 보여 주기 위해 주기적으로 상태를 읽습니다.
  useEffect((): (() => void) => {
    let active = true;
    const refresh = (): void => {
      void readUpdateStatus()
        .then((next: UpdateStatus): void => {
          if (active) setUpdate(next);
        })
        // 업데이트 표시는 보조 정보입니다. 다음 주기에 다시 읽습니다.
        .catch((): void => undefined);
    };
    refresh();
    const timer = window.setInterval(refresh, 30_000);
    return (): void => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);
  if (update.state !== 'ready') return null;
  return (
    <button
      type="button"
      data-slot="update-chip"
      className="focus-ring inline-flex h-6 items-center gap-1 rounded-full border border-input/60 bg-background px-2 text-xs font-medium text-primary shadow-sm hover:bg-accent disabled:opacity-60"
      disabled={installing}
      onClick={(): void => {
        setInstalling(true);
        void installUpdate().catch((): void => setInstalling(false));
      }}
    >
      <DownloadIcon className="size-3" aria-hidden="true" />
      {installing
        ? '업데이트 중'
        : `새 버전 ${update.version ?? ''} · 다시 시작`}
    </button>
  );
}
