import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { mock } from 'node:test';
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {
  RuntimeSettingsService,
  withCurrentBundledRuntime,
} from '@main/settings/RuntimeSettingsService';
import type { BundledRuntimePaths } from '@main/settings/bundledRuntime';
import type {
  RuntimeCheck,
  RuntimeSettings,
} from '@contracts/runtime.contract';
import {
  runtimeRequestSchema,
  parseRuntimeResult,
  storedRuntimeSettingsSchema,
} from '@contracts/runtime.contract';
import { z } from 'zod';

/** 실행기 폴더 구조만 갖춘 가짜 번들입니다. python은 받은 셸 스크립트를 실행합니다. */
async function fakeBundle(
  parent: string,
  python = '#!/bin/sh\nexit 0\n',
): Promise<BundledRuntimePaths> {
  const root = join(parent, 'resources/personal-runtime');
  await mkdir(join(root, 'tools'), { recursive: true });
  await mkdir(join(root, 'python'), { recursive: true });
  await writeFile(join(root, 'tools/runtime_doctor.py'), '');
  await writeFile(join(root, 'python/python.exe'), python);
  await chmod(join(root, 'python/python.exe'), 0o755);
  return {
    root,
    python: join(root, 'python/python.exe'),
  };
}

/** 로그인 상태를 JSON으로 출력하는 가짜 Claude CLI입니다. 종료 코드는 로그인 여부와 일치시킵니다. */
async function fakeClaude(
  directory: string,
  name: string,
  loggedIn: boolean,
): Promise<string> {
  const path = join(directory, name);
  await writeFile(
    path,
    `#!/bin/sh\necho '{"loggedIn": ${loggedIn}}'\nexit ${loggedIn ? 0 : 1}\n`,
  );
  await chmod(path, 0o755);
  return path;
}

/** 실제 모델 대신 가짜 실행기로 진단의 부분 결과·실패·동시 실행 경계를 검사합니다. */
async function verifyRuntimeDiagnostics(
  base: string,
  cli: string,
): Promise<void> {
  const directory = join(base, 'runtime-diagnostics');
  const bundle = await fakeBundle(
    directory,
    `#!/bin/sh
mode="$(cat "$0.mode" 2>/dev/null)"
if [ "$3" = "tools.runtime_doctor" ]; then
  if [ "$mode" = "invalid-doctor" ]; then echo 'not-json'; exit 0; fi
  if [ "$mode" = "converters" ]; then
    echo '{"python_supported":true,"dependencies":[],"ai":{"status":"ok"},"conversion":{"packages":{"pypdf":{"available":true,"version":"6.1.0"},"pypdfium2":{"available":true,"version":"4.0"},"openpyxl":{"available":true},"python-docx":{"available":true}},"libreoffice_available":false}}'
    exit 0
  fi
  if [ "$mode" = "failed-doctor" ]; then echo 'private diagnostic stderr' >&2; exit 23; fi
  echo '{"python_supported":true,"dependencies":[{"status":"ok"}],"ai":{"status":"ok","login":"credentials_present"}}'
  exit 7
fi
if [ "$mode" = "hold-ocr" ]; then
  echo ready > "$0.ocr-started"
  n=0
  while [ ! -e "$0.release" ] && [ "$n" -lt 250 ]; do sleep 0.02; n=$((n+1)); done
fi
if [ "$mode" = "failed-ocr" ]; then echo 'private diagnostic stderr' >&2; exit 23; fi
echo '{"diagnostics":{"ocr":{"ready":true,"status":"ready"}}}'
`,
  );
  const settingsDirectory = join(directory, 'settings');
  await mkdir(settingsDirectory);
  await writeFile(
    join(settingsDirectory, 'runtime.json'),
    JSON.stringify({
      version: 2,
      settings: {
        ...bundle,
        tesseract: '',
        tessdata: '',
        provider: 'claude',
        codex: cli,
        claude: cli,
        models: { codex: 'default', claude: 'default' },
        effort: null,
      },
    }),
  );
  const service = new RuntimeSettingsService(
    settingsDirectory,
    '',
    async (): Promise<null> => null,
    bundle,
    async (): Promise<string | null> => cli,
  );
  await service.initialize();
  const ready = await service.diagnose();
  assert.equal(ready.checks.length, 4);
  assert.ok(
    ready.checks.every((check: RuntimeCheck): boolean => check.status === 'ok'),
  );
  assert.equal(ready.checks[3]?.optional, true);
  assert.equal(ready.cliConnection, undefined);
  assert.equal(ready.saved, true);
  const preserved = await readFile(join(settingsDirectory, 'runtime.json'));
  process.stdout.write(
    'PASS diagnostic JSON is accepted despite nonzero exit\n',
  );

  await writeFile(`${bundle.python}.mode`, 'converters');
  const converters = (await service.diagnose()).checks;
  const pdf = converters.find(
    (item: RuntimeCheck): boolean => item.name === 'PDF 변환',
  );
  const office = converters.find(
    (item: RuntimeCheck): boolean => item.name === '오피스 변환',
  );
  assert.equal(pdf?.status, 'ok');
  assert.match(pdf?.detail ?? '', /pypdf 6.1.0 · pypdfium2 4.0/u);
  assert.equal(office?.status, 'ok');
  assert.equal(office?.optional, true);
  assert.doesNotMatch(office?.detail ?? '', /LibreOffice/u);
  assert.equal(converters.at(-1)?.status, 'ok');
  process.stdout.write(
    'PASS converter versions and optional Office preview independent of LibreOffice, OCR and AI\n',
  );

  await writeFile(`${bundle.python}.mode`, 'failed-ocr');
  const partial = await service.diagnose();
  assert.deepEqual(partial.checks.slice(0, 3), ready.checks.slice(0, 3));
  assert.equal(partial.checks[3]?.status, 'error');
  assert.equal(partial.checks[3]?.optional, true);
  assert.doesNotMatch(JSON.stringify(partial), /private diagnostic stderr/u);
  process.stdout.write(
    'PASS OCR failure preserves the other diagnostic results\n',
  );

  for (const mode of ['invalid-doctor', 'failed-doctor']) {
    await writeFile(`${bundle.python}.mode`, mode);
    const failed = await service.diagnose();
    assert.equal(failed.checks.length, 1);
    assert.equal(failed.checks[0]?.name, '개인 실행 환경');
    assert.equal(failed.checks[0]?.status, 'error');
    assert.doesNotMatch(
      JSON.stringify(failed),
      /private diagnostic stderr|not-json/u,
    );
    assert.deepEqual(failed.settings, ready.settings);
    await writeFile(`${bundle.python}.mode`, 'ready');
    assert.deepEqual((await service.diagnose()).checks, ready.checks);
  }
  assert.deepEqual(
    await readFile(join(settingsDirectory, 'runtime.json')),
    preserved,
  );
  process.stdout.write(
    'PASS failed diagnostics preserve settings and permit retry\n',
  );

  await writeFile(`${bundle.python}.mode`, 'hold-ocr');
  const pending = service.diagnose();
  try {
    let started = false;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      started = await readFile(`${bundle.python}.ocr-started`, 'utf8')
        .then((value: string): boolean => value.trim() === 'ready')
        .catch((): boolean => false);
      if (started) break;
      await delay(20);
    }
    assert.equal(
      started,
      true,
      'OCR should start after publishing doctor results',
    );
    assert.deepEqual(service.snapshot().checks, ready.checks.slice(0, 3));
    await assert.rejects(service.diagnose(), /busy/u);
    await assert.rejects(service.testAi(), /busy/u);
    assert.throws((): void => {
      service.selectProvider('codex');
    }, /busy/u);
  } finally {
    await writeFile(`${bundle.python}.release`, 'release');
    await pending;
  }
  assert.deepEqual(service.snapshot().checks, ready.checks);
  assert.equal(service.selectProvider('codex').settings.provider, 'codex');
  process.stdout.write(
    'PASS diagnostics publish partial results and guard concurrent operations\n',
  );
}

