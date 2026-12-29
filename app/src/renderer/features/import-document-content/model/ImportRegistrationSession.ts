import { sameAccess } from '@contracts/connection.contract';
import type {
  SourceFile,
  SourceRegistrationRecord,
  SourceRegistrationRequest,
  SourceRegistrationResult,
} from '@contracts/sources.contract';
import {
  checkImport,
  checkTargetExistence,
  chooseImportFile,
  discardImportFile,
  confirmImportScope,
  findFreeTarget,
  inspectTarget,
  importScopeKey,
  submitImport,
} from '../api/importRegistration.api';
import type {
  ImportReplacement,
  ImportScope,
  TargetInspection,
} from '../api/importRegistration.api';
import {
  importDocumentSchema,
  initialImportValues,
} from './importDocument.schema';
import { baseNameFromTitle, targetWithNumber } from './importTargetName';
import type { ImportDocumentValues } from './importDocument.schema';

export type CompletedImport = Extract<
  SourceRegistrationRecord,
  { state: 'complete' }
>;
type ImportRegistrationSnapshot = {
  draft: ImportDocumentValues;
  nameCheck:
    | { status: 'checking' }
    | { status: 'error'; message: string }
    | { status: 'conflict'; values: ImportDocumentValues; numbered: string }
    | null;
  file: SourceFile | null;
  busy: boolean;
  requestId: string | null;
  completed: CompletedImport | null;
  error: string | null;
  errorStage: 'file' | 'upload' | 'receipt' | null;
  scopeInvalid: boolean;
  foreignRequest: boolean;
  notice: string;
};

