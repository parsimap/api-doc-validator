// S16: the same input twice gives the same package, apart from fields that change by design.
// S17: command-line behaviour.
import fs from 'node:fs/promises';
import path from 'node:path';
import { widgetsWorld } from '../lib/fixtures.mjs';
import { json } from '../lib/world.mjs';
import { listFiles, runCli } from '../lib/harness.mjs';

// Fields documented or self-evidently volatile: wall-clock times, the run ID, measured latency,
// and HTTP date headers. Everything else must be byte-identical after JSON canonicalisation.
const VOLATILE_KEYS = new Set(['generatedAt', 'startedAt', 'completedAt', 'capturedAt', 'latencyMs', 'durationMs', 'elapsedMs']);
const VOLATILE_PATHS = [/^manifest\.json:\/run\/id$/, /\/headers\/date$/];

function canonical(value, file, pointer = '') {
  if (Array.isArray(value)) {
    const items = value.map((item, index) => canonical(item, file, `${pointer}/${index}`));
    // Arrays of evidence/source IDs are sorted by ID, and runtime IDs derive from the run ID.
    if (items.every((item) => typeof item === 'string' && /^(evidence|source):/.test(item))) return [...items].sort();
    // Lists of evidence entries are ordered by evidence ID, which is run-derived for observed evidence.
    if (items.length && items.every((item) => item && typeof item === 'object') && items.some((item) => /^(evidence|source):/.test(String(item.evidenceId ?? item.sourceId ?? item.id ?? '')))) return [...items].sort((x, y) => JSON.stringify(x).localeCompare(JSON.stringify(y)));
    return items;
  }
  if (value && typeof value === 'object') {
    // A runtime snapshot's revision is the run ID by design.
    if (value.kind === 'run' && typeof value.value === 'string') return { kind: 'run', value: '<volatile>' };
    return Object.fromEntries(Object.keys(value).sort().flatMap((key) => {
      const child = `${pointer}/${key}`;
      if (VOLATILE_KEYS.has(key) || VOLATILE_PATHS.some((pattern) => pattern.test(`${file}:${child}`))) return [[key, '<volatile>']];
      return [[key, canonical(value[key], file, child)]];
    }));
  }
  return value;
}

/** First differing JSON pointers between two documents. */
function differences(a, b, pointer = '', out = []) {
  if (out.length > 5) return out;
  if (JSON.stringify(a) === JSON.stringify(b)) return out;
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) differences(a[key], b[key], `${pointer}/${key}`, out);
  } else out.push({ pointer, first: JSON.stringify(a)?.slice(0, 120), second: JSON.stringify(b)?.slice(0, 120) });
  return out;
}