/** 새 프로세스처럼 서비스를 다시 만들고 실제 호출 없이 확인 기록을 복원하는지 검사합니다. */
async function verifyAiRestart(base: string): Promise<void> {
  const directory = join(base, 'verification');
  await mkdir(directory);
  const cli = await fakeClaude(directory, 'claude', true);
  const bundle = await fakeBundle(
    join(directory, 'app'),
    `#!/bin/sh
printf 'call\\n' >> "$0.calls"
if [ -e "$0.fail" ]; then
  echo '{"ok":false,"error":{"code":"ai_test_failed"}}'
else
  echo '{"ok":true}'
fi
`,
  );
  const settings: RuntimeSettings = {
    root: bundle.root,
    python: bundle.python,
    provider: 'claude',
    codex: cli,
    claude: cli,
    tesseract: '',
    tessdata: '',
    models: { codex: 'default', claude: 'default' },
    effort: null,
  };
  const settingsDirectory = join(directory, 'settings');
  const settingsFile = join(settingsDirectory, 'runtime.json');
  const verificationFile = join(settingsDirectory, 'ai-verification.json');
  await mkdir(settingsDirectory);
  await writeFile(settingsFile, JSON.stringify({ version: 2, settings }));
  const restart = async (
    chosenPath: string | null = null,
  ): Promise<RuntimeSettingsService> => {
    const service = new RuntimeSettingsService(
      settingsDirectory,
      '',
      async (): Promise<string | null> => chosenPath,
      null,
      async (): Promise<string | null> => cli,
    );
    await service.initialize();
    return service;
  };
  const calls = async (): Promise<number> =>
    (await readFile(`${bundle.python}.calls`, 'utf8')).trim().split('\n')
      .length;
  const original = await restart();
  const tested = await original.testAi();
  const verifiedAt = tested.cliConnection?.verifiedAt;
  assert.equal(tested.cliConnection?.status, 'connected');
  assert.ok(verifiedAt);
  assert.equal(await calls(), 1);

  const restored = await restart();
  // 저장된 성공만으로 연결됐다고 하지 않고 현재 로그인 결과를 받은 뒤 복원합니다.
  assert.equal(restored.snapshot().cliConnection, undefined);
  const resumed = await restored.refreshConnection();
  assert.equal(resumed.cliConnection?.status, 'connected');
  assert.equal(resumed.cliConnection?.verifiedAt, verifiedAt);
  assert.equal(await calls(), 1);
  const goodBytes = await readFile(settingsFile, 'utf8');
  const persisted = z
    .object({
      version: z.literal(2),
      settings: storedRuntimeSettingsSchema,
    })
    .strict()
    .parse(JSON.parse(goodBytes));
  const goodVerification = await readFile(verificationFile, 'utf8');
  const verification = z
    .object({
      version: z.literal(1),
      key: z.string().regex(/^[a-f0-9]{64}$/u),
      verifiedAt: z.iso.datetime(),
    })
    .strict()
    .parse(JSON.parse(goodVerification));
  assert.equal(verification.verifiedAt, verifiedAt);
  process.stdout.write(
    'PASS AI verification survives restart without another model call\n',
  );

  // 경로·모델·제공자를 바꿔 놓은 설정에는 이전 AI의 성공 기록을 붙이지 않습니다.
  const otherCli = await fakeClaude(directory, 'claude-other', true);
  const changedSettings: RuntimeSettings[] = [
    { ...settings, provider: 'codex' },
    { ...settings, claude: otherCli },
    { ...settings, python: `${bundle.python}-other` },
    { ...settings, root: `${bundle.root}-other` },
    { ...settings, models: { ...settings.models, claude: 'another-model' } },
  ];
  for (const changed of changedSettings) {
    await writeFile(
      settingsFile,
      JSON.stringify({ ...persisted, settings: changed }),
    );
    await writeFile(verificationFile, goodVerification);
    const service = await restart();
    assert.equal(service.snapshot().issue, null);
    const result = await service.refreshConnection();
    assert.equal(result.cliConnection?.status, 'connected');
    assert.equal(result.cliConnection?.verifiedAt ?? null, null);
  }
  assert.equal(await calls(), 1);
  process.stdout.write(
    'PASS changed AI or execution settings reject previous verification\n',
  );

  for (const status of ['logged_out', 'error'] as const) {
    await writeFile(settingsFile, goodBytes);
    await writeFile(verificationFile, goodVerification);
    if (status === 'logged_out') await fakeClaude(directory, 'claude', false);
    else await writeFile(cli, '#!/bin/sh\nexit 2\n');
    const result = await (await restart()).refreshConnection();
    assert.notEqual(result.cliConnection?.status, 'connected');
    assert.equal(result.cliConnection?.verifiedAt ?? null, null);
  }
  await fakeClaude(directory, 'claude', true);
  assert.equal(await calls(), 1);
  process.stdout.write(
    'PASS saved verification never bypasses current CLI login\n',
  );

  await writeFile(settingsFile, goodBytes);
  await writeFile(verificationFile, goodVerification);
  await writeFile(`${bundle.python}.fail`, '');
  const failing = await restart();
  assert.equal(
    (await failing.refreshConnection()).cliConnection?.verifiedAt,
    verifiedAt,
  );
  assert.equal((await failing.testAi()).cliConnection?.status, 'error');
  const afterFailure = await (await restart()).refreshConnection();
  assert.equal(afterFailure.cliConnection?.status, 'connected');
  assert.equal(afterFailure.cliConnection?.verifiedAt ?? null, null);
  await unlink(`${bundle.python}.fail`);
  process.stdout.write(
    'PASS failed model verification is not revived after restart\n',
  );

  // 같은 앱 실행에서도 설정을 바꾼 순간 이전 호출 성공 표시를 제거합니다.
  for (const change of ['model', 'python', 'claude'] as const) {
    await writeFile(settingsFile, goodBytes);
    await writeFile(verificationFile, goodVerification);
    const service = await restart(
      change === 'claude' ? otherCli : `${bundle.python}-other`,
    );
    assert.ok((await service.testAi()).cliConnection?.verifiedAt);
    const changed =
      change === 'model'
        ? await service.selectModel('claude', 'another-model')
        : await service.choose(change);
    assert.equal(changed.cliConnection?.verifiedAt ?? null, null);
    assert.equal(service.snapshot().cliConnection?.verifiedAt ?? null, null);
  }
  process.stdout.write(
    'PASS changing model or executable clears current verification display\n',
  );

  // 잠금 경합으로 무효화에 실패한 경우 알리고, 같은 인스턴스의 다음 실패 때 다시 정리합니다.
  await writeFile(settingsFile, goodBytes);
  await writeFile(verificationFile, goodVerification);
  await writeFile(`${bundle.python}.fail`, '');
  const locked = await restart();
  await writeFile(join(settingsDirectory, 'runtime.lock'), 'test lock');
  const uncleared = await locked.testAi();
  assert.equal(uncleared.cliConnection?.status, 'error');
  assert.match(uncleared.cliConnection?.message ?? '', /이전 성공 기록/u);
  assert.equal(await readFile(verificationFile, 'utf8'), goodVerification);
  await unlink(join(settingsDirectory, 'runtime.lock'));
  const cleared = await locked.testAi();
  assert.equal(cleared.cliConnection?.status, 'error');
  assert.doesNotMatch(cleared.cliConnection?.message ?? '', /이전 성공 기록/u);
  await assert.rejects(readFile(verificationFile), { code: 'ENOENT' });
  assert.equal(await readFile(settingsFile, 'utf8'), goodBytes);
  await unlink(`${bundle.python}.fail`);
  process.stdout.write(
    'PASS failed verification cleanup reports a lock and retries in the same service\n',
  );

  // 저장 전에 다른 앱이 바꾼 설정은 성공 이력을 쓰면서 덮어쓰지 않습니다.
  await writeFile(settingsFile, goodBytes);
  await writeFile(verificationFile, goodVerification);
  const conflicted = await restart();
  const concurrent = JSON.stringify({
    ...persisted,
    settings: {
      ...settings,
      models: { ...settings.models, claude: 'concurrent-model' },
    },
  });
  await writeFile(settingsFile, concurrent);
  assert.equal(
    (await conflicted.testAi()).cliConnection?.code,
    'ai_verification_not_saved',
  );
  assert.equal(await readFile(settingsFile, 'utf8'), concurrent);
  assert.equal(await readFile(verificationFile, 'utf8'), goodVerification);
  process.stdout.write(
    'PASS verification persistence preserves concurrent settings\n',
  );

  // 설정이 같아도 다른 앱이 새로 쓴 확인 기록을 오래된 기준으로 덮어쓰지 않습니다.
  await writeFile(settingsFile, goodBytes);
  await writeFile(verificationFile, goodVerification);
  const staleVerification = await restart();
  const concurrentVerification = JSON.stringify({
    ...verification,
    verifiedAt: '2024-01-01T00:00:00.000Z',
  });
  await writeFile(verificationFile, concurrentVerification);
  assert.equal(
    (await staleVerification.testAi()).cliConnection?.code,
    'ai_verification_not_saved',
  );
  assert.equal(await readFile(settingsFile, 'utf8'), goodBytes);
  assert.equal(
    await readFile(verificationFile, 'utf8'),
    concurrentVerification,
  );
  process.stdout.write(
    'PASS verification persistence preserves concurrent verification\n',
  );

  await writeFile(
    settingsFile,
    JSON.stringify({
      version: 2,
      settings: { ...settings, provider: 'codex' },
    }),
  );
  const selected = await restart();
  selected.selectProvider('claude');
  const activated = await selected.testAi();
  assert.equal(activated.activeProvider, 'claude');
  assert.equal(activated.restartRequired, false);
  const selectedAgain = await restart();
  assert.equal(selectedAgain.snapshot().activeProvider, 'claude');
  assert.equal(
    (await selectedAgain.refreshConnection()).cliConnection?.verifiedAt,
    activated.cliConnection?.verifiedAt,
  );
  process.stdout.write(
    'PASS successful AI test activates and remembers selected provider\n',
  );
}

