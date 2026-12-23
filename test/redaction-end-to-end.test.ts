import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { validateOutputPackageReferences } from '../src/output/package-integrity.js';
import {
  CLAIM_GROUPS_SCHEMA_PATH,
  DECISIONS_CATALOG_SCHEMA_PATH,
  ENDPOINT_REPORT_SCHEMA_PATH,
  EVIDENCE_INDEX_SCHEMA_PATH,
  EVIDENCE_LEDGER_SCHEMA_PATH,
  EXECUTION_EVIDENCE_SCHEMA_PATH,
  EXTRACTION_COVERAGE_SCHEMA_PATH,
  FINDINGS_CATALOG_SCHEMA_PATH,
  INVENTORY_SCHEMA_PATH,
  MANIFEST_SCHEMA_PATH,
  PLANNING_CONTRACT_SCHEMA_PATH,
  PROBE_PLAN_SCHEMA_PATH,
  RELEASE_READINESS_SCHEMA_PATH,
  RESOLVED_CONTRACT_SCHEMA_PATH,
  RESPONSE_CATALOG_SCHEMA_PATH,
  SOURCE_CONFLICTS_SCHEMA_PATH,
  SOURCE_MAP_SCHEMA_PATH,
  SOURCE_REGISTRY_SCHEMA_PATH,
} from '../src/output/artifact-schemas.js';
import { validateArtifact } from '../src/output/artifact-validation.js';

const execFileAsync = promisify(execFile);
const cliPath = fileURLToPath(new URL('../src/cli.js', import.meta.url));

test('configured credential names redact unknown literals from persisted artifacts (#178)', async (t) => {
  const dir = await fs.mkdtemp(
    path.join(os.tmpdir(), 'validator-sensitive-names-'),
  );
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const manual = path.join(dir, 'manual.json');
  const config = path.join(dir, 'config.json');
  const outputDir = path.join(dir, 'output');
  const proof = 'private-provider-proof-literal';
  const signature = 'private-provider-signature-literal';
  await fs.writeFile(
    manual,
    JSON.stringify({
      schemaVersion: '1.0.0',
      operations: [
        {
          endpoint: { method: 'GET', path: '/widgets' },
          parameters: [{ name: 'Proof', location: 'query', example: proof }],
          requestExamples: [
            {
              url: `https://api.example.test/widgets?%50roof=${proof}&proofCount=12`,
              headers: { 'X-Provider-Proof': signature },
            },
          ],
        },
      ],
    }),
  );
  await fs.writeFile(
    config,
    JSON.stringify({
      sources: [{ id: 'manual', kind: 'manual/contract', location: manual }],
      apiBaseUrl: 'https://api.example.test',
      outputDir,
      dryRun: true,
      redaction: { sensitiveNames: ['pRoOf', 'x-provider-proof'] },
    }),
  );
  await execFileAsync(process.execPath, [cliPath, '--config', config]);
  const pkg = [];
  for (const entry of await fs.readdir(outputDir, {
    recursive: true,
    withFileTypes: true,
  })) {
    if (entry.isFile())
      pkg.push(
        await fs.readFile(path.join(entry.parentPath, entry.name), 'utf8'),
      );
  }
  const output = pkg.join('\n');
  assert.ok(output.includes('proofCount=12'));
  assert.ok(output.includes('[REDACTED]'));
  assert.ok(
    !output.includes(proof),
    'named query parameter never reaches a persisted artifact',
  );
  assert.ok(
    !output.includes(signature),
    'named request header never reaches a persisted artifact',
  );
});

