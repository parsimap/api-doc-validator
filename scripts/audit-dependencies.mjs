import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const BLOCKING = new Set(['high', 'critical']);

const { accepted } = JSON.parse(
  await readFile(resolve('quality', 'dependency-advisories.json'), 'utf8'),
);
const result = spawnSync('npm audit --package-lock-only --json', {
  encoding: 'utf8',
  maxBuffer: 64 * 1024 * 1024,
  shell: true,
});
if (result.error) throw result.error;

let report;
try {
  report = JSON.parse(result.stdout);
} catch {
  report = {};
}
// A registry failure also prints JSON, so an answer without a vulnerability list is not a clean audit.
if (!report.vulnerabilities) {
  console.error(
    `npm audit did not complete:\n${result.stdout}${result.stderr}`,
  );
  process.exit(1);
}

const advisories = new Map();
for (const { via } of Object.values(report.vulnerabilities))
  for (const advisory of via)
    if (typeof advisory === 'object' && BLOCKING.has(advisory.severity))
      advisories.set(advisory.url.split('/').at(-1), advisory);

const unlisted = [...advisories].filter(([id]) => !(id in accepted));
const stale = Object.keys(accepted).filter((id) => !advisories.has(id));

for (const [id, advisory] of advisories)
  console.log(
    `${id in accepted ? 'accepted' : 'BLOCKING'} ${id} ${advisory.severity} ${advisory.name}: ${advisory.title}`,
  );
for (const id of stale)
  console.log(
    `STALE ${id} no longer applies; remove it from quality/dependency-advisories.json`,
  );
console.log(
  `${advisories.size} high or critical advisories: ${unlisted.length} blocking, ${stale.length} stale exceptions.`,
);
process.exit(unlisted.length || stale.length ? 1 : 0);
