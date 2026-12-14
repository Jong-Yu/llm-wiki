import { useState } from 'react';
import type { JSX } from 'react';
import { ArrowRightIcon, FolderOpenIcon, Loader2Icon } from 'lucide-react';
import type { WorkspaceMembership } from '@contracts/connection.contract';
import { connectionGateway } from '@renderer/platform/connection';
import { Alert, AlertDescription, AlertTitle } from '@renderer/shared/ui/kit';

type WorkspacePickerProps = {
  connectionId: string;
  description: string;
  workspaces: readonly WorkspaceMembership[];
};

/**
 * 시안 FR-05: 작업 공간이 정해지지 않았으면 본문에서 바로 고르게 합니다.
 * 고르면 main이 접근 범위를 확인하고, 실패하면 이 목록을 그대로 둡니다.
 */
export function WorkspacePicker({
  connectionId,
  description,
  workspaces,
}: WorkspacePickerProps): JSX.Element {
  const [opening, setOpening] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);

  const open = async (workspace: WorkspaceMembership): Promise<void> => {
    setOpening(workspace.id);
    setFailed(null);
    let ok = false;
    try {
      const result = await connectionGateway.selectWorkspace({
        connectionId,
        tenant: workspace.id,
        profile: workspace.defaultProfile,
      });
      ok = result.ok;
    } catch {
      ok = false;
    }
    setOpening(null);
    if (!ok) setFailed(workspace.displayName || '이름 없는 작업 공간');
  };

  return (
    <section
      className="mx-auto grid w-full max-w-md gap-4 pt-10"
      aria-labelledby="workspace-picker-title"
    >
      <div className="grid gap-1">
        <h1 id="workspace-picker-title" className="m-0 text-xl font-semibold">
          어느 작업 공간을 열까요?
        </h1>
        <p className="m-0 text-sm text-muted-foreground">{description}</p>
      </div>
      {failed && (
        <Alert variant="destructive" role="alert">
          <AlertTitle>‘{failed}’을 열지 못했습니다</AlertTitle>
          <AlertDescription>잠시 뒤 다시 골라 주세요.</AlertDescription>
        </Alert>
      )}
      <ul className="m-0 grid list-none gap-2 p-0">
        {workspaces.map((workspace: WorkspaceMembership): JSX.Element => (
          <li key={workspace.id}>
            <button
              type="button"
              data-slot="workspace-card"
              className="focus-ring flex w-full items-center gap-3 rounded-lg border bg-card px-4 py-3 text-left hover:border-primary hover:bg-primary-soft/40 disabled:opacity-60"
              disabled={opening !== null}
              onClick={(): void => void open(workspace)}
            >
              <FolderOpenIcon
                className="size-5 shrink-0 text-muted-foreground"
                aria-hidden="true"
              />
              <span className="min-w-0 flex-1 truncate text-sm font-medium">
                {workspace.displayName || '이름 없는 작업 공간'}
              </span>
              {opening === workspace.id ? (
                <Loader2Icon
                  className="size-4 animate-spin text-muted-foreground"
                  aria-label="여는 중"
                />
              ) : (
                <ArrowRightIcon
                  className="size-4 text-muted-foreground"
                  aria-hidden="true"
                />
              )}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