const SCHEMAS: Array<[RegExp, string]> = [
  [/^manifest\.json$/, MANIFEST_SCHEMA_PATH],
  [/^sources\.json$/, SOURCE_REGISTRY_SCHEMA_PATH],
  [/^evidence-ledger\.json$/, EVIDENCE_LEDGER_SCHEMA_PATH],
  [/^claim-groups\.json$/, CLAIM_GROUPS_SCHEMA_PATH],
  [/^source-conflicts\.json$/, SOURCE_CONFLICTS_SCHEMA_PATH],
  [/^inventory\.json$/, INVENTORY_SCHEMA_PATH],
  [/^findings\.json$/, FINDINGS_CATALOG_SCHEMA_PATH],
  [/^decisions\.json$/, DECISIONS_CATALOG_SCHEMA_PATH],
  [/^release-readiness\.json$/, RELEASE_READINESS_SCHEMA_PATH],
  [/^extraction-coverage\.json$/, EXTRACTION_COVERAGE_SCHEMA_PATH],
  [/^endpoints\/[^/]+\/report\.json$/, ENDPOINT_REPORT_SCHEMA_PATH],
  [/^endpoints\/[^/]+\/probe-plan\.json$/, PROBE_PLAN_SCHEMA_PATH],
  [/^endpoints\/[^/]+\/response-catalog\.json$/, RESPONSE_CATALOG_SCHEMA_PATH],
  [/^endpoints\/[^/]+\/source-map\.json$/, SOURCE_MAP_SCHEMA_PATH],
  [
    /^endpoints\/[^/]+\/planning-contract\.json$/,
    PLANNING_CONTRACT_SCHEMA_PATH,
  ],
  [
    /^endpoints\/[^/]+\/resolved-contract\.json$/,
    RESOLVED_CONTRACT_SCHEMA_PATH,
  ],
  [/^endpoints\/[^/]+\/evidence\/index\.json$/, EVIDENCE_INDEX_SCHEMA_PATH],
  [
    /^endpoints\/[^/]+\/evidence\/(?!index\.json$)[^/]+\.json$/,
    EXECUTION_EVIDENCE_SCHEMA_PATH,
  ],
];

interface Credentials {
  query: string;
  header: string;
}

/** URL-encodes a value with its first percent escape in lower case and the rest in upper case. */
function mixedCaseEncoding(value: string): string {
  let first = true;
  return encodeURIComponent(value).replace(/%[0-9A-F]{2}/g, (escape) => {
    if (!first) return escape;
    first = false;
    return escape.toLowerCase();
  });
}

/** A strict API that answers only with both credentials and reflects them plainly, embedded, and URL-encoded. */
async function reflectingApi(
  t: test.TestContext,
  credentials: Credentials,
): Promise<{ origin: string; received: () => number }> {
  let received = 0;
  const server = http.createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://api.invalid');
    if (
      url.searchParams.get('lookup') !== credentials.query ||
      request.headers['x-private'] !== credentials.header
    ) {
      response
        .writeHead(401, { 'content-type': 'application/json' })
        .end('{"ok":false}');
      return;
    }
    received += 1;
    response.writeHead(200, { 'content-type': 'application/json' }).end(
      JSON.stringify({
        ok: true,
        id: `prefix${credentials.header}suffix`,
        echo: credentials.query,
        note: `issued ${credentials.header} for order ${credentials.query}`,
        nested: {
          url: `http://127.0.0.1/echo?lookup=${encodeURIComponent(credentials.query)}&private=${encodeURIComponent(credentials.header)}`,
        },
        // API-controlled values shaped like validator metadata are still captured content.
        issuedAt: `2026-10-2${credentials.query.slice(0, 1)}T0${credentials.query.slice(0, 1)}:11:47Z`,
        mixedCase: `lookup=${mixedCaseEncoding(credentials.query)}`,
      }),
    );
  });
  t.after(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    received: () => received,
  };
}

async function run(
  t: test.TestContext,
  credentials: Credentials,
): Promise<{ outputDir: string; received: number }> {
  const api = await reflectingApi(t, credentials);
  const dir = await fs.mkdtemp(
    path.join(os.tmpdir(), 'doc-validator-redaction-'),
  );
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await fs.writeFile(
    path.join(dir, 'manual.json'),
    JSON.stringify({
      schemaVersion: '1.0.0',
      operations: [
        {
          endpoint: { method: 'GET', path: '/widgets' },
          requestExamples: [{ url: `${api.origin}/widgets` }],
          responseFields: [{ path: 'ok', type: 'boolean', required: true }],
          completeness: { responses: 'complete' },
        },
      ],
    }),
  );
  const outputDir = path.join(dir, 'out');
  const configPath = path.join(dir, 'config.json');
  await fs.writeFile(
    configPath,
    JSON.stringify({
      apiBaseUrl: api.origin,
      outputDir,
      sources: [
        {
          id: 'manual',
          kind: 'manual/contract',
          location: path.join(dir, 'manual.json'),
        },
      ],
      auth: {
        headers: { 'X-Private': credentials.header },
        query: { lookup: credentials.query },
      },
      acceptance: { classifier: 'http-status' },
      probe: { maxGeneratedPerEndpoint: 0 },
      request: { retries: 0, minIntervalMsPerHost: 0, timeoutMs: 5000 },
    }),
  );
  await execFileAsync(process.execPath, [cliPath, '--config', configPath], {
    timeout: 60_000,
  });
  return { outputDir, received: api.received() };
}

