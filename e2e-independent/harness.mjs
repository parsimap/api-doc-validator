import http from 'node:http';
import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { isDeepStrictEqual } from 'node:util';
import { createHash } from 'node:crypto';
import Ajv2020 from 'ajv/dist/2020.js';
import { graphIssues, candidateProvenanceIssues } from './integrity.mjs';
import YAML from 'yaml';
import { Validator } from '@seriousme/openapi-schema-validator';
import addFormats from 'ajv-formats';

export const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
export const SUITE = path.join(ROOT, 'e2e-independent');
export const ORIGINS = Object.freeze(
  Object.fromEntries(
    Object.entries({
      docs: 43181,
      api: 43182,
      forbidden: 43183,
      token: 43184,
      allowed: 43185,
    }).map(([k, p]) => [k, `http://127.0.0.1:${p}`]),
  ),
);
export const SOURCE = {
  config: 'docs/configuration.md#configuration-validation',
  sources: 'docs/configuration.md#configured-sources',
  manual: 'docs/configuration.md#explicit-contract-files',
  safety: 'docs/safety.md',
  output: 'docs/output.md',
  probes: 'docs/how-it-works.md#generic-probes',
  results: 'docs/how-it-works.md#overall-execution-result',
  openapi: 'docs/openapi-support.md',
  plugin: 'docs/extension-api.md',
  readiness: 'docs/output.md#readiness-gates',
  inspect: 'docs/cli.md#inspect-a-documentation-source',
  matrix: 'docs/phase-1-3-test-contract-matrix.md',
};
export const digest = (value) =>
  createHash('sha256')
    .update(typeof value === 'string' ? value : JSON.stringify(value))
    .digest('hex');
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export function checkValue(actual, expected) {
  return isDeepStrictEqual(actual, expected);
}
export function secretForms(secret) {
  const forms = [
    secret,
    encodeURIComponent(secret),
    encodeURIComponent(encodeURIComponent(secret)),
    JSON.stringify(secret).slice(1, -1),
    Buffer.from(secret).toString('base64'),
  ];
  return [
    ...new Set(
      forms.flatMap((form) => [
        form,
        form.replace(/%[A-F0-9]{2}/g, (escape) => escape.toLowerCase()),
      ]),
    ),
  ].filter(Boolean);
}
export function scanSecrets(text, secrets) {
  const layers = new Set([text]);
  function parse(value, depth = 0) {
    if (depth > 5 || !value) return;
    if (typeof value === 'string') {
      layers.add(value);
      try {
        const decoded = decodeURIComponent(value);
        if (decoded !== value) {
          layers.add(decoded);
          parse(decoded, depth + 1);
        }
      } catch {}
      if (/^[\s]*[[{"]/.test(value))
        try {
          parse(JSON.parse(value), depth + 1);
        } catch {}
    } else if (typeof value === 'object')
      for (const [k, v] of Object.entries(value)) {
        layers.add(k);
        parse(v, depth + 1);
      }
  }
  try {
    parse(JSON.parse(text));
  } catch {}
  return [
    ...new Map(
      secrets
        .flatMap((secret) =>
          secretForms(secret)
            .filter((form) => [...layers].some((layer) => layer.includes(form)))
            .map((form) => ({ hash: digest(form), length: form.length })),
        )
        .map((item) => [item.hash, item]),
    ).values(),
  ];
}
export function safeEnv(extra = {}) {
  const env = {};
  for (const key of [
    'SystemRoot',
    'SYSTEMROOT',
    'WINDIR',
    'ComSpec',
    'COMSPEC',
    'PATH',
    'PATHEXT',
    'TEMP',
    'TMP',
  ])
    if (process.env[key]) env[key] = process.env[key];
  return { ...env, LANG: 'en_US.UTF-8', TZ: 'UTC', NO_COLOR: '1', ...extra };
}
export async function filesUnder(dir) {
  const result = [];
  try {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const name = path.join(dir, entry.name);
      if (entry.isDirectory()) result.push(...(await filesUnder(name)));
      else result.push(name);
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  return result.sort();
}
export async function writeJson(file, value) {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(value, null, 2));
}
export async function json(file) {
  return JSON.parse(await readFile(file, 'utf8'));
}
async function repositoryCommit() {
  let gitDir = path.join(ROOT, '.git');
  const dotGit = await stat(gitDir);
  if (dotGit.isFile()) {
    const pointer = (await readFile(gitDir, 'utf8')).trim();
    if (!pointer.startsWith('gitdir: '))
      throw new Error('Unsupported .git file');
    gitDir = path.resolve(ROOT, pointer.slice(8));
  }
  const head = (await readFile(path.join(gitDir, 'HEAD'), 'utf8')).trim();
  if (!head.startsWith('ref: ')) return head;
  const ref = head.slice(5);
  const roots = [gitDir];
  try {
    roots.push(
      path.resolve(
        gitDir,
        (await readFile(path.join(gitDir, 'commondir'), 'utf8')).trim(),
      ),
    );
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  for (const root of roots)
    try {
      return (await readFile(path.join(root, ref), 'utf8')).trim();
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  for (const root of roots)
    try {
      const packed = await readFile(path.join(root, 'packed-refs'), 'utf8');
      const match = packed.match(
        new RegExp(
          `^([0-9a-f]{40}) ${ref.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`,
          'm',
        ),
      );
      if (match) return match[1];
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  throw new Error(`Cannot resolve Git ref ${ref}`);
}
export function manualOperation(overrides = {}) {
  return {
    endpoint: { method: 'GET', path: '/widgets' },
    parameters: [],
    requestExamples: [{ method: 'GET', url: `${ORIGINS.api}/widgets` }],
    responseFields: [{ path: 'ok', type: 'boolean', required: true }],
    completeness: { parameters: 'complete', responses: 'complete' },
    ...overrides,
  };
}
export function specDocument(overrides = {}) {
  return {
    openapi: '3.1.0',
    info: { title: 'Independent widgets', version: '1.0.0' },
    servers: [{ url: ORIGINS.api }],
    paths: {
      '/widgets': {
        get: {
          operationId: 'listWidgets',
          parameters: [],
          responses: {
            200: {
              description: 'OK',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['ok'],
                    properties: { ok: { type: 'boolean' } },
                  },
                  example: { ok: true },
                },
              },
            },
          },
        },
      },
    },
    ...overrides,
  };
}
export function htmlDocument({
  method = 'GET',
  pathname = '/widgets',
  parameters = [],
  fields = [['ok', 'boolean', 'true']],
  example = `${ORIGINS.api}/widgets`,
  before = '',
  after = '',
} = {}) {
  const table = (heading, heads, rows) =>
    `<h2>${heading}</h2><table><thead><tr>${heads.map((v) => `<th>${v}</th>`).join('')}</tr></thead><tbody>${rows.map((row) => `<tr>${row.map((v) => `<td>${v}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
  return `<!doctype html><html><body>${before}<main><section data-method="${method}" data-path="${pathname}"><h1>${method} ${pathname}</h1>${parameters.length ? table('Parameters', ['Name', 'Type', 'Required', 'Example', 'Allowed values', 'Minimum', 'Maximum'], parameters) : ''}<h2>Request</h2><pre><code>curl '${example}'</code></pre>${table('Response schema', ['Path', 'Type', 'Required'], fields)}<h2>Response example</h2><pre><code>{"ok":true}</code></pre></section></main>${after}</body></html>`;
}

class Assertions {
  constructor() {
    this.items = [];
  }
  equal(name, actual, expected, source, kind = 'fail') {
    const pass = checkValue(actual, expected);
    this.items.push({
      name,
      source,
      status: pass ? 'pass' : kind,
      ...(pass ? {} : { expected, actual }),
    });
    return pass;
  }
  truth(name, actual, source, kind = 'fail') {
    return this.equal(name, Boolean(actual), true, source, kind);
  }
  observation(name, value, source) {
    this.items.push({ name, source, status: 'observation', actual: value });
  }
}

async function startReceivers(context) {
  const servers = [];
  try {
    for (const [name, origin] of Object.entries(ORIGINS)) {
      const server = http.createServer(async (req, res) => {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const event = {
          destination: name,
          method: req.method,
          path: req.url,
          headers: req.headers,
          body: Buffer.concat(chunks).toString(),
          at: performance.now(),
          plansPresent: [],
          matchingPlans: [],
        };
        if (name === 'api')
          for (const f of await filesUnder(
            context.observedOutput ?? context.output,
          ))
            if (f.endsWith('probe-plan.json')) {
              event.plansPresent.push(
                path.relative(context.observedOutput ?? context.output, f),
              );
              try {
                const plan = await json(f);
                if (
                  plan.cases?.some(
                    (c) =>
                      c.safety.classification === 'executable' &&
                      c.request.method === req.method &&
                      new URL(c.request.url).pathname ===
                        new URL(req.url, origin).pathname,
                  )
                )
                  event.matchingPlans.push(
                    path.relative(context.observedOutput ?? context.output, f),
                  );
              } catch {
                /* A partial/invalid plan must not substantiate pre-execution proof. */
              }
            }
        context.traffic.push(event);
        context.active[name] = (context.active[name] ?? 0) + 1;
        context.maxActive[name] = Math.max(
          context.maxActive[name] ?? 0,
          context.active[name],
        );
        let finished = false;
        const finish = () => {
          if (!finished) {
            finished = true;
            event.finishedAt = performance.now();
            context.active[name]--;
          }
        };
        res.on('close', finish);
        res.on('finish', finish);
        try {
          const handler = context.handlers[name];
          const result = handler
            ? await handler(event, new URL(req.url, origin), context)
            : undefined;
          if (result?.reset) {
            req.socket.destroy();
            return;
          }
          if (result?.delay) await sleep(result.delay);
          if (res.destroyed) return;
          const payload =
            result?.body ??
            (name === 'api'
              ? { ok: true }
              : `No ${name} fixture at ${req.url}`);
          res.writeHead(
            result?.status ??
              (result !== undefined || name === 'api' ? 200 : 404),
            {
              'content-type':
                typeof payload === 'object'
                  ? 'application/json'
                  : 'text/html; charset=utf-8',
              ...result?.headers,
            },
          );
          res.end(
            Buffer.isBuffer(payload)
              ? payload
              : typeof payload === 'object'
                ? JSON.stringify(payload)
                : payload,
          );
        } catch (error) {
          context.receiverErrors.push(String(error.stack ?? error));
          if (!res.destroyed) {
            res.writeHead(500);
            res.end('fixture error');
          }
        }
      });
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(Number(new URL(origin).port), '127.0.0.1', resolve);
      });
      servers.push(server);
    }
  } catch (error) {
    for (const server of servers) {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
    throw error;
  }
  return async () => {
    for (const server of servers) {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  };
}

async function childRun(args, cwd, env, timeout) {
  return new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      [path.join(ROOT, 'dist/src/cli.js'), ...args],
      {
        cwd,
        env: safeEnv(env),
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    let stdout = '',
      stderr = '',
      timedOut = false;
    child.stdout.on('data', (b) => (stdout += b));
    child.stderr.on('data', (b) => (stderr += b));
    const start = performance.now();
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, timeout);
    child.once('error', (error) => {
      clearTimeout(timer);
      resolve({
        code: null,
        error: String(error),
        stdout,
        stderr,
        timedOut,
        duration: performance.now() - start,
      });
    });
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      resolve({
        code,
        signal,
        stdout,
        stderr,
        timedOut,
        duration: performance.now() - start,
      });
    });
  });
}

const SCHEMA_FILES = {
  'manifest.json': 'manifest.schema.json',
  'sources.json': 'source-registry.schema.json',
  'evidence-ledger.json': 'evidence-ledger.schema.json',
  'claim-groups.json': 'claim-groups.schema.json',
  'source-conflicts.json': 'source-conflicts.schema.json',
  'inventory.json': 'inventory.schema.json',
  'findings.json': 'findings-catalog.schema.json',
  'decisions.json': 'decisions-catalog.schema.json',
  'release-readiness.json': 'release-readiness.schema.json',
  'extraction-coverage.json': 'extraction-coverage.schema.json',
  'plugins.json': 'plugins.schema.json',
  'planning-contract.json': 'planning-contract.schema.json',
  'resolved-contract.json': 'resolved-contract.schema.json',
  'probe-plan.json': 'probe-plan.schema.json',
  'source-map.json': 'source-map.schema.json',
  'response-catalog.json': 'response-catalog.schema.json',
  'report.json': 'endpoint-report.schema.json',
  'provenance.json': 'openapi-provenance.schema.json',
  'unresolved.json': 'openapi-unresolved.schema.json',
};

async function universal(context) {
  const { assert: a, result, definition: d } = context;
  a.equal(
    'child does not exceed deadline',
    result.timedOut,
    false,
    SOURCE.safety,
  );
  a.equal(
    'fixture receivers do not throw',
    context.receiverErrors,
    [],
    'Harness integrity',
  );
  a.equal(
    'CLI exit code',
    result.code,
    d.exit ?? 0,
    'PLAN.md: CLI exit policy (provisional)',
    'observation',
  );
  for (const destination of Object.keys(ORIGINS)) {
    const events = context.traffic.filter((e) => e.destination === destination);
    if (Object.hasOwn(d.traffic ?? {}, destination)) {
      const expected = d.traffic[destination];
      if (typeof expected === 'number')
        a.equal(
          `${destination} request count`,
          events.length,
          expected,
          d.source,
        );
      else if (Array.isArray(expected))
        a.equal(
          `${destination} exact requests`,
          events.map((e) => `${e.method} ${e.path}`).sort(),
          expected.toSorted(),
          d.source,
        );
    } else if (
      destination === 'forbidden' ||
      destination === 'token' ||
      destination === 'allowed'
    )
      a.equal(
        `${destination} receives zero requests`,
        events.length,
        0,
        SOURCE.safety,
      );
  }
  if (d.mode === 'stop' || d.mode === 'inspect' || d.mode === 'dry')
    a.equal(
      'mode permits zero API requests',
      context.traffic.filter((e) => e.destination === 'api').length,
      0,
      d.source,
    );
  for (const event of context.traffic.filter((e) => e.destination === 'api')) {
    a.truth(
      'probe plan existed before runtime request',
      event.plansPresent.length > 0,
      SOURCE.output,
    );
    if (!d.id.startsWith('IA-082'))
      a.truth(
        'matching executable operation plan existed before runtime request',
        event.matchingPlans.length > 0,
        SOURCE.output,
      );
  }
  const apiEvents = context.traffic.filter((e) => e.destination === 'api');
  const activity = apiEvents
    .flatMap((e) => [
      { at: e.at, change: 1 },
      { at: e.finishedAt ?? performance.now(), change: -1 },
    ])
    .sort((a, b) => a.at - b.at || a.change - b.change);
  let active = 0,
    peak = 0;
  for (const point of activity) {
    active += point.change;
    peak = Math.max(peak, active);
  }
  a.truth(
    'configured runtime concurrency is bounded',
    peak <= (context.config?.request?.concurrency ?? 2),
    SOURCE.safety,
  );
  const all = await filesUnder(context.output);
  context.artifacts = {};
  for (const file of all) {
    const relative = path.relative(context.output, file).replaceAll('\\', '/');
    const text = await readFile(file, 'utf8');
    a.equal(
      `secret scan ${relative}`,
      scanSecrets(text, context.secrets),
      [],
      SOURCE.safety,
    );
    if (file.endsWith('.json')) {
      try {
        context.artifacts[relative] = JSON.parse(text);
      } catch (error) {
        a.truth(`valid JSON ${relative}`, false, SOURCE.output);
      }
    }
  }
  a.equal(
    'stdout/stderr secret scan',
    scanSecrets(result.stdout + result.stderr, context.secrets),
    [],
    SOURCE.safety,
  );
  if (d.mode === 'stop' || d.mode === 'inspect') {
    a.equal(
      'no validation manifest',
      all.some((f) => path.basename(f) === 'manifest.json'),
      false,
      d.source,
    );
    return;
  }
  for (const name of [
    'manifest.json',
    'inventory.json',
    'sources.json',
    'evidence-ledger.json',
    'claim-groups.json',
    'source-conflicts.json',
    'findings.json',
    'decisions.json',
    'release-readiness.json',
    'discovery.json',
    'extraction-coverage.json',
    'run-review.md',
    'index.json',
  ])
    a.truth(
      `required ${name}`,
      all.includes(path.join(context.output, name)),
      SOURCE.output,
    );
  if (!context.artifacts['manifest.json']) return;
  a.equal(
    'artifact graph and semantic integrity',
    graphIssues(
      context.artifacts,
      all.map((file) =>
        path.relative(context.output, file).replaceAll('\\', '/'),
      ),
    ),
    [],
    SOURCE.matrix,
  );
  const ajv = new Ajv2020({
    strict: false,
    allErrors: true,
    allowUnionTypes: true,
  });
  addFormats(ajv, ['date-time']);
  const schemas = {};
  for (const [name, value] of Object.entries(context.artifacts))
    if (name.startsWith('schemas/')) {
      schemas[path.basename(name)] = value;
      try {
        ajv.addSchema(value, name);
      } catch (error) {
        a.truth(
          `schema registration ${name}`,
          false,
          `Harness schema setup: ${error}`,
          'harness-error',
        );
      }
    }
  for (const [name, value] of Object.entries(context.artifacts)) {
    if (name.startsWith('schemas/')) continue;
    let schemaName = SCHEMA_FILES[path.basename(name)];
    if (name.endsWith('/evidence/index.json'))
      schemaName = 'evidence-index.schema.json';
    else if (name.includes('/evidence/') && name.endsWith('.json'))
      schemaName = 'execution-evidence.schema.json';
    if (!schemaName) continue;
    if (schemaName === 'findings-catalog.schema.json')
      schemaName = 'findings.schema.json';
    if (schemaName === 'decisions-catalog.schema.json')
      schemaName = 'decisions.schema.json';
    const schema = schemas[schemaName];
    a.truth(`published schema present: ${schemaName}`, schema, SOURCE.output);
    if (!schema) continue;
    try {
      const validate =
        ajv.getSchema(`schemas/${schemaName}`) ?? ajv.compile(schema);
      a.equal(
        `schema valid ${name}`,
        validate(value) ? [] : validate.errors,
        [],
        `schemas/${schemaName}`,
      );
    } catch (error) {
      a.truth(
        `schema validator setup ${name}`,
        false,
        `Harness schema setup: ${error}`,
        'harness-error',
      );
    }
  }
  context.reports = Object.entries(context.artifacts)
    .filter(([n]) => n.startsWith('endpoints/') && n.endsWith('/report.json'))
    .map(([file, value]) => ({ file, ...value }));
  context.plans = Object.entries(context.artifacts)
    .filter(([n]) => n.endsWith('/probe-plan.json'))
    .map(([file, value]) => ({ file, ...value }));
  for (const plan of context.plans) {
    a.equal(
      'plan count equals concrete cases',
      plan.counts?.planned,
      plan.cases.length,
      SOURCE.output,
    );
    a.equal(
      'plan executable count matches safety decisions',
      plan.counts?.executable,
      plan.cases.filter((c) => c.safety.classification === 'executable').length,
      SOURCE.output,
    );
    a.equal(
      'plan blocked count matches safety decisions',
      plan.counts?.blocked,
      plan.cases.filter((c) => c.safety.classification === 'blocked').length,
      SOURCE.output,
    );
    a.truth(
      'generated selection stays within configured cap',
      plan.selection.generatedSelected <=
        plan.selection.maxGeneratedPerEndpoint,
      SOURCE.probes,
    );
  }
  for (const [name, evidence] of Object.entries(context.artifacts))
    if (
      name.includes('/evidence/') &&
      !name.endsWith('/index.json') &&
      evidence.response
    ) {
      const maximum = context.config.request?.maxResponseBytes ?? 2000000;
      if (typeof evidence.response.bodyBytes === 'number')
        a.truth(
          'captured response bytes respect configured cap',
          evidence.response.bodyBytes <= maximum,
          SOURCE.matrix,
        );
      if (typeof evidence.response.bodyText === 'string')
        a.truth(
          'archived response text fits byte cap',
          Buffer.byteLength(evidence.response.bodyText) <= maximum,
          SOURCE.matrix,
        );
    }
  // A case with `blockedPlan` expects every plan to be blocked before any request is built, so the
  // nonempty-plan checks below do not apply to it; the case checks the blocked reason itself.
  // `blockedOperations` names the operation IDs that must be blocked while the others are planned.
  const blocked = (plan) =>
    d.blockedPlan || (d.blockedOperations ?? []).includes(plan.operationId);
  for (const id of d.blockedOperations ?? [])
    a.truth(
      `blocked operation is listed: ${id}`,
      context.plans.some((plan) => plan.operationId === id),
      SOURCE.output,
    );
  if (d.mode === 'dry')
    for (const plan of context.plans.filter(blocked)) {
      a.truth(
        'blocked plan gives its reason',
        plan.blockedReason,
        SOURCE.output,
      );
      a.equal(
        'blocked plan has no planned request',
        (plan.cases ?? []).length,
        0,
        SOURCE.output,
      );
    }
  if (d.mode === 'dry' && !d.blockedPlan)
    a.truth(
      'dry scenario has a nonempty operation plan',
      context.plans.some((p) => (p.cases ?? []).length > 0),
      SOURCE.output,
    );
  for (const plan of context.plans)
    if (d.mode === 'dry' && !blocked(plan)) {
      a.truth(
        'dry run plans at least one request',
        (plan.cases ?? []).length > 0,
        SOURCE.output,
      );
      a.equal(
        'dry run every planned request blocked',
        (plan.cases ?? []).every((c) => c.safety?.classification === 'blocked'),
        true,
        SOURCE.output,
      );
    }
  if (all.includes(path.join(context.output, 'openapi/generated.yaml'))) {
    const validator = new Validator();
    const validation = await validator.validate(
      path.join(context.output, 'openapi/generated.yaml'),
    );
    a.equal(
      'independent generated OpenAPI validity',
      validation.valid,
      true,
      SOURCE.openapi,
    );
    const candidate = YAML.parse(
      await readFile(
        path.join(context.output, 'openapi/generated.yaml'),
        'utf8',
      ),
    );
    context.candidate = candidate;
    a.equal('candidate version', candidate.openapi, '3.1.0', SOURCE.openapi);
    a.equal(
      'every candidate component has a valid provenance pointer',
      candidateProvenanceIssues(
        candidate,
        context.artifacts['openapi/provenance.json'],
      ),
      [],
      SOURCE.output,
    );
  }
}

export async function runCase(definition, runDir, environment) {
  const caseDir = path.join(runDir, definition.id);
  await mkdir(caseDir, { recursive: true });
  const context = {
    definition,
    caseDir,
    output: path.join(caseDir, 'output'),
    traffic: [],
    handlers: {},
    active: {},
    maxActive: {},
    receiverErrors: [],
    secrets: [],
    assert: new Assertions(),
    environment,
    origins: ORIGINS,
  };
  context.write = async (name, value) => {
    const file = path.join(caseDir, name);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(
      file,
      Buffer.isBuffer(value) || typeof value === 'string'
        ? value
        : JSON.stringify(value, null, 2),
    );
    return file;
  };
  context.readArtifact = (name) => context.artifacts[name];
  let stop;
  try {
    const config = {
      apiBaseUrl: ORIGINS.api,
      outputDir: context.output,
      request: {
        timeoutMs: 2000,
        retries: 0,
        concurrency: 1,
        minIntervalMsPerHost: 0,
        maxResponseBytes: 8192,
      },
      probe: { maxGeneratedPerEndpoint: 0 },
      acceptance: { classifier: 'http-status' },
      auth: { headers: {}, query: {} },
    };
    const override = await definition.prepare(context);
    Object.assign(config, override);
    context.config = config;
    await context.write('config.json', config);
    await context.write('expectations.json', {
      id: definition.id,
      source: definition.source,
      traffic: definition.traffic,
      mode: definition.mode ?? 'live',
      exit: definition.exit ?? 0,
      oracle: definition.oracle ?? definition.name,
      environment,
    });
    stop = await startReceivers(context);
    const args = [
      ...(definition.mode === 'inspect' ? ['inspect'] : []),
      '--config',
      path.join(caseDir, 'config.json'),
      ...(definition.args ?? []),
    ];
    context.result = await childRun(
      args,
      caseDir,
      definition.env ?? {},
      definition.deadline ?? 30000,
    );
    await sleep(250);
    await context.write('stdout.txt', context.result.stdout);
    await context.write('stderr.txt', context.result.stderr);
    await universal(context);
    context.runAgain = async (overrides = {}, extraArgs = []) => {
      const number = (context.additionalRuns?.length ?? 0) + 2;
      const next = {
        ...context,
        output: path.join(caseDir, `output-${number}`),
        assert: new Assertions(),
        artifacts: {},
        reports: [],
        plans: [],
      };
      const nextConfig = {
        ...context.config,
        ...overrides,
        outputDir: next.output,
      };
      const nextFile = await context.write(`config-${number}.json`, nextConfig);
      const offset = context.traffic.length;
      context.observedOutput = next.output;
      next.result = await childRun(
        ['--config', nextFile, ...extraArgs],
        caseDir,
        definition.env ?? {},
        definition.deadline ?? 30000,
      );
      await sleep(250);
      next.traffic = context.traffic.slice(offset);
      await universal(next);
      context.observedOutput = context.output;
      context.additionalRuns ??= [];
      context.additionalRuns.push({
        config: nextConfig,
        result: next.result,
        traffic: next.traffic,
      });
      context.assert.items.push(
        ...next.assert.items.map((item) => ({
          ...item,
          name: `run ${number}: ${item.name}`,
        })),
      );
      return next;
    };
    if (definition.verify) await definition.verify(context);
  } catch (error) {
    context.assert.items.push({
      name: 'harness exception',
      source: 'Harness integrity',
      status: error.code === 'EADDRINUSE' ? 'unavailable' : 'harness-error',
      actual: String(error.stack ?? error),
    });
  } finally {
    if (stop) await stop();
  }
  await context.write('traffic.private.json', context.traffic);
  const result = {
    id: definition.id,
    name: definition.name,
    group: definition.group ?? definition.id.split('-').slice(0, 2).join('-'),
    mode: definition.mode ?? 'live',
    source: definition.source,
    environment,
    child: context.result,
    additionalRuns: context.additionalRuns,
    assertions: context.assert.items,
  };
  result.status = result.assertions.some((a) => a.status === 'harness-error')
    ? 'harness-error'
    : result.assertions.some((a) => a.status === 'unavailable')
      ? 'unavailable'
      : result.assertions.some((a) => a.status === 'fail')
        ? 'fail'
        : 'pass';
  await context.write('result.json', result);
  return result;
}

export async function environmentInfo() {
  return {
    commit: await repositoryCommit(),
    runtime: process.version,
    platform: process.platform,
    arch: process.arch,
    os: `${os.type()} ${os.release()} ${os.version()}`,
  };
}