/** 번들이 없는 첫 설치에서는 두 위치를 어느 순서로 골라도 함께 점검해 저장합니다. */
async function initialPaths(base: string, project: string): Promise<void> {
  for (const first of ['root', 'python'] as const) {
    const second = first === 'root' ? 'python' : 'root';
    const directory = join(base, 'initial-' + first);
    const file = join(directory, 'runtime.json');
    const paths = { root: project, python: join(base, 'python-' + first) };
    await writeFile(paths.python, 'original', { mode: 0o700 });
    let picked: string | null = null;
    const service = new RuntimeSettingsService(
      directory,
      '',
      async (): Promise<string | null> => picked,
      null,
      async (): Promise<null> => null,
    );
    await service.initialize();
    const initial = service.snapshot().settings;
    assert.equal(initial.root, '');
    assert.equal(initial.python, '');
    const select = async (kind: 'root' | 'python'): Promise<string> => {
      await service.pathOptions(kind);
      picked = paths[kind];
      const { pathOptions } = await service.pathOptions(kind, true);
      assert.ok(pathOptions?.selected);
      return pathOptions.selected;
    };
    const firstId = await select(first);
    const draft = await service.savePath(first, firstId);
    parseRuntimeResult({ ok: true, data: draft });
    assert.deepEqual(draft.settings, { ...initial, [first]: paths[first] });
    assert.equal(draft.saved, false);
    assert.equal(draft.restartRequired, false);
    assert.deepEqual(draft.changedPaths, []);
    await assert.rejects(
      service.savePath(first, firstId),
      /path_session_expired/u,
    );
    await service.pathOptions(second);
    picked = null;
    const cancelled = await service.pathOptions(second, true);
    assert.equal(cancelled.pathOptions?.selected, undefined);
    assert.deepEqual(cancelled.settings, draft.settings);
    await assert.rejects(service.save(), /runtime_paths_required/u);
    await assert.rejects(readFile(file), { code: 'ENOENT' });

    // Python이 첫 선택이든 두 번째 선택이든 점검 뒤 교체되면 저장하지 않습니다.
    const secondId = await select(second);
    await writeFile(paths.python, 'changed executable');
    await assert.rejects(service.savePath(second, secondId), /path_changed/u);
    assert.deepEqual(service.snapshot().settings, draft.settings);
    await assert.rejects(readFile(file), { code: 'ENOENT' });
    const pythonId = await select('python');
    if (first === 'python') await service.savePath('python', pythonId);
    const id = first === 'python' ? await select('root') : pythonId;
    await mkdir(directory, { recursive: true });
    await writeFile(file, 'external');
    await assert.rejects(service.savePath(second, id), /settings_conflict/u);
    assert.equal(await readFile(file, 'utf8'), 'external');
    await unlink(file);
    const saved = await service.savePath(second, id);
    parseRuntimeResult({ ok: true, data: saved });
    assert.equal(saved.saved, true);
    assert.equal(saved.restartRequired, true);
    assert.deepEqual(saved.settings, { ...initial, ...paths });
    assert.equal(saved.changedPaths?.length, 2);
    assert.equal(saved.changedPaths?.[0]?.checked, true);
    assert.equal(saved.changedPaths?.[1]?.checked, true);
    assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), {
      version: 2,
      settings: saved.settings,
    });
    assert.equal(process.env.WIKI_CLIENT_ROOT, undefined);
    assert.equal(process.env.WIKI_PYTHON, undefined);
  }
}