/** 라우트 이동 중에도 같은 범위의 초안과 미확정 요청을 보존합니다. */
export class ImportRegistrationSession {
  readonly scope: ImportScope;
  readonly replacement: ImportReplacement | null;
  #snapshot: ImportRegistrationSnapshot;
  #listeners = new Set<() => void>();
  constructor(
    scope: ImportScope,
    replacement: ImportReplacement | null = null,
  ) {
    this.scope = scope;
    this.replacement = replacement;
    this.#snapshot = {
      draft: initialImportValues(scope.canExtract),
      nameCheck: null,
      file: null,
      busy: false,
      requestId: null,
      completed: null,
      error: null,
      errorStage: null,
      scopeInvalid: false,
      foreignRequest: false,
      notice: '',
    };
  }
  /** React의 외부 저장소 계약에 안정된 snapshot을 제공합니다. */
  getSnapshot = (): ImportRegistrationSnapshot => this.#snapshot;
  /** 화면이 사라져도 진행 중인 요청은 세션에 남겨 중복 등록을 막습니다. */
  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return (): void => {
      this.#listeners.delete(listener);
    };
  };
  /** 한 변경을 구독자에게 원자적으로 전달합니다. */
  #update(patch: Partial<ImportRegistrationSnapshot>): void {
    this.#snapshot = { ...this.#snapshot, ...patch };
    this.#listeners.forEach((listener: () => void): void => listener());
  }
  /** 입력 변경은 전송 중이거나 미확정인 요청의 본문을 바꾸지 않습니다. */
  updateDraft = (draft: ImportDocumentValues): void => {
    if (
      this.#snapshot.busy ||
      this.#snapshot.requestId ||
      this.#snapshot.completed
    )
      return;
    this.#update({ draft, nameCheck: null });
  };
  /** 폼이 다시 열려도 초안과 조회 요청이 모두 그대로일 때만 이름 확인 결과를 사용합니다. */
  checkAndSubmit = async (
    draft: ImportDocumentValues,
    values: ImportDocumentValues,
  ): Promise<boolean> => {
    const state = this.#snapshot;
    if (
      state.draft !== draft ||
      state.nameCheck?.status === 'checking' ||
      state.busy ||
      state.requestId ||
      state.completed ||
      state.scopeInvalid
    )
      return false;
    const base = baseNameFromTitle(values.title);
    const resolved = { ...values, targetDocument: targetWithNumber(base, 1) };
    const check = { status: 'checking' } as const;
    this.#update({ nameCheck: check });
    const inspection: TargetInspection = this.replacement
      ? await inspectTarget(this.scope, resolved.targetDocument)
      : {
          state: await checkTargetExistence(
            this.scope,
            resolved.targetDocument,
          ),
          source: null,
        };
    if (this.#snapshot.nameCheck !== check || this.#snapshot.draft !== draft)
      return false;
    const existence = inspection.state;
    // 같은 원본으로 만든 문서는 새 파일로 이어 씁니다. 저장하기 전에 바뀐 곳을 보이고 확인을 받습니다.
    const linked =
      inspection.state === 'exists' &&
      !!inspection.source?.document &&
      inspection.source.replacement.sourceId === this.replacement?.sourceId;
    if (existence === 'free' || linked) {
      await this.submit(resolved);
      // 요청을 만들기 전 입력 검증에서 멈춘 경우도 확인 중 상태를 해제합니다.
      if (this.#snapshot.nameCheck === check) this.#update({ nameCheck: null });
      return this.#snapshot.completed !== null;
    }
    const numbered =
      existence === 'exists'
        ? await findFreeTarget(this.scope, base, targetWithNumber)
        : null;
    if (this.#snapshot.nameCheck !== check || this.#snapshot.draft !== draft)
      return false;
    this.#update({
      nameCheck: numbered
        ? { status: 'conflict', values: resolved, numbered }
        : {
            status: 'error',
            message:
              existence === 'exists'
                ? '같은 이름의 문서가 있고 번호를 붙일 이름을 확인하지 못했습니다. 잠시 뒤 다시 시도해 주세요.'
                : '저장할 이름을 확인하지 못했습니다. 잠시 뒤 다시 시도해 주세요.',
          },
    });
    return false;
  };
  /** 번호를 붙여 등록하지 않으면 입력한 초안만 남깁니다. */
  dismissConflict = (): void => {
    if (this.#snapshot.nameCheck?.status === 'conflict')
      this.#update({ nameCheck: null });
  };
  /** 원래 범위로 돌아온 경우에만 차단을 해제하며 미확정 요청은 그대로 유지합니다. */
  revalidateScope = async (): Promise<void> => {
    if (this.#snapshot.busy || !(await confirmImportScope(this.scope))) return;
    this.#update({
      scopeInvalid: false,
      error: this.#snapshot.requestId
        ? '원래 등록 요청의 결과를 확인해 주세요.'
        : null,
    });
  };
  /** 파일을 바꿀 때 사용자 제목과 붙여넣기 초안은 보존합니다. */
  chooseFile = async (): Promise<SourceFile | null> => {
    if (
      this.#snapshot.busy ||
      this.#snapshot.requestId ||
      this.#snapshot.completed ||
      this.#snapshot.scopeInvalid
    )
      return null;
    this.#update({
      busy: true,
      error: null,
      errorStage: null,
      nameCheck: null,
    });
    const result = await chooseImportFile(this.scope);
    if (!result.ok) {
      this.#failure(result.error, 'file', false);
      return null;
    }
    if (result.data && this.#snapshot.file)
      discardImportFile(this.scope, this.#snapshot.file);
    this.#update({
      busy: false,
      ...(result.data ? { file: result.data } : {}),
    });
    return result.data;
  };
  /** 여러 파일 고르기에서 이미 받은 파일을 이 등록의 파일로 정합니다. */
  adoptFile = (file: SourceFile): void => {
    if (
      this.#snapshot.busy ||
      this.#snapshot.requestId ||
      this.#snapshot.completed
    )
      return;
    this.#update({
      file,
      nameCheck: null,
      draft: { ...this.#snapshot.draft, kind: 'file', fileId: file.fileId },
    });
  };
  /** 명시 등록은 고정 scope와 한 요청 ID로 한 번만 보냅니다. */
  submit = async (draft: ImportDocumentValues): Promise<void> => {
    if (
      this.#snapshot.busy ||
      this.#snapshot.requestId ||
      this.#snapshot.completed ||
      this.#snapshot.scopeInvalid ||
      !this.scope.canRegister ||
      !this.scope.canPrepare
    )
      return;
    const parsed = importDocumentSchema.safeParse(draft);
    if (!parsed.success) return;
    if (this.replacement && parsed.data.kind !== 'file') return;
    const requestId = crypto.randomUUID().replaceAll('-', '');
    const {
      userId,
      tenant,
      profileId,
      accessRevision,
      policyRevision,
      connectionId,
    } = this.scope;
    const base = {
      connectionId,
      requestId,
      expectedScope: {
        userId,
        tenant,
        profileId,
        accessRevision,
        policyRevision,
      },
      title: parsed.data.title,
      ...(this.replacement
        ? {
            target: {
              sourceId: this.replacement.sourceId,
              expectedRegistrationRevision:
                this.replacement.expectedRegistrationRevision,
            },
          }
        : {}),
    };
    const request: SourceRegistrationRequest =
      parsed.data.kind === 'file'
        ? { ...base, kind: 'file', fileId: parsed.data.fileId }
        : { ...base, kind: 'text', format: 'md', content: parsed.data.content };
    this.#update({
      draft: parsed.data,
      nameCheck: null,
      requestId,
      busy: true,
      error: null,
      errorStage: null,
      notice: '',
      foreignRequest: false,
    });
    this.#apply(await submitImport(this.scope, request), false);
  };
  /** 미확정 요청을 조회하는 중 오류가 나도 잠금을 해제하지 않습니다. */
  check = async (): Promise<void> => {
    const requestId = this.#snapshot.requestId;
    if (!requestId || this.#snapshot.busy || this.#snapshot.scopeInvalid)
      return;
    this.#update({ busy: true, error: null });
    this.#apply(await checkImport(this.scope, requestId), true);
  };
  /** 서버 영수증의 원래 요청과 접근 범위를 확인한 뒤에만 완료로 표시합니다. */
  #apply(result: SourceRegistrationResult, checking: boolean): void {
    if (!result.ok) {
      this.#failure(result.error, checking ? 'receipt' : 'upload', checking);
      return;
    }
    const record = result.data;
    const { scope } = this;
    if (
      record.connectionId !== scope.connectionId ||
      record.requestId !== this.#snapshot.requestId ||
      !sameAccess(record.access, scope)
    ) {
      this.#failure(
        {
          code: 'outcome_unknown',
          message:
            '등록 확인 결과이 원래 요청과 일치하지 않습니다. 다시 등록하지 않고 상태 확인을 유지합니다.',
        },
        'receipt',
        true,
      );
      return;
    }
    if (record.state === 'pending_reconcile') {
      this.#update({
        busy: false,
        errorStage: 'receipt',
        error:
          '원본 등록을 조정 중입니다. 같은 요청의 확인 결과를 다시 확인해 주세요.',
      });
      return;
    }
    if (
      this.replacement &&
      !this.#snapshot.foreignRequest &&
      (record.item.sourceId !== this.replacement.sourceId ||
        record.item.sourceVersion === this.replacement.sourceVersion)
    ) {
      this.#failure(
        {
          code: 'outcome_unknown',
          message:
            '교체 결과가 원래 문서의 새 판본과 일치하지 않습니다. 같은 요청의 결과 확인을 유지합니다.',
        },
        'receipt',
        true,
      );
      return;
    }
    if (this.#snapshot.foreignRequest) {
      this.#update({
        requestId: null,
        busy: false,
        error: null,
        errorStage: null,
        foreignRequest: false,
        notice: `이전 요청의 “${record.item.title}” 원본 보관을 확인했습니다. 현재 입력은 아직 등록되지 않았습니다. 내용을 확인하고 등록해 주세요.`,
      });
      return;
    }
    this.#update({
      completed: record,
      requestId: null,
      busy: false,
      error: null,
      errorStage: null,
    });
  }
  /** 실패 종류에 따라 미확정 잠금과 범위 차단을 별도로 유지합니다. */
  #failure(
    error: Extract<SourceRegistrationResult, { ok: false }>['error'],
    stage: ImportRegistrationSnapshot['errorStage'],
    checking: boolean,
  ): void {
    const scopeInvalid =
      error.status === 401 ||
      error.status === 403 ||
      [
        'scope_changed_before_write',
        'scope_changed',
        'connection_changed',
        'subject_changed',
        'access_changed',
      ].includes(error.code);
    const unknown =
      checking ||
      [
        'scope_changed',
        'connection_changed',
        'subject_changed',
        'outcome_unknown',
        'registration_unresolved',
        'request_conflict',
      ].includes(error.code);
    const foreignRequest =
      this.#snapshot.foreignRequest ||
      (error.code === 'registration_unresolved' &&
        !!error.requestId &&
        error.requestId !== this.#snapshot.requestId);
    this.#update({
      busy: false,
      error: error.message,
      errorStage: stage,
      scopeInvalid,
      foreignRequest,
      requestId: unknown ? (error.requestId ?? this.#snapshot.requestId) : null,
    });
  }
}