async function packageFiles(outputDir: string): Promise<string[]> {
  const entries = await fs.readdir(outputDir, {
    withFileTypes: true,
    recursive: true,
  });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) =>
      path
        .relative(outputDir, path.join(entry.parentPath, entry.name))
        .split(path.sep)
        .join('/'),
    )
    .filter((file) => !file.startsWith('schemas/'));
}

async function readJson(outputDir: string, file: string): Promise<any> {
  return JSON.parse(await fs.readFile(path.join(outputDir, file), 'utf8'));
}

async function schemaIssues(outputDir: string): Promise<string[]> {
  const issues: string[] = [];
  let validated = 0;
  for (const file of await packageFiles(outputDir)) {
    const schema = SCHEMAS.find(([pattern]) => pattern.test(file))?.[1];
    if (!schema) continue;
    validated += 1;
    issues.push(
      ...validateArtifact(schema, await readJson(outputDir, file)).map(
        (issue) => `${file}: ${issue}`,
      ),
    );
  }
  assert.ok(validated >= SCHEMAS.length, `validated ${validated} artifacts`);
  return issues;
}

/** Every Markdown link to a package file resolves. */
async function markdownLinkIssues(outputDir: string): Promise<string[]> {
  const issues: string[] = [];
  for (const file of (await packageFiles(outputDir)).filter((name) =>
    name.endsWith('.md'),
  )) {
    const text = await fs.readFile(path.join(outputDir, file), 'utf8');
    for (const [, target] of text.matchAll(/\]\(([^)\s]+\.(?:json|md))\)/g)) {
      const resolved = path.join(outputDir, path.dirname(file), target);
      await fs
        .access(resolved)
        .catch(() => issues.push(`${file} -> ${target}`));
    }
  }
  return issues;
}

async function documentedExecution(outputDir: string): Promise<any> {
  const index = await readJson(
    outputDir,
    'endpoints/get-widgets/evidence/index.json',
  );
  const entry = index.executions.find(
    (execution: { executionId: string }) =>
      execution.executionId === 'documented-example-1',
  );
  assert.ok(entry, 'the documented example keeps its execution ID');
  return readJson(outputDir, `endpoints/get-widgets/${entry.artifact}`);
}

test('short credentials are removed from captured content while references, IDs, and timestamps stay valid', async (t) => {
  const credentials = { query: '1', header: 'xy' };
  const { outputDir, received } = await run(t, credentials);
  assert.equal(received, 1, 'the API received both credentials');

  assert.deepEqual(await validateOutputPackageReferences(outputDir), []);
  assert.deepEqual(await markdownLinkIssues(outputDir), []);
  assert.deepEqual(await schemaIssues(outputDir), []);

  const execution = await documentedExecution(outputDir);
  assert.match(execution.request.url, /\/widgets\?lookup=\[REDACTED\]$/);
  assert.equal(execution.request.headers['X-Private'], '[REDACTED]');
  const reflected = execution.response.json;
  assert.equal(reflected.echo, '[REDACTED]');
  assert.equal(
    reflected.id,
    'prefix[REDACTED]suffix',
    'a short credential embedded in other text is still removed',
  );
  assert.equal(reflected.note, 'issued [REDACTED] for order [REDACTED]');
  assert.ok(
    !reflected.nested.url.includes(credentials.query) &&
      !reflected.nested.url.includes(credentials.header),
    'an API-supplied URL is content, host included',
  );
  assert.equal(
    reflected.issuedAt,
    '2026-[REDACTED]0-2[REDACTED]T0[REDACTED]:[REDACTED][REDACTED]:47Z',
    'a timestamp the API returns is content, not validator metadata',
  );
  assert.equal(reflected.mixedCase, 'lookup=[REDACTED]');
  assert.match(
    execution.request.url,
    /^http:\/\/127\.0\.0\.1:\d+\/widgets\?/,
    'the validator-built request URL keeps its configured host',
  );

  const manifest = await readJson(outputDir, 'manifest.json');
  assert.ok(
    !Number.isNaN(Date.parse(manifest.run.startedAt)) &&
      !manifest.run.startedAt.includes('REDACTED'),
  );
  assert.ok(!manifest.run.id.includes('REDACTED'));
  // The letter credential never appears outside the validator's own vocabulary.
  for (const file of await packageFiles(outputDir)) {
    assert.ok(
      !(await fs.readFile(path.join(outputDir, file), 'utf8')).includes(
        'prefixxysuffix',
      ),
      `${file} leaks the embedded credential`,
    );
  }
});

