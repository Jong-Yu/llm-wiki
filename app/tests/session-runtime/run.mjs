import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import electron from 'electron';
import { buildCheck } from '../testRuntime.mjs';
const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const temporary = await realpath(
  await mkdtemp(join(tmpdir(), 'wiki-runtime-check-')),
);
try {
  for (const target of process.argv.includes('--lifetime')
    ? ['lifetime']
    : process.argv.includes('--boundaries')
      ? ['boundaries']
      : process.argv.includes('--web-search')
        ? ['web-research']
        : process.argv.includes('--live-usage')
          ? ['live-usage']
          : process.argv.includes('--cli-connection')
            ? ['cli-connection']
            : process.argv.includes('--topic-wiki')
              ? ['topic-wiki']
              : process.argv.includes('--verify')
                ? ['verify']
                : ['verify', 'lifetime', 'cli-connection', 'topic-wiki']) {
    await buildCheck({
      appRoot,
      entry: `tests/session-runtime/${target}.ts`,
      outDir: temporary,
      fileName: `${target}.mjs`,
    });
    const child = spawn(
      target === 'lifetime' ? electron : process.execPath,
      [join(temporary, `${target}.mjs`)],
      {
        cwd: appRoot,
        env: {
          ...process.env,
          ELECTRON_RUN_AS_NODE: '',
          WIKI_RUNTIME_TEST_ROOT: temporary,
          WIKI_RUNTIME_PYTHON:
            process.env.WIKI_RUNTIME_PYTHON ??
            join(appRoot, '../.venv/bin/python'),
        },
        stdio: 'inherit',
      },
    );
    const code = await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', resolve);
    });
    if (code !== 0) throw new Error(`${target}: ${code}`);
  }
} finally {
  await rm(temporary, { recursive: true, force: true });
}