export default [
  {
    id: 'S16-repeat',
    title: 'two identical runs produce identical packages apart from volatile fields',
    spec: ['README#generic-probes: Probes are deterministic', 'ARCHITECTURE_AND_ROADMAP.md: stable identities'],
    async setup(w, ctx) { return { config: widgetsWorld(w, ctx), envFile: { API_KEY: ctx.secret } }; },
    async verify(result, v, ctx) {
      const second = path.join(ctx.caseDir, 'out-2');
      const rerun = await runCli({ args: [...result.args, '--out', second], cwd: ctx.caseDir });
      v.equal('second run exit code', rerun.code, 0);
      const list = async (root) => (await listFiles(root)).map((file) => path.relative(root, file).split(path.sep).join('/')).sort();
      const firstFiles = await list(result.outDir);
      const secondFiles = await list(second);
      v.equal('same file list', secondFiles, firstFiles, 'determinism');
      // The runtime snapshot's revision is the run ID (revision.kind 'run'), so its source ID and the IDs of
      // observed evidence derive from a volatile value. Map them from the second run onto the first.
      const idMap = new Map();
      const [ledgerA, ledgerB] = await Promise.all([result.json('evidence-ledger.json'), fs.readFile(path.join(second, 'evidence-ledger.json'), 'utf8').then(JSON.parse)]);
      const key = (item) => `${item.subject?.id}|${item.source?.pointer}|${item.modality}`;
      const runtimeA = new Map(ledgerA.evidence.filter((item) => item.modality === 'observed').map((item) => [key(item), item]));
      for (const item of ledgerB.evidence.filter((entry) => entry.modality === 'observed')) {
        const twin = runtimeA.get(key(item));
        if (twin) { idMap.set(item.id, twin.id); idMap.set(item.source.sourceId, twin.source.sourceId); }
      }
      const remap = (textValue) => [...idMap].reduce((acc, [from, to]) => acc.replaceAll(from, to), textValue);
      const differing = [];
      for (const file of firstFiles.filter((name) => secondFiles.includes(name))) {
        const [a, rawB] = await Promise.all([fs.readFile(path.join(result.outDir, file), 'utf8'), fs.readFile(path.join(second, file), 'utf8')]);
        const b = remap(rawB);
        if (file.endsWith('.json')) {
          const ca = canonical(JSON.parse(a), file);
          const cb = canonical(JSON.parse(b.replaceAll(second.replaceAll('\\', '\\\\'), result.outDir.replaceAll('\\', '\\\\'))), file);
          const diff = differences(ca, cb);
          if (diff.length) differing.push({ file, diff });
        } else if (a.replaceAll(second, result.outDir) !== b.replaceAll(second, result.outDir)) {
          const lines = (text) => text.split('\n');
          const index = lines(a).findIndex((line, i) => line !== lines(b.replaceAll(second, result.outDir))[i]);
          differing.push({ file, line: index + 1, first: lines(a)[index]?.slice(0, 160), second: lines(b)[index]?.slice(0, 160) });
        }
      }
      v.equal('no differences outside volatile fields', differing.slice(0, 12), [], 'determinism');
    },
  },
  {
    id: 'S17-help',
    title: '--help prints usage, touches nothing',
    spec: ['src/config.ts HELP'],
    checks: { traffic: false },
    async setup() { return { args: ['--help'], useEnvFile: false }; },
    async verify(result, v) {
      v.equal('exit code', result.code, 0);
      v.match('usage shown', result.stdout, /Usage:/);
      v.equal('no requests', result.logs.docs.length + result.logs.api.length, 0);
    },
  },
  {
    id: 'S17-relative-page',
    title: '--page with a relative path analyses only that page',
    spec: ['README#analyze-selected-pages: Relative paths are supported'],
    async setup(w, ctx) { return { config: widgetsWorld(w, ctx), envFile: { API_KEY: ctx.secret }, args: ['--page', '/docs/widgets', '--dry-run'] }; },
    async verify(result, v) {
      v.equal('exit code', result.code, 0);
      v.equal('only the selected page is fetched', [...new Set(result.logs.docs.map((entry) => entry.path))], ['/docs/widgets'], 'README#analyze-selected-pages');
    },
  },
  {
    id: 'S17-all-overrides-pages',
    title: '--all crawls the whole site even when the config selects pages',
    spec: ['README#analyze-the-whole-documentation-site: --all for a one-off whole-site run'],
    async setup(w, ctx) { return { config: { ...widgetsWorld(w, ctx), pages: ['/docs/widgets'] }, envFile: { API_KEY: ctx.secret }, args: ['--all', '--dry-run'] }; },
    async verify(result, v) {
      v.includes('the site root is crawled', result.logs.docs.map((entry) => entry.path), '/docs/', 'README#analyze-the-whole-documentation-site');
    },
  },
  {
    id: 'S17-docs-api-flags',
    title: '--docs and --api work without a config file',
    spec: ['src/config.ts HELP: npm start -- --docs <url> --api <url>'],
    async setup(w, ctx) { widgetsWorld(w, ctx); return { args: ['--docs', `${w.docs.origin}/docs/`, '--api', `${w.api.origin}/`, '--out', ctx.outDir, '--dry-run'], useEnvFile: false }; },
    async verify(result, v) {
      v.equal('exit code', result.code, 0);
      v.equal('one operation', (await result.json('inventory.json'))?.operations?.length, 1);
    },
  },
  {
    id: 'S17-invalid-max-pages',
    title: '--max-pages with a non-number is rejected before any request',
    spec: ['src/config.ts: --max-pages must be a positive integer'],
    checks: { traffic: false },
    async setup(w, ctx) { return { config: widgetsWorld(w, ctx), envFile: { API_KEY: ctx.secret }, args: ['--max-pages', 'many'] }; },
    async verify(result, v) {
      v.equal('exit code', result.code, 1);
      v.equal('no requests', result.logs.docs.length + result.logs.api.length, 0);
      v.match('message names the flag', result.stderr, /--max-pages/);
    },
  },
  {
    id: 'S17-exit-with-failures',
    title: 'the exit code when validation finds failures and readiness is blocked',
    spec: ['No document defines exit codes for findings (doc gap); README#readiness-gates'],
    async setup(w, ctx) {
      return { config: widgetsWorld(w, ctx, { endpoint: ({ response }) => json(response, 200, { status: 'ERROR' }) }), envFile: { API_KEY: ctx.secret } };
    },
    async verify(result, v) {
      const readiness = await result.json('release-readiness.json');
      v.equal('readiness is blocked', readiness?.outcome, 'blocked');
      v.observe('exit code with failures and blocked readiness (undocumented)', result.code);
      v.observe('stdout summary', result.stdout.split('\n').filter(Boolean).slice(-2));
    },
  },
];