test('special-character and timestamp-shaped credentials leave no raw or URL-encoded copy in the package', async (t) => {
  const credentials = {
    query: 'Ia+Query/37',
    header: '2026-01-02T03:04:05.678Z',
  };
  const { outputDir, received } = await run(t, credentials);
  assert.equal(received, 1);

  assert.deepEqual(await validateOutputPackageReferences(outputDir), []);
  assert.deepEqual(await schemaIssues(outputDir), []);
  // Raw, and URL-encoded with percent escapes in any mix of cases (the API reflects `Ia%2bQuery%2F37`).
  const forms = Object.values(credentials)
    .flatMap((value) => [value, encodeURIComponent(value)])
    .map(
      (form) =>
        new RegExp(
          form
            .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
            .replace(
              /%([0-9A-F]{2})/g,
              (_escape, hex: string) =>
                `%${[...hex].map((digit) => `[${digit.toLowerCase()}${digit}]`).join('')}`,
            ),
        ),
    );
  for (const file of await packageFiles(outputDir)) {
    const text = await fs.readFile(path.join(outputDir, file), 'utf8');
    for (const form of forms)
      assert.ok(!form.test(text), `${file} contains ${form}`);
  }
  const execution = await documentedExecution(outputDir);
  assert.equal(execution.response.json.mixedCase, 'lookup=[REDACTED]');
});

test('a credential saved in a Postman collection at the configured auth location leaves no copy in the package', async (t) => {
  const literal = 'SavedCollectionKey42';
  const dir = await fs.mkdtemp(
    path.join(os.tmpdir(), 'doc-validator-postman-credential-'),
  );
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await fs.writeFile(
    path.join(dir, 'manual.json'),
    JSON.stringify({
      schemaVersion: '1.0.0',
      operations: [
        {
          endpoint: { method: 'GET', path: '/widgets' },
          // An ordinary-looking name: only the configured authentication marks it as a credential.
          parameters: [
            {
              name: 'appToken',
              location: 'query',
              type: 'string',
              required: true,
              example: '{{credential}}',
              enum: ['documented'],
            },
          ],
          requestExamples: [
            { url: 'http://127.0.0.1:9/widgets?appToken={{credential}}' },
          ],
          responseFields: [{ path: 'ok', type: 'boolean', required: true }],
          completeness: { parameters: 'complete', responses: 'complete' },
        },
      ],
    }),
  );
  await fs.writeFile(
    path.join(dir, 'collection.json'),
    JSON.stringify({
      info: {
        name: 'Saved credential',
        schema:
          'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
      },
      item: [
        {
          name: 'Widgets',
          request: {
            method: 'GET',
            description: `Uses ${literal} for now.`,
            header: [{ key: 'X-App-Secret', value: literal }],
            url: {
              raw: `http://127.0.0.1:9/widgets?appToken=${literal}`,
              path: ['widgets'],
              query: [{ key: 'appToken', value: literal }],
            },
          },
        },
      ],
    }),
  );
  const outputDir = path.join(dir, 'out');
  const configPath = path.join(dir, 'config.json');
  await fs.writeFile(
    configPath,
    JSON.stringify({
      apiBaseUrl: 'http://127.0.0.1:9',
      outputDir,
      dryRun: true,
      sources: [
        {
          id: 'manual',
          kind: 'manual/contract',
          location: path.join(dir, 'manual.json'),
        },
        {
          id: 'postman',
          kind: 'collection/postman',
          location: path.join(dir, 'collection.json'),
        },
      ],
      auth: {
        type: 'api-key',
        in: 'query',
        name: 'appToken',
        value: 'ConfiguredRuntimeKey',
      },
    }),
  );
  await execFileAsync(process.execPath, [cliPath, '--config', configPath], {
    timeout: 60_000,
  });

  for (const file of await packageFiles(outputDir)) {
    const text = await fs.readFile(path.join(outputDir, file), 'utf8');
    assert.ok(!text.includes(literal), `${file} contains the saved credential`);
  }
  // The credential is not public enum evidence, so it raises no enum conflict or decision.
  const decisions = await readJson(outputDir, 'decisions.json');
  assert.equal(
    decisions.decisions.some((decision: { id: string }) =>
      decision.id.includes('postman-enum'),
    ),
    false,
  );
  const conflicts = await readJson(outputDir, 'source-conflicts.json');
  assert.equal(JSON.stringify(conflicts).includes('postman-enum'), false);
});
