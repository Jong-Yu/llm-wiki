import { mkdtemp, rm } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCheck } from '../testRuntime.mjs';
const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const temporary = await mkdtemp('/private/tmp/wiki-comparison-check-');
try {
  await buildCheck({
    appRoot,
    entry: 'tests/knowledge-comparisons/verify.ts',
    outDir: temporary,
  });
  const child = spawn(process.execPath, [join(temporary, 'verify.mjs')], {
    cwd: appRoot,
    env: {
      ...process.env,
      WIKI_COMPARISON_TEST_ROOT: temporary,
      WIKI_COMPARISON_PYTHON: join(appRoot, '../.venv/bin/python'),
    },
    stdio: 'inherit',
  });
  const code = await new Promise((done, fail) => {
    child.once('error', fail);
    child.once('exit', done);
  });
  if (code !== 0) throw new Error(`Comparison verification: ${code}`);
} finally {
  await rm(temporary, { recursive: true, force: true });
}
