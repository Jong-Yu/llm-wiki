import { Check, CircleAlert, Minus, RotateCcw, Search } from 'lucide-react';
import { cn } from '@renderer/shared/lib/cn';
import { Button as KitButton } from '@renderer/shared/ui/kit';
import { useEffect, useId, useState } from 'react';
import type { JSX, Ref, ToggleEvent } from 'react';
import { readAppVersion, relaunchApp } from '@renderer/platform/appInfo';
import type {
  ChangedRuntimePath,
  RuntimeCheck,
  RuntimePathKind,
  RuntimeRequest,
  RuntimeSnapshot,
} from '@contracts/runtime.contract';
import { RuntimePathEditor } from './RuntimePathEditor';
import styles from './WorkspaceTools.module.scss';

type RuntimeDiagnosticsProps = {
  state: RuntimeSnapshot;
  pending: RuntimeRequest['operation'] | null;
  disabled: boolean;
  providerName: string;
  providerPathRef: Ref<HTMLButtonElement>;
  onRequest: (request: RuntimeRequest) => Promise<void>;
};
type RuntimePathDescription = {
  kind: RuntimePathKind;
  /** 시안 ST-01의 짧은 이름 칸(Codex · 문자 인식 …)에 쓰는 이름입니다. */
  short: string;
  label: string;
  description: string;
};
const additionalPaths: RuntimePathDescription[] = [
  {
    kind: 'root',
    short: '문서 처리',
    label: '문서 처리 프로그램 폴더',
    description:
      '배포받은 personal-runtime 폴더 또는 LLM Wiki 프로젝트 폴더를 선택하세요.',
  },
  {
    kind: 'python',
    short: 'Python',
    label: 'Python 실행 파일',
    description:
      'Python 실행 파일을 선택하세요. 예: .venv/bin/python(Mac), python/python.exe(Windows 설치판).',
  },
  {
    kind: 'tesseract',
    short: '문자 인식',
    label: '문자 인식 실행 파일 (선택)',
    description:
      '스캔 PDF·이미지를 읽으려면 tesseract(Mac) 또는 tesseract.exe(Windows)를 선택하세요.',
  },
  {
    kind: 'tessdata',
    short: '인식 언어',
    label: '문자 인식 언어 폴더 (선택)',
    description:
      'kor.traineddata와 eng.traineddata가 들어 있는 tessdata 폴더를 선택하세요.',
  },
];

type Converter = { name: string; tools: string; description: string };
const converters: Converter[] = [
  {
    name: 'PDF 변환',
    tools: 'pypdf · pypdfium2',
    description:
      '본문은 pypdf로 읽고 쪽 그림은 PDFium으로 그립니다. 두 모듈은 아래 추가 경로에서 선택한 Python에 설치된 것을 사용합니다.',
  },
  {
    name: '오피스 변환',
    tools: 'Word · Excel · LibreOffice',
    description:
      'Word와 Excel은 Python으로 읽습니다. 오피스 파일의 미리보기는 앱에 포함되거나 이 PC에 설치된 LibreOffice를 자동으로 찾습니다.',
  },
];
type ConverterRowProps = Converter & { check?: RuntimeCheck };

/** 독립 실행 경로가 없는 변환 도구는 설치를 점검한 결과와 실제 구성 방법을 보입니다. */
function ConverterRow({
  name,
  tools,
  description,
  check,
}: ConverterRowProps): JSX.Element {
  const [open, setOpen] = useState(false);
  const id = useId();
  const unchecked = !check || check.status === 'not_run';
  const summary = check?.detail ?? tools + ' · 점검 전';
  return (
    <li className="grid min-w-0 grid-cols-1 gap-1 rounded-md px-2 py-1">
      <div className="flex min-w-0 flex-wrap items-center gap-2 sm:flex-nowrap">
        {unchecked ? (
          <Minus
            aria-label="미확인"
            className="size-4 shrink-0 text-muted-foreground"
          />
        ) : check.status === 'ok' ? (
          <Check
            aria-label="설치 확인"
            className="size-4 shrink-0 text-success"
          />
        ) : (
          <CircleAlert
            aria-label="확인 필요"
            className="size-4 shrink-0 text-warning"
          />
        )}
        <span className="min-w-0 flex-1 text-sm text-muted-foreground sm:w-24 sm:flex-none">
          {name}
        </span>
        <code
          className="order-last min-w-0 basis-full font-mono text-xs wrap-anywhere sm:order-none sm:flex-1"
          title={summary}
        >
          {summary}
        </code>
        <KitButton
          size="sm"
          variant="outline"
          className="h-7 shrink-0"
          aria-expanded={open}
          aria-controls={id}
          aria-label={name + (open ? ' 구성 접기' : ' 구성 보기')}
          onClick={(): void => setOpen(!open)}
        >
          {open ? '접기' : '구성 보기'}
        </KitButton>
      </div>
      <p
        id={id}
        hidden={!open}
        className="m-0 pl-6 text-xs text-muted-foreground"
      >
        {description}{' '}
        {unchecked && '아래 다시 점검을 누르면 설치 여부를 확인합니다.'}
      </p>
    </li>
  );
}

