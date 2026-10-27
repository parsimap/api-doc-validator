// Entry point: node e2e/run.mjs [filter...]
// Loads every e2e/cases/*.mjs module, registers one node:test test per case, and
// writes e2e/.runs/summary.json. A filter keeps only case IDs that start with it.
import { test, after } from 'node:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { E2E_ROOT, RUNS_ROOT, runCase } from './lib/harness.mjs';

const filters = process.argv.slice(2);
const caseDir = path.join(E2E_ROOT, 'cases');
const modules = (await fs.readdir(caseDir)).filter((file) => file.endsWith('.mjs')).sort();
const summaries = [];

for (const file of modules) {
  const { default: cases } = await import(pathToFileURL(path.join(caseDir, file)).href);
  for (const definition of cases) {
    if (filters.length && !filters.some((filter) => definition.id.startsWith(filter))) continue;
    test(`${definition.id}${definition.title ? ` — ${definition.title}` : ''}`, { timeout: definition.timeoutMs ?? 300_000 }, async () => {
      const summary = await runCase(definition);
      summaries.push(summary);
      const expectedToFail = definition.selfTest === true;
      const failed = summary.failures.length > 0;
      if (expectedToFail) {
        if (!failed) throw new Error('self-test: the planted defect was NOT detected');
        return;
      }
      if (failed) {
        const lines = summary.failures.map((failure) => `  ✗ ${failure.label}\n      expected: ${JSON.stringify(failure.expected)}\n      actual:   ${JSON.stringify(failure.actual)?.slice(0, 600)}${failure.spec ? `\n      spec:     ${failure.spec}` : ''}`);
        throw new Error(`${summary.failures.length} check(s) failed (see e2e/.runs/${definition.id}/result.json)\n${lines.join('\n')}`);
      }
    });
  }
}

after(async () => {
  await fs.mkdir(RUNS_ROOT, { recursive: true });
  const previous = JSON.parse(await fs.readFile(path.join(RUNS_ROOT, 'summary.json'), 'utf8').catch(() => '[]'));
  const merged = new Map(previous.map((item) => [item.id, item]));
  for (const summary of summaries) merged.set(summary.id, {
    id: summary.id,
    failures: summary.failures.length,
    observations: summary.observations.length,
    exitCode: summary.exitCode,
    durationMs: summary.durationMs,
  });
  await fs.writeFile(path.join(RUNS_ROOT, 'summary.json'), JSON.stringify([...merged.values()].sort((a, b) => a.id.localeCompare(b.id)), null, 2));
});
