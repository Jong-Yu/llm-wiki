import { writeFile } from 'node:fs/promises';

/** 한 번에 하나만 도는 개인 실행의 취소와 종료 대기를 맡습니다. */
export class SingleRun {
  #controller: AbortController | null = null;
  #cancelRequested = false;
  #settled: Promise<void> = Promise.resolve();
  #release: () => void = (): void => {};
  /** 실행기가 스스로 멈추도록 알릴 파일의 위치입니다. */
  cancelFile: string | null = null;

  get running(): boolean {
    return this.#controller !== null;
  }

  /** 끝난 뒤에도 마지막 실행이 취소됐는지 확인할 수 있습니다. */
  get cancelled(): boolean {
    return this.#cancelRequested;
  }

  /** 새 실행을 시작합니다. 받은 신호의 취소도 이 실행에 전달합니다. */
  begin(signal?: AbortSignal): AbortSignal {
    const controller = new AbortController();
    this.#controller = controller;
    this.#cancelRequested = false;
    let finish: () => void = (): void => {};
    this.#settled = new Promise<void>((done: () => void): void => {
      finish = done;
    });
    const cancel = (): void => {
      void this.cancel();
    };
    signal?.addEventListener('abort', cancel);
    this.#release = (): void => {
      signal?.removeEventListener('abort', cancel);
      this.#controller = null;
      this.cancelFile = null;
      finish();
    };
    return controller.signal;
  }

  /** 인증 정리까지 마친 뒤 부르면 종료를 기다리던 곳이 이어집니다. */
  end(): void {
    this.#release();
  }

  /** 멈춤 파일을 먼저 남기고 같은 실행의 프로세스만 종료합니다. */
  async cancel(): Promise<void> {
    const controller = this.#controller;
    if (!controller) return;
    this.#cancelRequested = true;
    // 멈춤 파일을 남기지 못해도 바로 뒤에서 프로세스를 직접 멈춥니다.
    if (this.cancelFile)
      await writeFile(this.cancelFile, '', { mode: 0o600 }).catch(
        (): void => {},
      );
    controller.abort();
  }

  /** 앱 종료·범위 변경은 실행과 인증 정리가 끝날 때까지 기다립니다. */
  async stop(): Promise<void> {
    const settled = this.#settled;
    await this.cancel();
    await settled;
  }
}
