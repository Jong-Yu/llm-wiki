import { Button } from '@renderer/shared/ui/Button';
import { useEffect, useSyncExternalStore } from 'react';
import type { JSX } from 'react';
import { Link, useNavigate } from 'react-router';
import { useWorkspaceActivity } from '@renderer/shared/lib/workspaceActivity';
import { documentTaskPath } from '@renderer/shared/lib/workflowNavigation';
import type { ImportProcessingSession } from '../model/ImportProcessingSession';
import styles from './ImportDocumentContent.module.scss';

type RegisteredTaskProps = {
  session: ImportProcessingSession;
  onLeave: () => void;
};

/** 등록 요청이 만든 작업으로 이동하며 다시 등록 화면을 열면 새 입력을 제공합니다. */
export function RegisteredTask({
  session,
  onLeave,
}: RegisteredTaskProps): JSX.Element {
  const snapshot = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const active = useWorkspaceActivity();
  const navigate = useNavigate();
  useEffect((): void => {
    if (!active || !snapshot.taskId) return;
    void navigate(documentTaskPath(snapshot.taskId), {
      replace: true,
      state: { workflowReturnTo: '/documents' },
    });
    onLeave();
  }, [active, navigate, onLeave, snapshot.taskId]);
  return (
    <section
      className={styles.notice}
      role={snapshot.error ? 'alert' : 'status'}
    >
      <p>
        {snapshot.error ?? '원본을 보관했습니다. 등록을 계속하고 있습니다…'}
      </p>
      {snapshot.error && (
        <Button
          disabled={snapshot.busy || snapshot.scopeInvalid}
          onClick={(): void => {
            void session.begin();
          }}
        >
          등록 계속
        </Button>
      )}
      <Link to="/documents">문서 목록</Link>
    </section>
  );
}
