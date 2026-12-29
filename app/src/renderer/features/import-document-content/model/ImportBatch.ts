import type { SourceFile } from '@contracts/sources.contract';
import {
  chooseImportFiles,
  confirmImportScope,
  discardImportFile,
  findFreeTarget,
  importScopeKey,
  inspectTarget,
} from '../api/importRegistration.api';
import type {
  ExistingSource,
  ImportScope,
  TargetInspection,
} from '../api/importRegistration.api';
import { initialImportValues } from './importDocument.schema';
import { ImportRegistrationSession } from './ImportRegistrationSession';
import type { CompletedImport } from './ImportRegistrationSession';
import { importProcessingSession } from './importProcessingSessions';
import type { ImportDocumentValues } from './importDocument.schema';
import {
  baseNameFromTitle,
  targetWithNumber,
  titleFromFilename,
} from './importTargetName';

/** 같은 이름 확인 결과입니다. 겹치면 새 버전으로 올릴 원본(있을 때)과 번호 붙인 이름을 함께 둡니다. */
type BatchCheck =
  | { state: 'checking' }
  | { state: 'free' }
  | { state: 'unknown' }
  | {
      state: 'conflict';
      numbered: string | null;
      existing: ExistingSource | null;
    };
type BatchChoice = 'version' | 'rename';
type BatchPhase = 'idle' | 'uploading' | 'unknown' | 'failed' | 'done';
export type BatchRow = {
  key: string;
  file: SourceFile;
  title: string;
  /** 파일 이름에서 정한 기본 저장 이름입니다. */
  target: string;
  check: BatchCheck;
  choice: BatchChoice;
  phase: BatchPhase;
  error: string | null;
};
type BatchCompleted = {
  key: string;
  completed: CompletedImport;
  draft: ImportDocumentValues;
};
type ImportBatchSnapshot = {
  rows: readonly BatchRow[];
  rejected: readonly { filename: string; message: string }[];
  choosing: boolean;
  uploading: boolean;
  error: string | null;
  scopeInvalid: boolean;
  completed: readonly BatchCompleted[];
};

/** 이 기기의 변환기 하나를 등록 순서대로 사용합니다. */
let processingQueue: Promise<void> = Promise.resolve();

