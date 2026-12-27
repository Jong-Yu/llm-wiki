import type { AiActivity } from '@contracts/aiSessions.contract';
import type { ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { access } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { AnalysisContext, ConnectionService } from './ConnectionService';
import { aiArguments, personalAi } from './personalAi';
import type { PersonalAi } from './personalAi';
import {
  assertPersonalRuntime,
  createPrivateExecution,
  observePersonalProcess,
  personalRuntimePaths,
  runningActivities,
  spawnPersonalProcess,
  stopPersonalProcess,
} from './personalProcess';
import type { PersonalRuntime } from './personalProcess';

type TopicWikiRuntime = PersonalRuntime & {
  ai: PersonalAi;
  privateRoot: string;
};
type Running = {
  context: AnalysisContext;
  child: ChildProcess;
  closed: Promise<void>;
  stopping: boolean;
  activity: AiActivity;
};

/** 문서 분석과 같은 개인 실행기와 AI 설정을 씁니다. */
async function defaultRuntime(): Promise<TopicWikiRuntime> {
  const { app } = await import('electron');
  const runtime = personalRuntimePaths();
  await access(runtime.python);
  await access(join(runtime.projectRoot, 'tools/topic_wiki_sync_cli.py'));
  return {
    ...runtime,
    ai: await personalAi('analysis'),
    privateRoot: join(app.getPath('userData'), 'topic-wiki'),
  };
}

/** 문서 등록이 끝나면 개인 AI로 작업 공간의 주제별 위키를 바뀐 만큼 다시 씁니다. */
export class TopicWikiService {
  readonly #connection: Pick<
    ConnectionService,
    'isAnalysisCurrent' | 'onScopeChanged'
  >;
  readonly #registering: () => boolean;
  readonly #runtime: () => Promise<TopicWikiRuntime>;
  #running: Running | null = null;
  #starting: Promise<void> | null = null;
  // 도는 중에 또 등록이 끝나면 그 문서까지 담도록 한 번 더 돕니다.
  #again: AnalysisContext | null = null;
  #epoch = 0;

  constructor(
    connection: Pick<ConnectionService, 'isAnalysisCurrent' | 'onScopeChanged'>,
    registering: () => boolean,
    runtime: () => Promise<TopicWikiRuntime> = defaultRuntime,
  ) {
    this.#connection = connection;
    this.#registering = registering;
    this.#runtime = runtime;
    connection.onScopeChanged((): void => {
      void this.shutdown();
    });
  }

  /** 여러 문서를 함께 등록하면 마지막 문서가 끝난 뒤 한 번만 시작합니다. */
  refresh(context: AnalysisContext): void {
    if (this.#registering() || !this.#connection.isAnalysisCurrent(context))
      return;
    if (this.#running || this.#starting) {
      this.#again = context;
      return;
    }
    const starting = this.#start(context, this.#epoch)
      .catch((): void => {
        // 위키를 못 만들어도 등록한 문서는 그대로입니다. 다음 등록 때 다시 시도합니다.
      })
      .finally((): void => {
        if (this.#starting === starting) this.#starting = null;
      });
    this.#starting = starting;
  }

  async #start(context: AnalysisContext, epoch: number): Promise<void> {
    const runtime = await this.#runtime();
    await assertPersonalRuntime(runtime);
    const execution = await createPrivateExecution(
      runtime,
      runtime.privateRoot,
      context.token,
    );
    let child: ChildProcess;
    try {
      if (epoch !== this.#epoch || !this.#connection.isAnalysisCurrent(context))
        throw new Error('scope_changed');
      child = spawnPersonalProcess(runtime, [
        '-B',
        '-m',
        'tools.topic_wiki_sync_cli',
        '--server',
        context.active.serverUrl.replace(/\/api\/v1\/$/, ''),
        '--tenant',
        context.selection.tenant,
        '--profile',
        context.selection.profile,
        '--token-file',
        execution.tokenFile,
        // 끝난 단계를 실행 폴더 밖에 두어 멈춘 뒤에도 이어서 씁니다.
        '--cache',
        join(dirname(runtime.privateRoot), 'topic-wiki-cache'),
        ...aiArguments(runtime.ai),
      ]);
    } catch (error: unknown) {
      await execution.cleanupAuth();
      throw error;
    }
    const running: Running = {
      context,
      child,
      stopping: false,
      activity: {
        kind: 'topic_wiki',
        id: randomUUID().replaceAll('-', ''),
        connectionId: context.active.connectionId,
        status: 'running',
        startedAt: new Date().toISOString(),
      },
      closed: Promise.resolve(),
    };
    this.#running = running;
    running.closed = observePersonalProcess(child, {
      onClose: (): void => {},
      cleanup: (): Promise<void> => execution.cleanupAuth(),
      onCleanupError: (): void => {},
      onFinished: (): void => {
        if (this.#running === running) this.#running = null;
        const again = this.#again;
        this.#again = null;
        if (again && !running.stopping) this.refresh(again);
      },
    });
  }

  /** 사용자가 고른 실행만 멈춥니다. 끝난 단계는 남아 다음에 이어집니다. */
  async stop(connectionId: string, id: string): Promise<boolean> {
    const running = this.#running;
    if (
      !running ||
      running.activity.id !== id ||
      running.activity.connectionId !== connectionId
    )
      return false;
    running.stopping = true;
    await stopPersonalProcess(running.child, running.closed);
    return true;
  }

  /** 공개 활동에는 문서 이름이나 인증정보를 담지 않습니다. */
  activities(): AiActivity[] {
    return runningActivities(
      this.#running ? [this.#running] : [],
      (context: AnalysisContext): boolean =>
        this.#connection.isAnalysisCurrent(context),
    );
  }

  /** 시작 준비 중인 실행도 종료 확인에 포함합니다. */
  get activeCount(): number {
    return this.#running || this.#starting ? 1 : 0;
  }

  /** 연결이 바뀌거나 앱을 끌 때 실행과 임시 인증 파일을 정리합니다. */
  async shutdown(): Promise<void> {
    this.#epoch += 1;
    this.#again = null;
    await this.#starting;
    const running = this.#running;
    if (!running) return;
    running.stopping = true;
    await stopPersonalProcess(running.child, running.closed);
  }
}
