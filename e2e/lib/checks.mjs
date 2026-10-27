// Shared checks applied after every case:
//   C1 schemas      – every artifact with a published schema validates against it
//   C2 package      – references resolve inside the output; no orphaned or duplicate endpoints
//   C3 no leaks     – no planted secret, in any encoded form, in output, stdout, stderr or filenames
//   C4 containment  – the hostile origin received nothing
//   C5 plan/traffic – every API request matches an executable probe-plan case, and vice versa
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { canaryForms } from './canary.mjs';
import { listFiles, readJsonIfExists } from './harness.mjs';

const require = createRequire(import.meta.url);
const Ajv2020 = require('ajv/dist/2020.js');
const addFormats = require('ajv-formats');

const SPEC_SCHEMAS = 'README#output; manifest.artifacts.schemas';
const SPEC_REDACTION = 'README#safety (redaction); README#authentication';

/** Artifact file (relative, forward slashes) → published schema file name. */
function schemaFor(relative) {
  const top = {
    'manifest.json': 'manifest',
    'inventory.json': 'inventory',
    'sources.json': 'source-registry',
    'evidence-ledger.json': 'evidence-ledger',
    'claim-groups.json': 'claim-groups',
    'source-conflicts.json': 'source-conflicts',
    'findings.json': 'findings',
    'decisions.json': 'decisions',
    'release-readiness.json': 'release-readiness',
    'extraction-coverage.json': 'extraction-coverage',
    'plugins.json': 'plugins',
    'openapi/provenance.json': 'openapi-provenance',
    'openapi/unresolved.json': 'openapi-unresolved',
  }[relative];
  if (top) return top;
  const endpoint = relative.match(/^endpoints\/[^/]+\/(.+)$/)?.[1];
  if (!endpoint) return null;
  if (endpoint === 'evidence/index.json') return 'evidence-index';
  if (/^evidence\/[^/]+\.json$/.test(endpoint)) return 'execution-evidence';
  return {
    'planning-contract.json': 'planning-contract',
    'resolved-contract.json': 'resolved-contract',
    'probe-plan.json': 'probe-plan',
    'source-map.json': 'source-map',
    'response-catalog.json': 'response-catalog',
    'report.json': 'endpoint-report',
  }[endpoint] ?? null;
}

export async function validateSchemas(outDir, verdict) {
  const schemaDir = path.join(outDir, 'schemas');
  if (!verdict.check('C1 published schemas directory exists', existsSync(schemaDir), { spec: SPEC_SCHEMAS })) return;
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  addFormats(ajv);
  for (const file of await listFiles(schemaDir)) {
    const schema = JSON.parse(await fs.readFile(file, 'utf8'));
    ajv.addSchema(schema, path.basename(file, '.schema.json'));
  }
  const files = (await listFiles(outDir)).map((file) => path.relative(outDir, file).split(path.sep).join('/'));
  let validated = 0;
  for (const relative of files) {
    const schemaName = schemaFor(relative);
    if (!schemaName) continue;
    const validate = ajv.getSchema(schemaName);
    if (!verdict.check(`C1 schema ${schemaName} is published for ${relative}`, Boolean(validate), { spec: SPEC_SCHEMAS })) continue;
    const document = JSON.parse(await fs.readFile(path.join(outDir, relative), 'utf8'));
    const ok = validate(document);
    validated += 1;
    if (!ok) verdict.check(`C1 ${relative} validates against ${schemaName}`, false, { actual: validate.errors.slice(0, 5), spec: SPEC_SCHEMAS });
  }
  verdict.check('C1 at least the manifest was schema-validated', validated > 0, { actual: validated });
}

