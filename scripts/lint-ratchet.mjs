// Ratchet for oxlint warnings. Size, complexity, and correctness rules only warn, so `npm run lint`
// passes with them; this keeps each rule's warning count from rising while they are paid down.
//
//   node scripts/lint-ratchet.mjs           fail if any rule has more warnings than its baseline
//   node scripts/lint-ratchet.mjs --update  lower the baseline to the current counts
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { checkRatchet } from './ratchet.mjs';

// The same paths `npm run lint` checks.
const PATHS = ['src', 'test', 'scripts', 'e2e-independent'];
const oxlint = resolve('node_modules', 'oxlint', 'bin', 'oxlint');

const result = spawnSync(
  process.execPath,
  [oxlint, '--format=json', ...PATHS],
  { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
);
if (result.error) throw result.error;

let report;
try {
  report = JSON.parse(result.stdout);
} catch {
  console.error(
    `oxlint did not produce a JSON report (exit ${result.status}):\n${result.stdout}${result.stderr}`,
  );
  process.exit(1);
}

const current = {};
for (const diagnostic of report.diagnostics ?? []) {
  if (diagnostic.severity !== 'warning') continue;
  current[diagnostic.code] = (current[diagnostic.code] ?? 0) + 1;
}

const passed = await checkRatchet({
  label: 'Lint warnings',
  baselinePath: resolve('quality', 'lint-warnings.baseline.json'),
  field: 'rules',
  current,
  update: process.argv.includes('--update'),
  fixHint: 'Fix the new warnings; run `npm run lint` to list them.',
  updateCommand: 'npm run quality:lint -- --update',
});
if (!passed) process.exit(1);
