import { Check, CircleAlert, Minus, RotateCcw, Search } from 'lucide-react';
import { cn } from '@renderer/shared/lib/cn';
import { Button as KitButton } from '@renderer/shared/ui/kit';
import { useEffect, useState } from 'react';
import type { JSX, Ref } from 'react';
import { readAppVersion, relaunchApp } from '@renderer/platform/appInfo';
import type {
  RuntimeCheck,
  RuntimePathKind,
  RuntimeRequest,
  RuntimeSnapshot,
} from '@contracts/runtime.contract';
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
  // 이번에 ‘위치 바꾸기’로 고른 항목입니다. 저장되면 비웁니다(시안 ST-01 바뀐 줄).
  const [chosen, setChosen] = useState<RuntimePathKind[]>([]);
  const unsaved = !state.saved && !state.issue;
  const lastChosen = unsaved ? chosen.at(-1) : undefined;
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
          // 저장한 뒤에는 바뀐 줄 표시를 지웁니다.
          void onRequest({ operation: 'save' }).then((): void => setChosen([]));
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
    (check: RuntimeCheck): boolean => check.status !== 'ok',
  );
  const paths: RuntimePathDescription[] = [
    {
      kind: selectedProvider,
      short: providerName,
      label: `${providerName} 실행 파일`,
      description: `설치한 ${selectedProvider}(Mac) 또는 ${selectedProvider}.exe·${selectedProvider}.cmd(Windows) 파일을 선택하세요.`,
    },
    ...additionalPaths,
  ];

  return (
    <>
      {/* 시안 ST-01: 프로그램마다 한 줄(확인 표시 · 이름 · 위치 · 위치 바꾸기)이고, 점검 결과는 문제만 펼쳐 보입니다. */}
      <section className="grid gap-1" aria-label="프로그램 위치 변경">
        <ul className="m-0 grid list-none gap-1 p-0">
          {paths.map(
            ({
              kind,
              short,
              label,
              description,
            }: RuntimePathDescription): JSX.Element => {
              const value = state.settings[kind];
              const changed = unsaved && chosen.includes(kind);
              const missingProvider = kind === selectedProvider && !value;
              // 문서 처리 폴더와 Python은 꼭 있어야 하므로 비면 경고로 보입니다(시안 ST-06).
              const required =
                !value &&
                (kind === 'root' || kind === 'python' || missingProvider);
              return (
                <li
                  key={kind}
                  className={cn(
                    'grid gap-2 rounded-md px-2 py-1',
                    changed && 'border bg-muted/30 py-3',
                  )}
                >
                  <div className="flex items-center gap-2">
                    {changed ? (
                      <RotateCcw
                        aria-label="바꿈 · 저장 전"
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
                      className="w-24 shrink-0 truncate text-sm text-muted-foreground"
                      title={label}
                    >
                      {short}
                    </span>
                    <code
                      className="min-w-0 flex-1 truncate font-mono text-xs"
                      title={value || undefined}
                    >
                      {value || (required ? '선택해 주세요' : '설정하지 않음')}
                    </code>
                    <KitButton
                      variant="outline"
                      size="sm"
                      className="h-7"
                      disabled={disabled}
                      onClick={(): void => {
                        setChosen(
                          (list: RuntimePathKind[]): RuntimePathKind[] => [
                            ...list.filter(
                              (item: RuntimePathKind): boolean => item !== kind,
                            ),
                            kind,
                          ],
                        );
                        void onRequest({ operation: 'choose', kind });
                      }}
                      ref={
                        kind === selectedProvider ? providerPathRef : undefined
                      }
                      aria-label={`${label} 선택`}
                    >
                      위치 바꾸기
                    </KitButton>
                  </div>
                  {!value && (
                    <p className="m-0 pl-6 text-xs text-muted-foreground">
                      {description}
                    </p>
                  )}
                  {/* 실행 파일을 못 찾았을 때만 자동 찾기를 보입니다. */}
                  {missingProvider && (
                    <div className="ml-6">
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
                  {kind === lastChosen && saveLine}
                </li>
              );
            },
          )}
          <li className="flex items-center gap-2 rounded-md px-2 py-1">
            <Check
              aria-hidden="true"
              className="size-4 shrink-0 text-success"
            />
            <span className="w-24 shrink-0 text-sm text-muted-foreground">
              앱
            </span>
            <code className="min-w-0 flex-1 truncate font-mono text-xs">
              {version ? `LLM Wiki ${version} · ${system}` : system}
            </code>
          </li>
        </ul>
        {unsaved && !lastChosen && (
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
        {state.restartRequired && !unsaved && (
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