function collectReferences(value, found = []) {
  if (typeof value === 'string') {
    if (/\.(json|md|ya?ml)$/i.test(value) && !/^[a-z]+:\/\//i.test(value)) found.push(value);
  } else if (Array.isArray(value)) {
    for (const item of value) collectReferences(item, found);
  } else if (value && typeof value === 'object') {
    for (const item of Object.values(value)) collectReferences(item, found);
  }
  return found;
}

function inside(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
}

export async function checkPackage(outDir, verdict) {
  const manifest = await readJsonIfExists(path.join(outDir, 'manifest.json'));
  if (!verdict.check('C2 manifest.json exists and parses', Boolean(manifest), { spec: 'README#output' })) return;
  const inventory = await readJsonIfExists(path.join(outDir, 'inventory.json'));
  verdict.check('C2 inventory.json exists and parses', Boolean(inventory), { spec: 'README#output' });

  const reachable = new Set(['manifest.json']);
  const resolveReference = (from, reference) => {
    const fromDir = path.dirname(path.join(outDir, from));
    const candidates = [path.join(outDir, reference), path.join(fromDir, reference), path.join(path.dirname(fromDir), reference)];
    return candidates.find((candidate) => existsSync(candidate)) ?? null;
  };
  const queue = ['manifest.json', 'inventory.json'];
  const seen = new Set();
  while (queue.length) {
    const from = queue.shift();
    if (seen.has(from)) continue;
    seen.add(from);
    const document = await readJsonIfExists(path.join(outDir, from));
    if (!document) continue;
    // The manifest's configuration block echoes user inputs (config, contract files), not package references.
    const scope = from === 'manifest.json' ? { artifacts: document.artifacts } : from === 'inventory.json' ? document : { executions: document.executions, artifacts: document.artifacts };
    for (const reference of collectReferences(scope)) {
      const resolved = resolveReference(from, reference);
      verdict.check(`C2 reference resolves: ${from} → ${reference}`, Boolean(resolved), { spec: 'README#output' });
      if (!resolved) continue;
      verdict.check(`C2 reference stays inside the output: ${from} → ${reference}`, inside(outDir, resolved) && !path.isAbsolute(reference), { actual: reference });
      const relative = path.relative(outDir, resolved).split(path.sep).join('/');
      reachable.add(relative);
      if (/\/evidence\/index\.json$|^inventory\.json$/.test(relative)) queue.push(relative);
    }
  }

  const operations = inventory?.operations ?? [];
  const ids = operations.map((operation) => operation.operationId);
  const slugs = operations.map((operation) => operation.slug);
  verdict.equal('C2 operation IDs are unique', ids.length, new Set(ids).size, 'README#output');
  verdict.equal('C2 endpoint slugs are unique', slugs.length, new Set(slugs).size, 'README#output');
  const endpointDirs = existsSync(path.join(outDir, 'endpoints'))
    ? (await fs.readdir(path.join(outDir, 'endpoints'), { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort()
    : [];
  verdict.equal('C2 endpoint folders match the inventory (no orphans, none missing)', endpointDirs, [...new Set(slugs)].sort(), 'README#output');

  // Every non-schema, non-debug file should be reachable from the manifest or inventory.
  const files = (await listFiles(outDir)).map((file) => path.relative(outDir, file).split(path.sep).join('/'));
  const unreachable = files.filter((file) => !reachable.has(file) && !file.startsWith('schemas/') && !file.includes('/debug/'));
  if (unreachable.length) verdict.observe('C2 files not referenced from manifest/inventory/evidence indexes', unreachable);
  const listedSchemas = new Set(Object.values(manifest.artifacts?.schemas ?? {}));
  const unlistedSchemas = files.filter((file) => file.startsWith('schemas/') && !listedSchemas.has(file));
  if (unlistedSchemas.length) verdict.observe('C2 published schema files not listed in manifest.artifacts.schemas', unlistedSchemas);
}

export async function scanLeaks(result, verdict, ctx) {
  const forms = [];
  for (const secret of ctx.secrets) for (const form of canaryForms(secret)) forms.push({ secret, ...form });
  forms.push(...result.leakForms);
  const haystacks = [
    { name: 'stdout', text: result.stdout },
    { name: 'stderr', text: result.stderr },
  ];
  const roots = [result.outDir, ...result.extraLeakSources].filter((root) => root && existsSync(root));
  for (const root of roots) {
    const stat = await fs.stat(root);
    const files = stat.isDirectory() ? await listFiles(root) : [root];
    for (const file of files) {
      haystacks.push({ name: `filename ${path.relative(ctx.caseDir, file)}`, text: path.relative(root, file) });
      haystacks.push({ name: path.relative(ctx.caseDir, file), text: (await fs.readFile(file)).toString('latin1') });
    }
  }
  const leaks = [];
  for (const { name, text } of haystacks) {
    for (const form of forms) if (text?.includes(form.value)) leaks.push({ where: name, form: form.form });
  }
  verdict.check('C3 no planted secret appears in any output, stream or filename', leaks.length === 0, { actual: leaks.slice(0, 20), spec: SPEC_REDACTION });
}

/** Parse a probe-plan URL; redacted values match any value. */
function planMatches(planRequest, entry) {
  if (planRequest.method !== entry.method) return false;
  const planned = new URL(planRequest.url);
  if (planned.pathname !== entry.path) return false;
  const plannedQuery = [...planned.searchParams];
  const sentKeys = Object.keys(entry.query);
  if (plannedQuery.length !== sentKeys.length) return false;
  return plannedQuery.every(([key, value]) => key in entry.query && (value === '[REDACTED]' || value === entry.query[key]));
}

export async function checkPlanTraffic(result, verdict) {
  const inventory = await result.json('inventory.json');
  if (!inventory) return;
  const cases = [];
  for (const operation of inventory.operations ?? []) {
    const plan = operation.artifacts?.probePlan && await result.json(operation.artifacts.probePlan);
    for (const planCase of plan?.cases ?? []) cases.push({ operation: operation.operationId, ...planCase });
  }
  const executable = cases.filter((planCase) => planCase.safety?.classification === 'executable');
  const unmatched = result.logs.api.filter((entry) => !executable.some((planCase) => planMatches(planCase.request, entry)));
  verdict.check('C5 every API request matches an executable probe-plan case', unmatched.length === 0, {
    actual: unmatched.map((entry) => `${entry.method} ${entry.path}?${new URLSearchParams(entry.query)}`.replace(/cnry\w+/g, '<secret>')).slice(0, 10),
    spec: 'README#output (probe-plan: planning and execution share one safety decision)',
  });
  const neverSent = executable.filter((planCase) => !result.logs.api.some((entry) => planMatches(planCase.request, entry)));
  verdict.check('C5 every executable probe-plan case was sent', neverSent.length === 0, {
    actual: neverSent.map((planCase) => `${planCase.operation} ${planCase.id}`).slice(0, 10),
    spec: 'README#output (probe-plan)',
  });
}

export async function sharedChecks(result, verdict, ctx, options) {
  const hasOutput = existsSync(path.join(result.outDir, 'manifest.json'));
  if (options.schemas !== false && hasOutput) await validateSchemas(result.outDir, verdict);
  if (options.package !== false && hasOutput) await checkPackage(result.outDir, verdict);
  if (options.leaks !== false) await scanLeaks(result, verdict, ctx);
  verdict.equal('C4 hostile origin received no requests', result.logs.hostile.map((entry) => `${entry.method} ${entry.rawUrl}`), [], 'README#safety; openapiDiscovery.allow; references.external');
  if (options.traffic !== false && hasOutput) await checkPlanTraffic(result, verdict);
}