/** 여러 파일 등록 — 파일마다 같은 이름 확인·올리기·실패 처리를 그 줄 안에서 합니다. 화면을 떠나도 유지됩니다. */
export class ImportBatch {
  readonly scope: ImportScope;
  #snapshot: ImportBatchSnapshot = {
    rows: [],
    rejected: [],
    choosing: false,
    uploading: false,
    error: null,
    scopeInvalid: false,
    completed: [],
  };
  #listeners = new Set<() => void>();
  #sessions = new Map<
    string,
    { choice: BatchChoice; session: ImportRegistrationSession }
  >();

  constructor(scope: ImportScope) {
    this.scope = scope;
  }

  getSnapshot = (): ImportBatchSnapshot => this.#snapshot;
  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return (): void => {
      this.#listeners.delete(listener);
    };
  };
  #update(patch: Partial<ImportBatchSnapshot>): void {
    this.#snapshot = { ...this.#snapshot, ...patch };
    this.#listeners.forEach((listener: () => void): void => listener());
  }
  #row(key: string): BatchRow | undefined {
    return this.#snapshot.rows.find(
      (row: BatchRow): boolean => row.key === key,
    );
  }
  #patchRow(key: string, patch: Partial<BatchRow>): void {
    this.#update({
      rows: this.#snapshot.rows.map((row: BatchRow): BatchRow =>
        row.key === key ? { ...row, ...patch } : row,
      ),
    });
  }

  /** 원래 범위를 확인한 세션만 다시 열고 미확정 요청은 결과 조회까지 보존합니다. */
  revalidateScope = async (): Promise<void> => {
    if (!this.#snapshot.scopeInvalid) return;
    for (const [key, { session }] of this.#sessions) {
      if (!session.getSnapshot().scopeInvalid) continue;
      await session.revalidateScope();
      const state = session.getSnapshot();
      if (state.scopeInvalid) return;
      this.#patchRow(key, { error: state.error });
    }
    // 파일 선택 중 범위가 바뀐 경우에는 아직 등록 세션이 없습니다.
    if (await confirmImportScope(this.scope))
      this.#update({ scopeInvalid: false, error: null });
  };

  /** 네이티브 창에서 여러 파일을 고르고, 받은 파일마다 같은 이름을 확인합니다. */
  choose = async (): Promise<void> => {
    if (
      this.#snapshot.choosing ||
      this.#snapshot.uploading ||
      this.#snapshot.scopeInvalid
    )
      return;
    this.#update({ choosing: true, error: null });
    const result = await chooseImportFiles(this.scope);
    if (!result.ok) {
      this.#update({
        choosing: false,
        error: result.message,
        scopeInvalid: result.scopeChanged,
      });
      return;
    }
    const added: BatchRow[] = result.files.map((file: SourceFile): BatchRow => {
      const title = titleFromFilename(file.filename);
      return {
        key: file.fileId,
        file,
        title,
        target: targetWithNumber(baseNameFromTitle(title), 1),
        check: { state: 'checking' },
        choice: 'rename',
        phase: 'idle',
        error: null,
      };
    });
    this.#update({
      choosing: false,
      rows: [...this.#snapshot.rows, ...added],
      rejected: result.rejected,
    });
    // 앞 줄부터 차례로 확인해야 묶음 안에서 같은 이름이 겹칠 때 뒤 줄에 번호가 붙습니다.
    for (const row of added) await this.#inspect(row.key);
  };

  /** 다른 줄이 쓰기로 한 저장 이름입니다. 같은 묶음 안에서 이름이 겹치지 않게 합니다. */
  #taken(except: string): Set<string> {
    const taken = new Set<string>();
    for (const row of this.#snapshot.rows) {
      if (row.key === except) continue;
      const target = this.#resolvedTarget(row);
      if (target) taken.add(target);
      // 나중에 ‘다른 이름으로’를 고를 수 있으므로 붙일 번호도 비워 둡니다.
      if (row.check.state === 'conflict' && row.check.numbered)
        taken.add(row.check.numbered);
    }
    return taken;
  }
  #resolvedTarget(row: BatchRow): string | null {
    if (row.check.state === 'free') return row.target;
    // 이름을 아직 확인하지 못해 고를 단추도 보이지 않는 줄은 올리지 않습니다.
    if (row.check.state !== 'conflict' || !row.check.numbered) return null;
    // 같은 원본으로 만든 문서만 이어 씁니다. 저장하기 전에 바뀐 곳을 보이고 확인을 받습니다.
    const linked =
      row.choice === 'version' ? row.check.existing?.document : null;
    return linked ?? row.check.numbered;
  }

  /** 저장 이름이 이미 있거나 같은 묶음의 앞 줄과 겹치는지 읽기로만 확인합니다. */
  #inspect = async (key: string): Promise<void> => {
    const row = this.#row(key);
    if (!row || row.phase !== 'idle') return;
    this.#patchRow(key, { check: { state: 'checking' } });
    const base = baseNameFromTitle(row.title);
    const taken = this.#taken(key);
    const inspection: TargetInspection = taken.has(row.target)
      ? { state: 'exists', source: null }
      : await inspectTarget(this.scope, row.target, row.title);
    if (!this.#row(key)) return;
    // 다른 파일 선택이나 재확인이 먼저 끝났으면 이미 예약된 이름을 다시 배정합니다.
    if (inspection.state === 'free' && this.#taken(key).has(row.target))
      return this.#inspect(key);
    if (inspection.state !== 'exists') {
      this.#patchRow(key, { check: { state: inspection.state } });
      return;
    }
    const numbered = await findFreeTarget(
      this.scope,
      base,
      targetWithNumber,
      this.#taken(key),
    );
    if (!this.#row(key)) return;
    if (numbered && this.#taken(key).has(numbered)) return this.#inspect(key);
    // 같은 원본의 같은 판본을 두 줄에서 동시에 교체하지 않습니다.
    const existing = this.#snapshot.rows.some(
      (other: BatchRow): boolean =>
        other.choice === 'version' &&
        other.check.state === 'conflict' &&
        other.check.existing?.replacement.sourceId ===
          inspection.source?.replacement.sourceId,
    )
      ? null
      : inspection.source;
    this.#patchRow(key, {
      check: { state: 'conflict', numbered, existing },
      choice: existing ? 'version' : 'rename',
    });
  };
  recheck = (key: string): void => {
    const check = this.#row(key)?.check;
    if (
      check?.state === 'unknown' ||
      (check?.state === 'conflict' && !check.numbered)
    )
      void this.#inspect(key);
  };

  /** 아직 올리지 않은 줄만 뺄 수 있습니다. */
  remove = (key: string): void => {
    const row = this.#row(key);
    if (!row || row.phase === 'uploading' || row.phase === 'done') return;
    if (row.phase === 'unknown') return;
    this.#sessions.delete(key);
    discardImportFile(this.scope, row.file);
    this.#update({
      rows: this.#snapshot.rows.filter(
        (item: BatchRow): boolean => item.key !== key,
      ),
    });
  };
  setChoice = (key: string, choice: BatchChoice): void => {
    const row = this.#row(key);
    if (!row || row.phase === 'uploading' || row.phase === 'done') return;
    if (row.phase === 'unknown') return;
    this.#patchRow(key, { choice });
  };

  /** 등록을 누를 수 있는지입니다. 확인 중이거나 이름을 정하지 못한 줄이 있으면 기다립니다. */
  ready(): boolean {
    const pending = this.#snapshot.rows.filter(
      (row: BatchRow): boolean => row.phase === 'idle',
    );
    return (
      pending.length > 0 &&
      !this.#snapshot.scopeInvalid &&
      !this.#snapshot.uploading &&
      pending.every((row: BatchRow): boolean => {
        const target = this.#resolvedTarget(row);
        return target !== null && !this.#taken(row.key).has(target);
      })
    );
  }

  /** 아직 올리지 않은 줄을 차례로 올립니다. 실패한 줄은 그 줄의 ‘이 파일만 다시’로 따로 올립니다. */
  submitAll = async (): Promise<void> => {
    if (!this.ready()) return;
    this.#update({ uploading: true, error: null });
    for (const row of this.#snapshot.rows) {
      if (row.phase !== 'idle') continue;
      await this.#upload(row.key);
      if (this.#snapshot.scopeInvalid) break;
    }
    this.#update({ uploading: false });
  };
  /** 실패한 파일만 다시 올리거나, 결과를 모르는 요청은 다시 보내지 않고 결과만 확인합니다. */
  retry = async (key: string): Promise<void> => {
    const row = this.#row(key);
    if (!row || this.#snapshot.uploading || this.#snapshot.scopeInvalid) return;
    this.#update({ uploading: true, error: null });
    if (row.phase === 'failed') await this.#upload(key);
    else if (row.phase === 'unknown') {
      const entry = this.#sessions.get(key);
      if (entry) {
        this.#patchRow(key, { phase: 'uploading' });
        await entry.session.check();
        this.#settle(key, entry.session);
      }
    }
    this.#update({ uploading: false });
  };

  async #upload(key: string): Promise<void> {
    const row = this.#row(key);
    if (!row) return;
    const target = this.#resolvedTarget(row);
    if (!target || this.#taken(key).has(target)) {
      this.#patchRow(key, {
        phase: 'failed',
        error:
          '저장할 이름을 정하지 못했습니다. 같은 이름 확인을 다시 해 주세요.',
      });
      return;
    }
    const version =
      row.choice === 'version' &&
      row.check.state === 'conflict' &&
      row.check.existing
        ? row.check.existing
        : null;
    let entry = this.#sessions.get(key);
    if (!entry || entry.choice !== row.choice) {
      entry = {
        choice: row.choice,
        session: new ImportRegistrationSession(
          this.scope,
          version?.replacement ?? null,
        ),
      };
      this.#sessions.set(key, entry);
    }
    const session = entry.session;
    session.adoptFile(row.file);
    this.#patchRow(key, { phase: 'uploading', error: null });
    await session.submit({
      ...initialImportValues(this.scope.canExtract),
      kind: 'file',
      fileId: row.file.fileId,
      title: version ? version.replacement.title : row.title,
      targetDocument: target,
    });
    this.#settle(key, session);
  }

  /** 등록 결과를 줄에 반영합니다. 끝난 등록은 변환·추출 차례에 넣습니다. */
  #settle(key: string, session: ImportRegistrationSession): void {
    const state = session.getSnapshot();
    if (state.completed) {
      const completed = state.completed;
      const draft = state.draft;
      this.#patchRow(key, { phase: 'done', error: null });
      this.#update({
        completed: [...this.#snapshot.completed, { key, completed, draft }],
      });
      if (this.scope.canPrepare)
        processingQueue = processingQueue
          .then((): Promise<void> =>
            importProcessingSession(this.scope, completed, draft).beginBatch(),
          )
          // 실패는 해당 문서의 처리 상태에 남습니다. 뒤 문서의 처리는 계속합니다.
          .catch((): void => undefined);
      return;
    }
    if (state.scopeInvalid)
      this.#update({ scopeInvalid: true, error: state.error });
    this.#patchRow(key, {
      phase: state.requestId ? 'unknown' : 'failed',
      error: state.notice || state.error || '서버에 저장하지 못했습니다.',
    });
  }
}

const batches = new Map<string, ImportBatch>();
/** 같은 작업 공간에서 등록 화면에 다시 들어오면 고른 파일과 진행 상태를 이어 봅니다. */
export function importBatch(scope: ImportScope): ImportBatch {
  const key = importScopeKey(scope);
  const existing = batches.get(key);
  if (existing) return existing;
  const created = new ImportBatch(scope);
  batches.set(key, created);
  return created;
}
/** 모두 등록한 뒤에는 다음 등록을 빈 목록으로 시작합니다. */
export function resetImportBatch(scope: ImportScope): ImportBatch {
  const created = new ImportBatch(scope);
  batches.set(importScopeKey(scope), created);
  return created;
}