/** 실제 프로그램 실행 없이 후보·취소·점검·개별 저장·되돌리기와 파일 경쟁을 검사합니다. */
async function pathSelection(base: string, project: string): Promise<void> {
  const directory = join(base, 'settings-paths');
  const path = join(directory, 'runtime.json');
  const bin = join(base, 'versions/5.5.3/bin');
  const data = join(bin, 'python3');
  const cli = join(bin, 'codex');
  await mkdir(bin, { recursive: true });
  await writeFile(cli, 'not a program');
  await chmod(cli, 0o700);
  await writeFile(data, 'not a program');
  await chmod(data, 0o700);
  let picked: string | null = null;
  let opens = 0;
  const service = new RuntimeSettingsService(
    directory,
    project,
    async (): Promise<string | null> => {
      opens++;
      return picked;
    },
    null,
    async (): Promise<null> => null,
  );
  await service.initialize();
  const initial = await service.save();
  const original = await readFile(path);
  const previous = initial.settings.codex;
  assert.equal(
    runtimeRequestSchema.safeParse({
      operation: 'save-path',
      kind: 'codex',
      path: cli,
    }).success,
    false,
  );
  assert.equal(
    runtimeRequestSchema.safeParse({
      operation: 'browse-path',
      kind: 'codex',
      hint: 'bad\u0000path',
    }).success,
    false,
  );
  await service.pathOptions('codex');
  const relative = await service.pathOptions('codex', true, '../relative');
  assert.match(relative.pathOptions?.message ?? '', /전체 경로/u);
  assert.equal(opens, 0);
  const cancelled = await service.pathOptions('codex', true, cli);
  assert.equal(cancelled.pathOptions?.selected, undefined);
  assert.equal(opens, 1);
  assert.deepEqual(await readFile(path), original);
  picked = cli;
  const inspected = await service.pathOptions('codex', true, cli);
  parseRuntimeResult({ ok: true, data: inspected });
  const candidate = inspected.pathOptions?.candidates[0];
  assert.ok(candidate);
  assert.equal(candidate.path, cli);
  assert.equal(candidate.version, '5.5.3');
  assert.equal(inspected.settings.codex, previous);
  await assert.rejects(service.savePath('root', candidate.id));
  await writeFile(cli, 'changed file');
  await assert.rejects(service.savePath('codex', candidate.id));
  assert.deepEqual(await readFile(path), original);
  const fresh = await service.pathOptions('codex', true, cli);
  assert.ok(fresh.pathOptions?.selected);
  assert.equal(opens, 2);
  const saved = await service.savePath('codex', fresh.pathOptions.selected);
  assert.equal(saved.restartRequired, true);
  assert.equal(saved.changedPaths?.[0]?.previous, previous);
  assert.equal(saved.changedPaths?.[0]?.checked, true);
  assert.equal(saved.settings.codex, cli);
  await assert.rejects(
    service.savePath('codex', fresh.pathOptions.selected),
  );
  await service.selectEffort('medium');
  await service.pathOptions('python');
  picked = data;
  const other = await service.pathOptions('python', true);
  assert.ok(other.pathOptions?.selected);
  const both = await service.savePath('python', other.pathOptions.selected);
  assert.equal(both.changedPaths?.length, 2);
  const restored = await service.savePath('codex', null);
  assert.equal(restored.settings.codex, previous);
  assert.equal(restored.settings.effort, 'medium');
  assert.equal(restored.settings.python, data);
  assert.equal(restored.restartRequired, true);
  assert.equal(restored.changedPaths?.length, 1);
  assert.equal(
    (await service.savePath('python', null)).restartRequired,
    false,
  );
  await assert.rejects(
    service.savePath('codex', fresh.pathOptions.selected),
  );
  await assert.rejects(
    service.savePath('python', other.pathOptions.selected),
  );
  await service.pathOptions('python');
  const reopened = await service.pathOptions('python', true);
  assert.ok(reopened.pathOptions?.selected);
  const external = (await readFile(path, 'utf8')) + '\n';
  await writeFile(path, external);
  await assert.rejects(
    service.savePath('python', reopened.pathOptions.selected),
  );
  assert.equal(await readFile(path, 'utf8'), external);
  assert.equal(service.snapshot().settings.python, initial.settings.python);
  process.stdout.write(
    'PASS runtime path picker, cancellation, file change, isolated save, undo and conflict\n',
  );
}

