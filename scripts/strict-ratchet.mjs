// Ratchet for `tsc --strict` errors. The project compiles with `strict: false` today; this
// keeps the strict-mode error count per directory from rising while it is paid down.
//
//   node scripts/strict-ratchet.mjs           fail if any directory has more errors than its baseline
//   node scripts/strict-ratchet.mjs --update  lower the baseline to the current counts
//
// `--update` never raises a directory's count, so new strict errors cannot be absorbed by it.
import { spawnSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const baselinePath = resolve('quality', 'strict-errors.baseline.json');
const tsc = resolve('node_modules', 'typescript', 'lib', 'tsc.js');
const update = process.argv.includes('--update');

const result = spawnSync(process.execPath, [tsc, '--noEmit', '--strict', '--pretty', 'false'], {
  encoding: 'utf8',
  maxBuffer: 64 * 1024 * 1024,
});
if (result.error) throw result.error;

const current = {};
for (const line of `${result.stdout}${result.stderr}`.split(/\r?\n/)) {
  const match = /^(.+?)\(\d+,\d+\): error TS\d+:/.exec(line);
  if (!match) continue;
  const file = match[1].replaceAll('\\', '/');
  const directory = file.includes('/') ? file.slice(0, file.lastIndexOf('/')) : '.';
  current[directory] = (current[directory] ?? 0) + 1;
}

// A non-zero exit without any parsed diagnostic means tsc failed for another reason.
if (result.status !== 0 && Object.keys(current).length === 0) {
  console.error(`tsc --strict exited with ${result.status} without reporting diagnostics:\n${result.stdout}${result.stderr}`);
  process.exit(1);
}

const baseline = JSON.parse(await readFile(baselinePath, 'utf8')).directories;
const directories = [...new Set([...Object.keys(baseline), ...Object.keys(current)])].sort();
const total = (counts) => Object.values(counts).reduce((sum, count) => sum + count, 0);

const regressions = [];
const improvements = [];
for (const directory of directories) {
  const allowed = baseline[directory] ?? 0;
  const actual = current[directory] ?? 0;
  if (actual > allowed) regressions.push(`  ${directory}: ${actual} (baseline ${allowed}, +${actual - allowed})`);
  else if (actual < allowed) improvements.push(`  ${directory}: ${actual} (baseline ${allowed}, -${allowed - actual})`);
}

console.log(`Strict-mode errors: ${total(current)} (baseline ${total(baseline)})`);
if (improvements.length) console.log(`Below baseline:\n${improvements.join('\n')}`);

if (regressions.length) {
  console.error(`Strict-mode errors rose above the baseline:\n${regressions.join('\n')}`);
  console.error('Fix the new errors; run `npx tsc --noEmit --strict` to list them.');
  process.exit(1);
}

if (update && improvements.length) {
  const lowered = Object.fromEntries(directories
    .map((directory) => [directory, Math.min(baseline[directory] ?? 0, current[directory] ?? 0)])
    .filter(([, count]) => count > 0));
  await writeFile(baselinePath, `${JSON.stringify({ directories: lowered }, null, 2)}\n`);
  console.log(`Lowered ${baselinePath} to ${total(lowered)}.`);
} else if (improvements.length) {
  console.log('Run `npm run quality:strict -- --update` to lock in the improvement.');
}