const sessions = new Map<string, ImportRegistrationSession>();
/** 신규 등록과 각 원본 판본 교체의 입력·미확정 요청은 서로 공유하지 않습니다. */
function registrationKey(
  scope: ImportScope,
  replacement: ImportReplacement | null,
): string {
  return JSON.stringify([
    importScopeKey(scope),
    replacement?.sourceId ?? null,
    replacement?.sourceVersion ?? null,
  ]);
}
/** 인증 기준이 같은 라우트 재방문만 기존 초안을 이어갑니다. */
export function registrationSession(
  scope: ImportScope,
  replacement: ImportReplacement | null = null,
): ImportRegistrationSession {
  const key = registrationKey(scope, replacement);
  const existing = sessions.get(key);
  if (existing) return existing;
  const created = new ImportRegistrationSession(scope, replacement);
  sessions.set(key, created);
  return created;
}

/** 완료 뒤 사용자가 요청할 때만 새 등록 초안을 시작합니다. */
export function newRegistrationSession(
  scope: ImportScope,
): ImportRegistrationSession {
  const created = new ImportRegistrationSession(scope);
  sessions.set(registrationKey(scope, null), created);
  return created;
}

/** 결과 미확인 중에는 현재 판본 조회로 기존 요청을 가리지 않고 같은 세션을 먼저 복원합니다. */
export function retainedReplacementSession(
  scope: ImportScope,
  sourceId: string,
  sourceVersion: string,
): ImportRegistrationSession | null {
  return (
    sessions.get(
      JSON.stringify([importScopeKey(scope), sourceId, sourceVersion]),
    ) ?? null
  );
}
