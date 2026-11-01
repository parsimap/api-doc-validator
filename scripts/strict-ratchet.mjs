// Ratchet for `tsc --strict` errors. The project compiles with `strict: false` today; this
// keeps the strict-mode error count per directory from rising while it is paid down.
//
//   node scripts/strict-ratchet.mjs           fail if any directory has more errors than its baseline
//   node scripts/strict-ratchet.mjs --update  lower the baseline to the current counts
//
// `--update` never raises a directory's count, so new strict errors cannot be absorbed by it.
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { checkRatchet } from './ratchet.mjs';

const tsc = resolve('node_modules', 'typescript', 'lib', 'tsc.js');

const result = spawnSync(
  process.execPath,
  [tsc, '--noEmit', '--strict', '--pretty', 'false'],
  {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  },
);
if (result.error) throw result.error;

const current = {};
for (const line of `${result.stdout}${result.stderr}`.split(/\r?\n/)) {
  const match = /^(.+?)\(\d+,\d+\): error TS\d+:/.exec(line);
  if (!match) continue;
  const file = match[1].replaceAll('\\', '/');
  const directory = file.includes('/')
    ? file.slice(0, file.lastIndexOf('/'))
    : '.';
  current[directory] = (current[directory] ?? 0) + 1;
}

// A non-zero exit without any parsed diagnostic means tsc failed for another reason.
if (result.status !== 0 && Object.keys(current).length === 0) {
  console.error(
    `tsc --strict exited with ${result.status} without reporting diagnostics:\n${result.stdout}${result.stderr}`,
  );
  process.exit(1);
}

const passed = await checkRatchet({
  label: 'Strict-mode errors',
  baselinePath: resolve('quality', 'strict-errors.baseline.json'),
  field: 'directories',
  current,
  update: process.argv.includes('--update'),
  fixHint: 'Fix the new errors; run `npx tsc --noEmit --strict` to list them.',
  updateCommand: 'npm run quality:strict -- --update',
});
if (!passed) process.exit(1);
