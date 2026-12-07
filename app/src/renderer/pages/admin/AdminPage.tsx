import type { JSX } from 'react';
import { Link } from 'react-router';
import { AdminArea } from '@renderer/features/manage-workspace-admin';
import { TooltipProvider } from '@renderer/shared/ui/kit';
import { WorkspacePage } from '@renderer/shared/ui/WorkspacePage';

type AdminPageProps = {
  /** 소속 공간이 없는 관리자가 배정 대기 화면에서 열었을 때 앱 틀 없이 보입니다. */
  standalone?: boolean;
};

/** 관리자 영역 화면입니다. 관리자 표시가 있는 계정만 서버가 내용을 줍니다. */
export function AdminPage({ standalone = false }: AdminPageProps): JSX.Element {
  if (!standalone)
    return (
      <WorkspacePage title="관리자">
        <AdminArea />
      </WorkspacePage>
    );
  return (
    <TooltipProvider>
      <main
        className="wiki-theme grid min-h-screen content-start gap-2 bg-background pt-6 text-foreground"
        data-wiki-theme="light"
      >
        <header className="mx-auto flex w-full max-w-page items-center gap-3 px-6">
          <h1 className="m-0 text-xl font-semibold">관리자</h1>
          <Link to="/documents" className="ml-auto text-sm text-primary">
            배정 대기 화면으로
          </Link>
        </header>
        <AdminArea standalone />
      </main>
    </TooltipProvider>
  );
}
