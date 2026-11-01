import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { runCase, environmentInfo, SUITE, writeJson } from './harness.mjs';
import { cases } from './catalog.mjs';

const filter = process.argv.find((v) => v.startsWith('--filter='))?.slice(9);
const label =
  process.argv.find((v) => v.startsWith('--label='))?.slice(8) ??
  `run-${new Date().toISOString().replaceAll(':', '-')}`;
if (!/^[A-Za-z0-9._-]+$/.test(label))
  throw new Error('Run label must be one safe directory name');
if (new Set(cases.map((c) => c.id)).size !== cases.length)
  throw new Error('Acceptance IDs must be unique');
const runDir = path.join(SUITE, '.runs', label);
await mkdir(path.join(SUITE, '.runs'), { recursive: true });
await mkdir(runDir);
const environment = await environmentInfo();
await writeJson(path.join(runDir, 'environment.json'), environment);
const selected = cases.filter((c) => !filter || new RegExp(filter).test(c.id));
if (!selected.length) throw new Error('Filter selected no acceptance cases');
await writeJson(
  path.join(runDir, 'case-manifest.json'),
  selected.map(({ prepare, verify, ...data }) => data),
);
const results = [];
for (const definition of selected) {
  const result = await runCase(definition, runDir, environment);
  results.push(result);
  const fails = result.assertions.filter((a) =>
    ['fail', 'harness-error', 'unavailable'].includes(a.status),
  );
  console.log(
    `${result.id} ${result.status.toUpperCase()} ${fails.map((a) => a.name).join('; ')}`,
  );
  await writeJson(path.join(runDir, 'summary.json'), {
    environment,
    total: results.length,
    counts: Object.fromEntries(
      ['pass', 'fail', 'harness-error', 'unavailable'].map((s) => [
        s,
        results.filter((r) => r.status === s).length,
      ]),
    ),
    results,
  });
}
console.log(`Evidence: ${runDir}`);
process.exitCode = results.some((r) => r.status !== 'pass') ? 1 : 0;
