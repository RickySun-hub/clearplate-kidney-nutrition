// Manual, local release gate. No production credentials or data, and no deploy.
import { spawn } from 'node:child_process';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, preview } from 'vite';

const root = fileURLToPath(new URL('../', import.meta.url));
const outDir = await mkdtemp(join(tmpdir(), 'nepholio-verify-'));
const node = process.execPath;
const vite = { root, envDir: false, logLevel: 'silent', build: { outDir, emptyOutDir: true } };
let server;

function run(command, args, env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: root, stdio: 'ignore', timeout: 600000,
      env: { ...process.env, TEST_LEGACY: '', ...env } });
    child.once('error', reject);
    child.once('close', code => code === 0 ? resolve() : reject(new Error('Check failed')));
  });
}

async function check(name, operation) {
  const start = performance.now();
  let ok = false;
  try {
    await operation();
    ok = true;
  } finally {
    // Test output can contain the contents of a record or a full response.
    console.log(JSON.stringify({ check: name, ok, ms: Math.round(performance.now() - start) }));
  }
}

try {
  await check('unit', async () => {
    const tests = [];
    for (const dir of ['src', 'server']) {
      for (const file of await readdir(join(root, dir), { recursive: true })) {
        if (file.endsWith('.test.js')) tests.push(join(dir, file));
      }
    }
    if (!tests.length) throw Error('No tests found');
    await run(node, ['--test', ...tests.sort()]);
  });
  await check('data import', () => run('python3', ['-B', 'scripts/import-usda.test.py']));
  await check('recipe audit', () => run(node, ['scripts/build-recipe-audit.mjs', '--check']));
  await check('journal SQL', () => run(node, ['scripts/test-journal-sql.mjs']));
  await check('production build', async () => {
    await build(vite);
    server = await preview({ ...vite, configFile: false, preview: {
      host: '127.0.0.1', port: 0, strictPort: true, open: false,
    } });
  });
  const port = String(server.httpServer.address().port);
  const browser = (name, legacy = '') => run(node, ['scripts/browser-' + name + '.mjs'],
    { TEST_PRODUCTION: '1', TEST_PORT: port, TEST_LEGACY: legacy });
  for (const suite of ['preview', 'resilience', 'journal', 'food-log', 'navigation', 'recovery', 'layout']) {
    await check(suite, () => browser(suite));
  }
  for (const [mode, flag] of [['daily', ''], ['projected', 'read'], ['legacy', '1']]) {
    await check('care ' + mode, () => browser('reviewed-care', flag));
  }
} catch {
  process.exitCode = 1;
} finally {
  await server?.close();
  await rm(outDir, { recursive: true, force: true });
}