type CheckListProps = { checks: RuntimeCheck[] };

/** 진단 결과는 문제 항목부터 표시하고 성공 항목은 따로 접어 둡니다. */
function CheckList({ checks }: CheckListProps): JSX.Element {
  return (
    <dl className={styles.checks}>
      {checks.map((check: RuntimeCheck): JSX.Element => (
        <div key={check.name}>
          <dt>{check.name}</dt>
          <dd>
            <span
              className={
                check.status === 'ok' ? styles.goodText : styles.warningText
              }
            >
              {check.status === 'ok'
                ? '확인됨'
                : check.status === 'not_run'
                  ? '미실행'
                  : '확인 필요'}
            </span>
            <small>{check.detail}</small>
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** 선택한 제공자의 실행 파일과 문서 처리 도구의 경로·저장·진단을 담당합니다. */
export function RuntimeDiagnostics({
  state,
  pending,
  disabled,
  providerName,
  providerPathRef,
  onRequest,
}: RuntimeDiagnosticsProps): JSX.Element {
  const selectedProvider = state.settings.provider;
  const [editing, setEditing] = useState<{
    kind: RuntimePathKind;
    previous: RuntimeSnapshot['pathOptions'];
  } | null>(null);
  /** 저장하거나 되돌리면 기존 단추가 사라져 같은 줄의 다음 동작으로 초점을 돌립니다. */
  async function changePath(request: RuntimeRequest): Promise<void> {
    await onRequest(request);
    if (
      request.operation !== 'save-path' &&
      request.operation !== 'restore-path'
    )
      return;
    window.requestAnimationFrame((): void => {
      if (document.activeElement !== document.body) return;
      document
        .getElementById(
          (request.operation === 'save-path'
            ? 'runtime-undo-'
            : 'runtime-path-') + request.kind,
        )
        ?.focus();
    });
  }
  const changes = state.changedPaths ?? [];
  const unsaved = !state.saved && !state.issue;
  const saveLine = (
    <div className="ml-6 flex flex-wrap items-center gap-2 text-xs">
      <span className="text-muted-foreground">
        바꾼 위치를 저장하면 앱을 다시 시작한 뒤 적용됩니다
      </span>
      <KitButton
        size="sm"
        className="ml-auto h-7"
        disabled={disabled}
        onClick={(): void => {
          void onRequest({ operation: 'save' });
        }}
      >
        {pending === 'save' ? '저장 중…' : '변경한 위치 저장'}
      </KitButton>
    </div>
  );
  // 시안 ST-01 마지막 줄 ‘앱 · LLM Wiki 버전 · 운영체제’입니다.
  const [version, setVersion] = useState<string | null>(null);
  useEffect((): (() => void) => {
    let alive = true;
    void readAppVersion().then((value: string | null): void => {
      if (alive) setVersion(value);
    });
    return (): void => {
      alive = false;
    };
  }, []);
  const system =
    state.platform === 'darwin'
      ? 'macOS'
      : state.platform === 'win32'
        ? 'Windows'
        : state.platform;
  const problems = state.checks.filter(
    (check: RuntimeCheck): boolean =>
      check.status !== 'ok' &&
      !converters.some((item: Converter): boolean => item.name === check.name),
  );
  const paths: RuntimePathDescription[] = [
    {
      kind: selectedProvider,
      short: providerName,
      label: `${providerName} 실행 파일`,
      description: `설치한 ${selectedProvider}(Mac) 또는 ${selectedProvider}.exe·${selectedProvider}.cmd(Windows) 파일을 선택하세요.`,
    },
    ...changes.flatMap(
      ({ kind }: ChangedRuntimePath): RuntimePathDescription[] => {
        if (
          (kind !== 'claude' && kind !== 'codex') ||
          kind === selectedProvider
        )
          return [];
        const name = kind === 'claude' ? 'Claude Code' : 'Codex';
        return [
          {
            kind,
            short: name,
            label: name + ' 실행 파일',
            description: '설치한 실행 파일을 선택하세요.',
          },
        ];
      },
    ),
    ...additionalPaths.filter(
      (item: RuntimePathDescription): boolean => item.kind === 'tesseract',
    ),
  ];
  const advancedPaths = additionalPaths.filter(
    (item: RuntimePathDescription): boolean => item.kind !== 'tesseract',
  );
  const [pathsOpen, setPathsOpen] = useState((): boolean =>
    advancedPaths.some(
      ({ kind }: RuntimePathDescription): boolean =>
        (!state.settings[kind] && kind !== 'tessdata') ||
        changes.some(
          (entry: ChangedRuntimePath): boolean => entry.kind === kind,
        ),
    ),
  );

  function renderPath({
    kind,
    short,
    label,
    description,
  }: RuntimePathDescription): JSX.Element {
    const value = state.settings[kind];
    const change = changes.find(
      (item: ChangedRuntimePath): boolean => item.kind === kind,
    );
    const options =
      editing?.kind === kind &&
      state.pathOptions?.kind === kind &&
      state.pathOptions !== editing.previous
        ? state.pathOptions
        : undefined;
    if (options)
      return (
        <li
          key={kind}
          className="min-w-0 rounded-md border border-border bg-muted/30 px-2 py-3"
        >
          <RuntimePathEditor
            key={kind}
            label={short}
            description={description}
            options={options}
            current={value}
            disabled={disabled || !!state.issue}
            pending={pending}
            onRequest={changePath}
            onCancel={(): void => {
              setEditing(null);
              window.requestAnimationFrame((): void => {
                document.getElementById('runtime-path-' + kind)?.focus();
              });
            }}
          />
        </li>
      );
    const missingProvider = kind === selectedProvider && !value;
    const actionLabel =
      editing?.kind === kind && pending === 'path-options'
        ? '찾는 중…'
        : '위치 바꾸기';
    // 문서 처리 폴더와 Python은 꼭 있어야 하므로 비면 경고로 보입니다(시안 ST-06).
    const required =
      !value && (kind === 'root' || kind === 'python' || missingProvider);
    return (
      <li
        key={kind}
        className={cn(
          'grid min-w-0 grid-cols-1 gap-2 rounded-md px-2 py-1',
          change && 'border border-border bg-muted/30 py-3',
        )}
      >
        <div className="flex min-w-0 flex-wrap items-center gap-2 sm:flex-nowrap">
          {change ? (
            <RotateCcw
              aria-label="변경됨 · 다시 시작 필요"
              className="size-4 shrink-0 text-warning"
            />
          ) : required ? (
            <CircleAlert
              aria-label="선택 필요"
              className="size-4 shrink-0 text-warning"
            />
          ) : value ? (
            <Check
              aria-label="설정됨"
              className="size-4 shrink-0 text-success"
            />
          ) : (
            <Minus
              aria-label="설정하지 않음"
              className="size-4 shrink-0 text-muted-foreground"
            />
          )}
          <span
            className="min-w-0 flex-1 text-sm text-muted-foreground sm:w-24 sm:flex-none sm:truncate"
            title={label}
          >
            {short}
          </span>
          <code
            className="order-last min-w-0 basis-full font-mono text-xs wrap-anywhere sm:order-none sm:flex-1 sm:truncate"
            title={value || undefined}
          >
            {value ||
              (required ? '선택해 주세요' : '설정하지 않음 · 선택 사항')}
            {change?.version && ' · ' + change.version}
          </code>
          {!change && (
            <KitButton
              id={'runtime-path-' + kind}
              variant="outline"
              size="sm"
              className="h-7"
              disabled={disabled || !!state.issue}
              onClick={(): void => {
                setEditing({ kind, previous: state.pathOptions });
                void onRequest({ operation: 'path-options', kind });
              }}
              ref={kind === selectedProvider ? providerPathRef : undefined}
              title={description}
              aria-label={label + ' · ' + actionLabel}
              aria-expanded={false}
            >
              {actionLabel}
            </KitButton>
          )}
        </div>
        {required && (
          <p className="m-0 pl-6 text-xs text-muted-foreground">
            {description}
          </p>
        )}
        {/* 실행 파일을 못 찾았을 때만 자동 찾기를 보입니다. */}
        {missingProvider && (
          <div className="sm:ml-6">
            <KitButton
              variant="outline"
              size="sm"
              className="h-7"
              disabled={disabled}
              onClick={(): void => {
                void onRequest({ operation: 'discover-cli' });
              }}
            >
              <Search />
              {pending === 'discover-cli'
                ? '실행 파일을 찾고 있습니다…'
                : 'AI 프로그램 자동으로 찾기'}
            </KitButton>
          </div>
        )}
        {change && (
          <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs sm:ml-6">
            <span
              role="status"
              className="min-w-0 flex-1 basis-48 text-muted-foreground"
              title={(change.previous || '기본 위치') + ' → ' + change.saved}
            >
              {change.checked && '위치 점검 통과 · '}
              {change.previousVersion &&
              change.version &&
              change.previousVersion !== change.version
                ? change.previousVersion + ' → ' + change.version + ' · '
                : ''}
              앱을 다시 시작하면 적용됩니다
            </span>
            <KitButton
              size="sm"
              disabled={disabled}
              onClick={(): void => {
                void relaunchApp();
              }}
            >
              지금 다시 시작
            </KitButton>
            <KitButton
              id={'runtime-undo-' + kind}
              variant="ghost"
              size="sm"
              disabled={disabled}
              onClick={(): void => {
                void changePath({ operation: 'restore-path', kind });
              }}
            >
              {pending === 'restore-path' ? '되돌리는 중…' : '되돌리기'}
            </KitButton>
          </div>
        )}
      </li>
    );
  }

  return (
    <>
      {/* 시안 ST-01: 프로그램마다 한 줄(확인 표시 · 이름 · 위치 · 위치 바꾸기)이고, 점검 결과는 문제만 펼쳐 보입니다. */}
      <section
        className="grid min-w-0 grid-cols-1 gap-1"
        aria-label="프로그램 위치 변경"
      >
        <ul className="m-0 grid min-w-0 grid-cols-1 list-none gap-1 p-0">
          {paths.map(renderPath)}
          {converters.map(
            ({ name, tools, description }: Converter): JSX.Element => (
              <ConverterRow
                key={name}
                name={name}
                tools={tools}
                description={description}
                check={state.checks.find(
                  (item: RuntimeCheck): boolean => item.name === name,
                )}
              />
            ),
          )}
          <li className="flex min-w-0 flex-wrap items-center gap-2 rounded-md px-2 py-1 sm:flex-nowrap">
            <Check
              aria-hidden="true"
              className="size-4 shrink-0 text-success"
            />
            <span className="shrink-0 text-sm text-muted-foreground sm:w-24">
              앱
            </span>
            <code className="order-last min-w-0 basis-full font-mono text-xs wrap-anywhere sm:order-none sm:flex-1 sm:truncate">
              {version ? `LLM Wiki ${version} · ${system}` : system}
            </code>
          </li>
        </ul>
        <details
          className="min-w-0"
          open={pathsOpen}
          onToggle={(event: ToggleEvent<HTMLDetailsElement>): void =>
            setPathsOpen(event.currentTarget.open)
          }
        >
          <summary className="cursor-pointer rounded-sm px-2 py-1 text-xs text-muted-foreground">
            추가 경로 · 문서 처리, Python, 인식 언어
          </summary>
          <ul className="m-0 grid min-w-0 grid-cols-1 list-none gap-1 p-0">
            {advancedPaths.map(renderPath)}
          </ul>
        </details>
        {unsaved && (!state.pathOptions || !editing) && (
          <div className="grid gap-2 rounded-md border bg-muted/30 px-2 py-3">
            <div className="flex items-center gap-2 text-sm">
              <RotateCcw
                aria-hidden="true"
                className="size-4 shrink-0 text-warning"
              />
              찾은 위치를 아직 저장하지 않았습니다
            </div>
            {saveLine}
          </div>
        )}
        {/* 시안 ST-07: 저장한 위치는 다시 시작해야 적용되므로 진단 칸 안에서 바로 다시 엽니다. */}
        {state.restartRequired && !unsaved && changes.length === 0 && (
          <div className="flex flex-wrap items-center gap-2 rounded-md border bg-muted/30 px-2 py-3 text-xs">
            <RotateCcw
              aria-hidden="true"
              className="size-4 shrink-0 text-warning"
            />
            <span className="text-muted-foreground" role="status">
              저장한 위치는 앱을 다시 시작하면 적용됩니다
            </span>
            <KitButton
              size="sm"
              className="ml-auto h-7"
              onClick={(): void => {
                void relaunchApp();
              }}
            >
              지금 다시 시작
            </KitButton>
          </div>
        )}
        {/* 시안 ST-01: 통과한 점검은 줄의 확인 표시로 대신하고 문제만 보입니다. */}
        {problems.length > 0 && (
          <div className="grid gap-1 px-2" aria-label="점검 결과" role="group">
            <CheckList checks={problems} />
          </div>
        )}
      </section>
    </>
  );
}