/** 파일 교체 뒤 잠금 정리 오류와 교체 전 충돌을 구분합니다. */
async function verifyLockCleanup(base: string, project: string): Promise<void> {
  const directory = join(base, 'lock-cleanup');
  const lock = join(directory, 'runtime.lock');
  const create = (): RuntimeSettingsService =>
    new RuntimeSettingsService(
      directory,
      project,
      async (): Promise<null> => null,
      null,
      async (): Promise<null> => null,
    );
  const service = create();
  const stale = create();
  await service.initialize();
  await stale.initialize();
  await service.selectEffort('high');
  const open = fs.open;
  const remove = fs.unlink;
  let fault = 'close';
  const warning = mock.method(console, 'warn', (): void => {});
  const opening = mock.method(
    fs,
    'open',
    async (...args: Parameters<typeof open>): ReturnType<typeof open> => {
      const file = await open(...args);
      if (args[0] === lock && fault === 'close') {
        const close = file.close.bind(file);
        file.close = async (): Promise<void> => {
          await close();
          throw new Error('close EIO');
        };
      }
      return file;
    },
  );
  const removing = mock.method(
    fs,
    'unlink',
    async (path: Parameters<typeof remove>[0]): Promise<void> => {
      if (path === lock && fault === 'unlink') throw new Error('unlink EIO');
      await remove(path);
    },
  );
  syncBuiltinESMExports();
  try {
    const saved = await service.selectEffort('medium');
    assert.equal(saved.settings.effort, 'medium');
    assert.equal(process.env.WIKI_AI_EFFORT, 'medium');
    assert.deepEqual(await readdir(directory), ['runtime.json']);
    await assert.rejects(stale.selectEffort('high'), /settings_conflict/u);
    fault = 'unlink';
    assert.equal((await service.selectEffort('high')).settings.effort, 'high');
    assert.equal(process.env.WIKI_AI_EFFORT, 'high');
    assert.equal(warning.mock.callCount(), 3);
    const restarted = create();
    await restarted.initialize();
    assert.deepEqual(
      restarted.snapshot().settings,
      service.snapshot().settings,
    );
  } finally {
    opening.mock.restore();
    removing.mock.restore();
    warning.mock.restore();
    syncBuiltinESMExports();
  }
}

/** 시작 때 이미 로그인된 CLI는 연결 버튼 없이 연결됨으로 확인하고 로그아웃은 연결 전으로 둡니다. */
async function main(): Promise<void> {
  const root = process.env.WIKI_RUNTIME_TEST_ROOT;
  assert.ok(root);
  assert.equal(dirname(root), await realpath(tmpdir()));
  assert.match(basename(root), /^wiki-runtime-check-/u);
  const base = await mkdtemp(join(root, 'cli-'));
  await mkdir(join(base, 'bin'));
  const loggedIn = await fakeClaude(join(base, 'bin'), 'claude-in', true);
  const loggedOut = await fakeClaude(join(base, 'bin'), 'claude-out', false);
  const create = (cli: string): RuntimeSettingsService => {
    const service = new RuntimeSettingsService(
      join(base, `settings-${cli.split('/').at(-1)}`),
      base,
      async (): Promise<null> => null,
      null,
      async (): Promise<string | null> => cli,
    );
    service.selectProvider('claude');
    return service;
  };

  const connected = create(loggedIn);
  assert.equal(connected.snapshot().cliConnection, undefined);
  const first = await connected.refreshConnection();
  assert.equal(first.cliConnection?.status, 'connected');
  assert.equal(first.cliConnection?.provider, 'claude');

  const out = create(loggedOut);
  const second = await out.refreshConnection();
  assert.equal(second.cliConnection, undefined);
  // 같은 제공자는 간격 안에서 다시 실행하지 않아 로그인 직후에도 즉시 뒤집히지 않습니다.
  assert.equal((await out.refreshConnection()).cliConnection, undefined);

  // 터미널 대기 중에는 간격을 두고 로그인만 확인하며 취소된 조회는 반영하지 않습니다.
  const waiting = create(await fakeClaude(base, 'waiting', false));
  await waiting.refreshConnection();
  assert.equal(
    (await waiting.checkCliLogin()).cliConnection?.status,
    'waiting_login',
  );
  await fakeClaude(base, 'waiting', true);
  assert.equal(
    (await waiting.refreshConnection()).cliConnection?.status,
    'waiting_login',
  );
  let now = Date.now() + 30_000;
  const clock = mock.method(Date, 'now', (): number => now);
  try {
    const resumed = await waiting.refreshConnection();
    assert.equal(resumed.cliConnection?.status, 'connected');
    assert.equal(resumed.cliConnection?.verifiedAt, null);
    await fakeClaude(base, 'waiting', false);
    assert.equal(
      (await waiting.checkCliLogin()).cliConnection?.status,
      'waiting_login',
    );
    await fakeClaude(base, 'waiting', true);
    now += 30_000;
    const pending = waiting.refreshConnection();
    waiting.cancelCliLogin();
    assert.equal((await pending).cliConnection, undefined);
  } finally {
    clock.mock.restore();
  }

  // 연결 기록이 있으면 다시 확인하지 않고 그대로 둡니다.
  const kept = await connected.refreshConnection();
  assert.equal(kept.cliConnection?.status, 'connected');
  process.stdout.write('PASS cli auto connection check\n');

  // 연결에 성공한 제공자는 저장과 재시작 없이 다음 AI 실행부터 사용 제공자가 됩니다.
  const project = join(base, 'project');
  await mkdir(join(project, 'tools'), { recursive: true });
  await mkdir(join(project, '.venv/bin'), { recursive: true });
  await writeFile(join(project, 'tools/runtime_doctor.py'), '');
  await writeFile(join(project, '.venv/bin/python'), '');
  await initialPaths(base, project);
  await pathSelection(base, project);
  await verifyLockCleanup(base, project);
  // 첫 개별 저장은 로그인하지 않은 제공자 초안을 다음 실행에 적용하지 않습니다.
  for (const field of ['effort', 'model']) {
    const directory = join(base, 'first-' + field);
    const createSettings = (): RuntimeSettingsService =>
      new RuntimeSettingsService(
        directory,
        project,
        async (): Promise<null> => null,
        null,
        async (): Promise<null> => null,
      );
    const draft = createSettings();
    await draft.initialize();
    draft.selectProvider('claude');
    draft.cancelCliLogin();
    const changed =
      field === 'effort'
        ? await draft.selectEffort('high')
        : await draft.selectModel('claude', 'sonnet');
    assert.equal(changed.activeProvider, 'codex');
    assert.equal(changed.settings.provider, 'claude');
    assert.equal(changed.saved, false);
    assert.equal(changed.restartRequired, false);
    const reopened = createSettings();
    await reopened.initialize();
    assert.deepEqual(reopened.snapshot().settings, {
      ...changed.settings,
      provider: 'codex',
    });
  }
  const before = process.env.WIKI_AI_PROVIDER;
  try {
    const service = new RuntimeSettingsService(
      join(base, 'settings-activate'),
      project,
      async (): Promise<null> => null,
      null,
      async (): Promise<string | null> => loggedIn,
    );
    await service.initialize();
    assert.equal(service.snapshot().activeProvider, 'codex');
    service.selectProvider('claude');
    // 선택만으로는 적용하지 않고 연결에 성공해야 바뀝니다.
    assert.equal(service.snapshot().activeProvider, 'codex');
    const applied = await service.connectCli();
    assert.equal(applied.cliConnection?.status, 'connected');
    assert.equal(applied.activeProvider, 'claude');
    assert.equal(process.env.WIKI_AI_PROVIDER, 'claude');
    assert.equal(applied.restartRequired, false);
    // 다시 시작한 서비스도 저장된 제공자를 읽습니다.
    const restarted = new RuntimeSettingsService(
      join(base, 'settings-activate'),
      project,
      async (): Promise<null> => null,
      null,
      async (): Promise<string | null> => loggedIn,
    );
    await restarted.initialize();
    assert.equal(restarted.snapshot().activeProvider, 'claude');
  } finally {
    if (before === undefined) delete process.env.WIKI_AI_PROVIDER;
    else process.env.WIKI_AI_PROVIDER = before;
  }
  process.stdout.write('PASS provider applies after connection\n');

  // 개별 저장이 아직 파일 검사 중일 때 들어온 저장과 제공자 전환도 앞선 변경을 보존합니다.
  const concurrent = (): RuntimeSettingsService =>
    new RuntimeSettingsService(
      join(base, 'concurrent-settings'),
      project,
      async (): Promise<null> => null,
      null,
      async (): Promise<string> => loggedIn,
    );
  const changing = concurrent();
  await changing.initialize();
  await changing.save();
  const effort = changing.selectEffort('high');
  const model = changing.selectModel('claude', 'sonnet');
  const saving = changing.save();
  changing.selectProvider('claude');
  await Promise.all([effort, model, saving, changing.connectCli()]);
  assert.equal(changing.snapshot().activeProvider, 'claude');
  const reopened = concurrent();
  await reopened.initialize();
  assert.equal(reopened.snapshot().activeProvider, 'claude');
  assert.equal(reopened.snapshot().activeModel, 'sonnet');
  assert.equal(reopened.snapshot().settings.effort, 'high');
  if (before === undefined) delete process.env.WIKI_AI_PROVIDER;
  else process.env.WIKI_AI_PROVIDER = before;

  // D-144: 이전 앱 사본의 실행기 경로는 이 앱의 실행기로 바꿔 저장하고, 직접 고른 외부 실행기는 그대로 둡니다.
  const oldBundle = await fakeBundle(join(base, 'LLM-Wiki-fix1'));
  const newBundle = await fakeBundle(join(base, 'LLM-Wiki-fix4'));
  const savedOld = {
    root: oldBundle.root,
    provider: 'claude' as const,
    python: oldBundle.python,
    codex: 'codex',
    claude: loggedIn,
    tesseract: '/old/ocr/tesseract.exe',
    tessdata: '',
    models: { codex: 'default', claude: 'default' },
    effort: null,
  };
  const mapped = withCurrentBundledRuntime(savedOld, newBundle, 'win32');
  assert.equal(mapped?.root, newBundle.root);
  assert.equal(mapped?.python, newBundle.python);
  assert.equal(mapped?.tesseract, savedOld.tesseract);
  assert.equal(mapped?.claude, loggedIn);
  assert.equal(
    withCurrentBundledRuntime(
      {
        ...savedOld,
        root: newBundle.root.toUpperCase(),
        python: newBundle.python.toUpperCase(),
      },
      newBundle,
      'win32',
    ),
    null,
  );
  assert.equal(
    withCurrentBundledRuntime(
      { ...savedOld, root: project, python: join(project, '.venv/bin/python') },
      newBundle,
      'win32',
    ),
    null,
  );
  assert.equal(withCurrentBundledRuntime(savedOld, null, 'win32'), null);
  const mappedDirectory = join(base, 'settings-mapped');
  await mkdir(mappedDirectory, { recursive: true });
  await writeFile(
    join(mappedDirectory, 'runtime.json'),
    JSON.stringify({ version: 2, settings: savedOld }),
  );
  const startedWithNew = new RuntimeSettingsService(
    mappedDirectory,
    '',
    async (): Promise<null> => null,
    newBundle,
    async (): Promise<string | null> => loggedIn,
  );
  await startedWithNew.initialize();
  const snapshot = startedWithNew.snapshot();
  assert.equal(snapshot.settings.root, newBundle.root);
  assert.equal(snapshot.saved, true);
  assert.equal(snapshot.restartRequired, false);
  const stored = JSON.parse(
    await readFile(join(mappedDirectory, 'runtime.json'), 'utf8'),
  ) as { settings: { root: string; python: string; claude: string } };
  assert.equal(stored.settings.root, newBundle.root);
  assert.equal(stored.settings.python, newBundle.python);
  assert.equal(stored.settings.claude, loggedIn);
  process.stdout.write(
    'PASS previous bundled runtime is replaced by current\n',
  );

  // D-143: 호출 확인이 돌려준 메시지 종류 이름표는 형식이 맞을 때만 보여 줍니다.
  for (const [event, expected] of [
    ['system:hook_started', 'system:hook_started'],
    ['system:hook\\nC:/Users/secret', undefined],
  ] as const) {
    const pythonDirectory = await mkdtemp(join(base, 'py-'));
    const fakePython = join(pythonDirectory, 'python');
    await writeFile(
      fakePython,
      `#!/bin/sh\ncat <<'JSON'\n{"ok": false, "error": {"code": "ai_cli_event_rejected", "event": "${event}"}}\nJSON\nexit 1\n`,
    );
    await chmod(fakePython, 0o755);
    // 앞선 시험이 적용한 실행 경로 대신 가짜 Python을 쓰도록 시작 환경으로 지정합니다.
    const tested = await (async (): Promise<
      ReturnType<RuntimeSettingsService['snapshot']>
    > => {
      process.env.WIKI_PYTHON = fakePython;
      try {
        const service = new RuntimeSettingsService(
          join(pythonDirectory, 'settings'),
          pythonDirectory,
          async (): Promise<null> => null,
          null,
          async (): Promise<string | null> => loggedIn,
        );
        await service.initialize();
        service.selectProvider('claude');
        return await service.testAi();
      } finally {
        delete process.env.WIKI_PYTHON;
      }
    })();
    assert.equal(tested.cliConnection?.code, 'ai_cli_event_rejected');
    assert.equal(tested.cliConnection?.event, expected);
    assert.match(tested.cliConnection?.message ?? '', /허용하지 않는 동작/u);
  }
  process.stdout.write(
    'PASS rejected event label is shown only when well-formed\n',
  );

  // D-143: 진단 보고서는 앱 데이터 폴더에 새 파일로 저장하고, 기존 보고서는 덮어쓰지 않으며 열기를 요청합니다.
  const reportPython = `#!/bin/sh
out=""
while [ $# -gt 0 ]; do
  if [ "$1" = "--output" ]; then shift; out="$1"; fi
  shift
done
target="$out"
n=1
while [ -e "$target" ]; do target="\${out%.txt}-$n.txt"; n=$((n+1)); done
echo '{"status": "failed"}' > "$target"
exit 1
`;
  const diagnosticBundle = await fakeBundle(
    join(base, 'LLM-Wiki-diag'),
    reportPython,
  );
  const opened: string[] = [];
  const diagnosing = new RuntimeSettingsService(
    join(base, 'app-data', 'runtime-settings'),
    '',
    async (): Promise<null> => null,
    diagnosticBundle,
    async (): Promise<string | null> => loggedIn,
    async (path: string): Promise<string> => {
      opened.push(path);
      return '';
    },
  );
  await diagnosing.initialize();
  const firstReport = (await diagnosing.diagnoseClaude()).diagnosticReport;
  const secondReport = (await diagnosing.diagnoseClaude()).diagnosticReport;
  assert.equal(firstReport?.status, 'saved');
  assert.equal(secondReport?.status, 'saved');
  assert.notEqual(firstReport?.path, secondReport?.path);
  assert.deepEqual(opened, [firstReport?.path, secondReport?.path]);
  assert.equal(
    dirname(firstReport?.path ?? ''),
    join(base, 'app-data', 'diagnostics'),
  );
  assert.deepEqual(
    (await readdir(join(base, 'app-data', 'diagnostics'))).sort(),
    ['claude-connection-report-1.txt', 'claude-connection-report.txt'],
  );
  const broken = new RuntimeSettingsService(
    join(base, 'app-data-broken', 'runtime-settings'),
    '',
    async (): Promise<null> => null,
    await fakeBundle(join(base, 'LLM-Wiki-broken'), '#!/bin/sh\nexit 2\n'),
    async (): Promise<string | null> => loggedIn,
  );
  await broken.initialize();
  const failed = (await broken.diagnoseClaude()).diagnosticReport;
  assert.equal(failed?.status, 'failed');
  assert.equal(failed?.path, null);
  process.stdout.write('PASS claude diagnostic report is saved and opened\n');

  const cannotOpen = new RuntimeSettingsService(
    join(base, 'app-data-open-error', 'runtime-settings'),
    '',
    async (): Promise<null> => null,
    diagnosticBundle,
    async (): Promise<string | null> => loggedIn,
    async (): Promise<string> => {
      throw new Error('private open error');
    },
  );
  await cannotOpen.initialize();
  const unopened = (await cannotOpen.diagnoseClaude()).diagnosticReport;
  assert.equal(unopened?.status, 'saved');
  assert.ok(unopened.path);
  assert.match(unopened.message, /보고서를 열지 못했/u);
  assert.doesNotMatch(unopened.message, /private open error/u);
  assert.ok((await readFile(unopened.path, 'utf8')).length > 0);
  process.stdout.write(
    'PASS report opening failure preserves the saved report\n',
  );

  let ambiguousOpened = false;
  const ambiguous = new RuntimeSettingsService(
    join(base, 'app-data-ambiguous', 'runtime-settings'),
    '',
    async (): Promise<null> => null,
    await fakeBundle(
      join(base, 'LLM-Wiki-ambiguous'),
      reportPython.replace(
        'exit 1\n',
        'cp "$target" "${target%.txt}-2.txt"\nexit 0\n',
      ),
    ),
    async (): Promise<string | null> => loggedIn,
    async (): Promise<string> => {
      ambiguousOpened = true;
      return '';
    },
  );
  await ambiguous.initialize();
  const uncertain = (await ambiguous.diagnoseClaude()).diagnosticReport;
  assert.equal(uncertain?.status, 'failed');
  assert.equal(uncertain?.path, null);
  assert.equal(ambiguousOpened, false);
  assert.equal(
    (await readdir(join(base, 'app-data-ambiguous', 'diagnostics'))).length,
    2,
  );
  process.stdout.write(
    'PASS multiple new reports are retained without choosing one\n',
  );
  await verifyRuntimeDiagnostics(base, loggedIn);
  await verifyAiRestart(base);
}
void main().catch((error: unknown): void => {
  process.stderr.write(
    `${error instanceof Error ? error.stack : String(error)}\n`,
  );
  process.exitCode = 1;
});
