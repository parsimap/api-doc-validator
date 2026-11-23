import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { validateOutputPackageReferences } from '../src/output/package-integrity.js';
import { FINDINGS_CATALOG_SCHEMA_PATH } from '../src/output/artifact-schemas.js';
import { validateArtifact } from '../src/output/artifact-validation.js';

const execFileAsync = promisify(execFile);
const cliPath = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const secret = 'fixture-secret-7f3a91';

function documentationPages(origin: string): Record<string, string> {
  return {
    '/docs/':
      '<html><body><a href="/docs/item">Item</a><a href="/docs/multi">Multi</a><a href="/docs/rescue">Rescue</a><a href="/docs/about">About</a></body></html>',
    '/docs/item': `<html><body><main><h1>Item</h1><pre>GET ${origin}/api/item?details=true&amp;limit=1</pre>
      <table><tr><th>Parameter</th><th>Type</th><th>Default</th><th>Allowed values</th></tr>
      <tr><td>details</td><td>boolean</td><td>false</td><td><code>true</code>, <code>false</code></td></tr>
      <tr><td>limit</td><td>integer</td><td>0</td><td><code>0</code>, <code>1</code>, <code>2</code>, <code>3</code></td></tr></table>
      <h2>Response</h2><ul><li><code>id</code><code>integer</code></li><li><code>name</code><code>string</code></li></ul></main></body></html>`,
    '/docs/multi': `<html><body><main><h1>Multi</h1>
      <section data-method="GET" data-path="/api/a"><h2>A</h2><pre>GET ${origin}/api/a?x=1</pre><table><tr><th>Parameter</th><th>Type</th></tr><tr><td>x</td><td>integer</td></tr></table></section>
      <section data-method="GET" data-path="/api/b"><h2>B</h2><pre>GET ${origin}/api/b?y=z</pre><table><tr><th>Parameter</th><th>Type</th></tr><tr><td>y</td><td>string</td></tr></table></section>
      </main></body></html>`,
    '/docs/rescue':
      '<html><body><main><h1>Mystery</h1><p>Call our thing with a q.</p></main></body></html>',
    '/docs/about':
      '<html><body><main><h1>About</h1><p>Hello</p></main></body></html>',
  };
}

interface FixtureServer {
  origin: string;
  /** Called for every runtime API request before it is answered. */
  onApiRequest?: (pathname: string) => void;
  close: () => Promise<void>;
}

async function startFixtureServer(): Promise<FixtureServer> {
  let pages: Record<string, string> = {};
  let fixture: FixtureServer;
  const server = http.createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://fixture.invalid');
    if (pages[url.pathname]) {
      response.writeHead(200, { 'content-type': 'text/html' });
      response.end(pages[url.pathname]);
      return;
    }
    if (url.pathname.startsWith('/api/')) {
      fixture.onApiRequest?.(url.pathname);
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify({
          id: 1,
          name: 'fixture',
          status: 'ok',
          reflectedCredential: secret,
        }),
      );
      return;
    }
    response.writeHead(404);
    response.end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  pages = documentationPages(origin);
  fixture = {
    origin,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
  return fixture;
}

async function runCli(
  origin: string,
  workDir: string,
  dryRun: boolean,
): Promise<string> {
  const outputDir = path.join(workDir, dryRun ? 'dry' : 'live');
  const postmanCollection = path.join(workDir, 'collection.json');
  await fs.writeFile(
    postmanCollection,
    JSON.stringify({
      info: {
        name: 'Fixture',
        schema:
          'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
      },
      item: [
        {
          name: 'Item',
          request: {
            method: 'GET',
            url: {
              raw: `${origin}/api/item?details=false&limit=7`,
              path: ['api', 'item'],
              query: [
                { key: 'details', value: 'false' },
                { key: 'limit', value: '7' },
              ],
            },
          },
        },
      ],
    }),
  );
  const configPath = path.join(
    workDir,
    `${dryRun ? 'dry' : 'live'}.config.json`,
  );
  await fs.writeFile(
    configPath,
    JSON.stringify({
      docsRoot: `${origin}/docs/`,
      apiBaseUrl: `${origin}/`,
      outputDir,
      postmanCollection,
      dryRun,
      maxPages: 10,
      request: {
        timeoutMs: 3000,
        retries: 0,
        concurrency: 1,
        minIntervalMsPerHost: 0,
      },
      auth: { headers: {}, query: { key: secret } },
      manualOverrides: {
        [`${origin}/docs/rescue`]: {
          endpoint: { method: 'GET', path: '/api/rescue' },
          parameters: [
            {
              name: 'q',
              location: 'query',
              type: 'string',
              required: true,
              example: 'hi',
            },
          ],
        },
      },
    }),
  );
  await execFileAsync(process.execPath, [cliPath, '--config', configPath], {
    timeout: 60_000,
  });
  return outputDir;
}

async function readJson(file: string): Promise<Record<string, any>> {
  return JSON.parse(await fs.readFile(file, 'utf8'));
}

test('--env loads the named file into a dry run', async (t) => {
  const fixture = await startFixtureServer();
  t.after(() => fixture.close());
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'validator-env-'));
  t.after(() => fs.rm(workDir, { recursive: true, force: true }));
  const envPath = path.join(workDir, 'custom file.env');
  const configPath = path.join(workDir, 'config.json');
  await fs.writeFile(
    envPath,
    `ISSUE_84_DOCS_ROOT=${fixture.origin}/docs/item\n`,
  );
  await fs.writeFile(
    configPath,
    JSON.stringify({
      docsRoot: '${ISSUE_84_DOCS_ROOT}',
      outputDir: path.join(workDir, 'out'),
      maxPages: 1,
    }),
  );
  const env = { ...process.env };
  delete env.ISSUE_84_DOCS_ROOT;
  const { stderr } = await execFileAsync(
    process.execPath,
    [cliPath, '--config', configPath, '--dry-run', '--env', envPath],
    { cwd: workDir, env, timeout: 60_000 },
  );
  assert.equal(stderr, '');
  const inventory = await readJson(path.join(workDir, 'out', 'inventory.json'));
  assert.ok(inventory.operations.length > 0);
});

test('--env naming a missing file exits 1 before any request', async (t) => {
  const fixture = await startFixtureServer();
  t.after(() => fixture.close());
  const requests: string[] = [];
  fixture.onApiRequest = (pathname) => requests.push(pathname);
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'validator-env-'));
  t.after(() => fs.rm(workDir, { recursive: true, force: true }));
  const envPath = path.join(workDir, 'missing file.env');
  const configPath = path.join(workDir, 'config.json');
  await fs.writeFile(
    configPath,
    JSON.stringify({
      docsRoot: `${fixture.origin}/docs/item`,
      apiBaseUrl: `${fixture.origin}/`,
      outputDir: path.join(workDir, 'out'),
      maxPages: 1,
    }),
  );
  await assert.rejects(
    execFileAsync(
      process.execPath,
      [cliPath, '--config', configPath, '--env', envPath],
      { cwd: workDir, timeout: 60_000 },
    ),
    (error: { code?: number; stderr?: string }) => {
      assert.equal(error.code, 1);
      assert.match(error.stderr ?? '', /--env/);
      assert.ok((error.stderr ?? '').includes(envPath));
      return true;
    },
  );
  assert.deepEqual(requests, []);
  assert.equal(existsSync(path.join(workDir, 'out')), false);
});

async function filesUnder(directory: string): Promise<string[]> {
  const entries = await fs.readdir(directory, {
    withFileTypes: true,
    recursive: true,
  });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name));
}

function jsonPointer(document: unknown, pointer: string): unknown {
  return pointer
    .split('/')
    .slice(1)
    .reduce<unknown>((value, segment) => {
      if (value === undefined || value === null) return undefined;
      return (value as Record<string, unknown>)[
        segment.replaceAll('~1', '/').replaceAll('~0', '~')
      ];
    }, document);
}

async function assertProvenanceAndCoverage(outputDir: string): Promise<void> {
  const inventory = await readJson(path.join(outputDir, 'inventory.json'));
  const ledger = await readJson(path.join(outputDir, 'evidence-ledger.json'));
  const claimGroups = await readJson(path.join(outputDir, 'claim-groups.json'));
  const evidenceById = new Map(
    ledger.evidence.map((item: { id: string }) => [item.id, item]),
  );
  const groupIds = new Set(
    claimGroups.claimGroups.map((group: { id: string }) => group.id),
  );
  for (const operation of inventory.operations) {
    assert.ok(
      operation.artifacts.sourceMap,
      `missing source map for ${operation.operationId}`,
    );
    const sourceMap = await readJson(
      path.join(outputDir, operation.artifacts.sourceMap),
    );
    assert.equal(sourceMap.operationId, operation.operationId);
    assert.ok(sourceMap.facts.length > 0);
    const mapEvidence = new Map(
      sourceMap.evidence.map((item: { evidenceId: string }) => [
        item.evidenceId,
        item,
      ]),
    );
    for (const fact of sourceMap.facts) {
      const projection = await readJson(path.join(outputDir, fact.artifact));
      const target = jsonPointer(projection, fact.pointer) as
        { evidenceIds?: string[] } | undefined;
      assert.ok(target, `${fact.artifact}${fact.pointer} does not resolve`);
      for (const evidenceId of fact.evidenceIds) {
        assert.ok(
          target.evidenceIds?.includes(evidenceId),
          `${fact.pointer} does not cite ${evidenceId}`,
        );
        const ledgerItem = evidenceById.get(evidenceId) as
          | {
              source: { sourceId: string; pointer?: string };
              subject: { id: string };
            }
          | undefined;
        const mapped = mapEvidence.get(evidenceId) as
          { sourceId: string; pointer?: string; subjectId: string } | undefined;
        assert.ok(ledgerItem && mapped, `unknown evidence ${evidenceId}`);
        assert.equal(mapped.sourceId, ledgerItem.source.sourceId);
        assert.equal(mapped.pointer, ledgerItem.source.pointer);
        assert.ok(fact.subjectIds.includes(ledgerItem.subject.id));
      }
      for (const resolution of fact.resolutions)
        assert.ok(groupIds.has(resolution.claimGroupId));
    }
  }

  const coverage = await readJson(
    path.join(outputDir, 'extraction-coverage.json'),
  );
  assert.deepEqual(
    coverage.operations
      .map((operation: { operationId: string }) => operation.operationId)
      .sort(),
    inventory.operations
      .map((operation: { operationId: string }) => operation.operationId)
      .sort(),
  );
  assert.equal(coverage.totals.operations, inventory.operations.length);
  for (const key of ['parameters', 'responses'] as const) {
    const totals = coverage.totals[key];
    assert.equal(
      totals.complete + totals.partial + totals.unavailable,
      coverage.totals.operations,
    );
  }
  for (const operation of coverage.operations) {
    const inventoryOperation = inventory.operations.find(
      (candidate: { operationId: string }) =>
        candidate.operationId === operation.operationId,
    );
    // Inventory reports 'unknown' when a contract records no completeness; coverage counts that as unavailable.
    assert.equal(
      operation.responses.status,
      inventoryOperation.responseExtractionCompleteness === 'unknown'
        ? 'unavailable'
        : inventoryOperation.responseExtractionCompleteness,
    );
    const plan = await readJson(
      path.join(outputDir, inventoryOperation.artifacts.probePlan),
    );
    assert.equal(operation.reproducibleBaseline, plan.baseline !== null);
    assert.equal(operation.testedClaims.planned, plan.counts.planned);
  }
  const review = await fs.readFile(
    path.join(outputDir, 'run-review.md'),
    'utf8',
  );
  assert.match(
    review,
    new RegExp(`Operations: \\*\\*${inventory.operations.length}\\*\\*`),
  );
  assert.match(
    review,
    new RegExp(
      `Source inputs: \\*\\*${coverage.totals.inputs}\\*\\* \\(${coverage.totals.inputsWithOperations} yielded at least one operation\\)`,
    ),
  );
  assert.match(review, /\[Extraction coverage\]\(extraction-coverage\.json\)/);
  // The endpoint review names the sources behind each parameter it shows (#140).
  const item = inventory.operations.find(
    (entry: { operationId: string }) =>
      entry.operationId === 'operation:get:/api/item',
  );
  const itemReview = await fs.readFile(
    path.join(outputDir, item.artifacts.review),
    'utf8',
  );
  assert.match(itemReview, /\n## Contract\n/);
  assert.match(itemReview, /\| Description \| Sources \|/);
  assert.match(
    itemReview,
    /\n\| limit \| query \|[^\n]*collection\/postman[^\n]*\|\n/,
  );
  const manifest = await readJson(path.join(outputDir, 'manifest.json'));
  assert.equal(
    manifest.artifacts.extractionCoverage,
    'extraction-coverage.json',
  );
}

async function assertCorePackage(outputDir: string): Promise<void> {
  await assertProvenanceAndCoverage(outputDir);
  for (const artifact of [
    'manifest.json',
    'inventory.json',
    'index.json',
    'sources.json',
    'evidence-ledger.json',
    'claim-groups.json',
    'source-conflicts.json',
    'findings.json',
    'decisions.json',
    'release-readiness.json',
    'run-review.md',
  ]) {
    await fs.access(path.join(outputDir, artifact));
  }
  assert.deepEqual(await validateOutputPackageReferences(outputDir), []);

  const inventory = await readJson(path.join(outputDir, 'inventory.json'));
  const index = await readJson(path.join(outputDir, 'index.json'));
  assert.deepEqual(
    inventory.operations
      .map((operation: { operationId: string }) => operation.operationId)
      .sort(),
    [
      'operation:get:/api/a',
      'operation:get:/api/b',
      'operation:get:/api/item',
      'operation:get:/api/rescue',
    ],
  );
  assert.deepEqual(
    index.endpoints.map((endpoint: { slug: string }) => endpoint.slug),
    inventory.operations.map((operation: { slug: string }) => operation.slug),
  );
  for (const operation of inventory.operations) {
    await fs.access(
      path.join(
        outputDir,
        'endpoints',
        operation.slug,
        'planning-contract.json',
      ),
    );
    await fs.access(
      path.join(
        outputDir,
        'endpoints',
        operation.slug,
        'resolved-contract.json',
      ),
    );
    await fs.access(
      path.join(
        outputDir,
        'endpoints',
        operation.slug,
        'evidence',
        'index.json',
      ),
    );
    for (const artifactName of [
      'openapiInput',
      'report',
      'review',
      'evidenceIndex',
    ] as const) {
      assert.ok(
        operation.artifacts[artifactName],
        `missing compatibility artifact ${artifactName} for ${operation.operationId}`,
      );
      await fs.access(path.join(outputDir, operation.artifacts[artifactName]));
    }
    assert.equal(
      operation.artifacts.probePlan,
      `endpoints/${operation.slug}/probe-plan.json`,
    );
    const plan = await readJson(
      path.join(outputDir, operation.artifacts.probePlan),
    );
    const evidenceIndex = await readJson(
      path.join(outputDir, operation.artifacts.evidenceIndex),
    );
    const report = await readJson(
      path.join(outputDir, operation.artifacts.report),
    );
    assert.equal(report.openapiInputRef, 'openapi-input.json');
    for (const execution of report.executions ?? []) {
      assert.equal(execution.evidenceRef, `evidence/${execution.id}.json`);
      await fs.access(
        path.join(
          outputDir,
          'endpoints',
          operation.slug,
          execution.evidenceRef,
        ),
      );
    }
    assert.equal(plan.operationId, operation.operationId);
    assert.equal(plan.counts.planned, evidenceIndex.executions.length);
    if (plan.mode === 'dry-run')
      assert.equal(plan.counts.blocked, plan.counts.planned);
  }

  const discovery = await readJson(path.join(outputDir, 'discovery.json'));
  assert.ok(
    discovery.configuredOverrides.some(
      (override: { diagnostics: Array<{ code: string }> }) =>
        override.diagnostics.some(
          (diagnostic) =>
            diagnostic.code === 'MANUAL_OVERRIDE_RESCUED_OPERATION',
        ),
    ),
  );
  const sources = await readJson(path.join(outputDir, 'sources.json'));
  const kinds = new Set(
    sources.sources.map((source: { kind: string }) => source.kind),
  );
  for (const kind of [
    'documentation/html',
    'collection/postman',
    'manual/override',
  ])
    assert.ok(kinds.has(kind), `missing source kind ${kind}`);

  for (const file of await filesUnder(outputDir)) {
    assert.equal(
      (await fs.readFile(file, 'utf8')).includes(secret),
      false,
      `secret leaked into ${path.relative(outputDir, file)}`,
    );
  }
}

test('CLI registers arbitrary configured sources with stable identities and lineage', async (t) => {
  const server = await startFixtureServer();
  const workDir = await fs.mkdtemp(
    path.join(os.tmpdir(), 'doc-validator-cli-sources-'),
  );
  t.after(async () => {
    await server.close();
    await fs.rm(workDir, { recursive: true, force: true });
  });
  const collection = path.join(workDir, 'collection.json');
  await fs.writeFile(
    collection,
    JSON.stringify({
      info: { name: 'Fixture' },
      item: [
        {
          name: 'Item',
          request: { method: 'GET', url: `${server.origin}/api/item?limit=7` },
        },
      ],
    }),
  );
  const contract = path.join(workDir, 'contract.json');
  await fs.writeFile(
    contract,
    JSON.stringify({
      schemaVersion: '1.0.0',
      operations: [
        {
          endpoint: { method: 'GET', path: '/api/item' },
          parameters: [
            {
              name: 'limit',
              location: 'query',
              type: 'string',
              enum: ['5', '6'],
            },
            { name: 'verbose', location: 'query', type: 'boolean' },
          ],
        },
        {
          documentationUrl: `${server.origin}/docs/about`,
          service: 'About',
          endpoint: { method: 'GET', path: '/api/about' },
          requestExamples: [{ url: `${server.origin}/api/about?lang=en` }],
        },
      ],
    }),
  );
  const outputDir = path.join(workDir, 'out');
  const configPath = path.join(workDir, 'sources.config.json');
  await fs.writeFile(
    configPath,
    JSON.stringify({
      outputDir,
      dryRun: true,
      sources: [
        {
          id: 'docs-release-a',
          kind: 'documentation/html',
          location: `${server.origin}/docs/`,
          pages: ['item'],
          revision: 'release-a',
          environment: 'staging',
          label: 'Release A',
        },
        {
          id: 'docs-release-b',
          kind: 'documentation/html',
          location: `${server.origin}/docs/`,
          pages: ['multi', 'about'],
          revision: 'release-b',
          lineage: [{ relation: 'supersedes', sourceId: 'docs-release-a' }],
        },
        {
          id: 'supporting-collection',
          kind: 'collection/postman',
          location: collection,
          revision: 'export-a',
        },
        {
          id: 'manual-contract-fragment',
          kind: 'manual/contract',
          location: contract,
          revision: 'review-draft-1',
        },
      ],
      reconciliation: {
        policies: [
          {
            id: 'contract-parameter-types',
            match: { subject: 'operation:get:/api/item#parameter:*:type' },
            prefer: { sources: ['manual-contract-fragment'] },
          },
          {
            id: 'contract-parameter-enums',
            match: { subject: 'operation:get:/api/item#parameter:*:enum' },
            prefer: { sources: ['manual-contract-fragment'] },
          },
        ],
      },
    }),
  );
  await execFileAsync(process.execPath, [cliPath, '--config', configPath], {
    timeout: 60_000,
  });

  assert.deepEqual(await validateOutputPackageReferences(outputDir), []);
  await assertProvenanceAndCoverage(outputDir);
  const sources = (await readJson(path.join(outputDir, 'sources.json')))
    .sources as Array<Record<string, any>>;
  const byId = new Map(sources.map((source) => [source.id, source]));
  assert.deepEqual(byId.get('docs-release-a')?.revision, {
    kind: 'label',
    value: 'release-a',
  });
  assert.deepEqual(byId.get('docs-release-a')?.scope, {
    environment: 'staging',
  });
  assert.deepEqual(byId.get('docs-release-b')?.lineage, [
    { relation: 'supersedes', sourceId: 'docs-release-a' },
  ]);
  assert.equal(byId.get('supporting-collection')?.kind, 'collection/postman');
  const members = (id: string) =>
    sources.filter((source) =>
      source.lineage?.some(
        (entry: { relation: string; sourceId: string }) =>
          entry.relation === 'member-of' && entry.sourceId === id,
      ),
    );
  assert.deepEqual(
    members('docs-release-a').map((source) => source.locator),
    [`${server.origin}/docs/item`],
  );
  assert.deepEqual(
    members('docs-release-b')
      .map((source) => source.locator)
      .sort(),
    [`${server.origin}/docs/about`, `${server.origin}/docs/multi`],
  );
  assert.equal(members('supporting-collection').length, 1);
  assert.deepEqual(
    members('manual-contract-fragment').map((source) => source.kind),
    ['manual/contract'],
  );

  const discovery = await readJson(path.join(outputDir, 'discovery.json'));
  assert.deepEqual(
    discovery.sources.map((source: { id: string }) => source.id),
    [
      'docs-release-a',
      'docs-release-b',
      'supporting-collection',
      'manual-contract-fragment',
    ],
  );
  assert.equal(discovery.sources[1].operationCandidates, 2);
  assert.equal(discovery.nonEndpointPages, 0);
  const contractCodes = discovery.manualContracts[0].diagnostics.map(
    (diagnostic: { code: string }) => diagnostic.code,
  );
  assert.ok(
    contractCodes.includes('MANUAL_CONTRACT_ATTACHED') &&
      contractCodes.includes('MANUAL_CONTRACT_RESCUED_PAGE'),
    contractCodes.join(','),
  );
  const manifest = await readJson(path.join(outputDir, 'manifest.json'));
  assert.deepEqual(
    manifest.configuration.sources.map((source: { id: string }) => source.id),
    [
      'docs-release-a',
      'docs-release-b',
      'supporting-collection',
      'manual-contract-fragment',
    ],
  );
  assert.ok(
    manifest.providers.some(
      (provider: { name: string }) => provider.name === 'manual-contract',
    ),
  );
  const inventory = await readJson(path.join(outputDir, 'inventory.json'));
  assert.deepEqual(
    inventory.operations
      .map((operation: { operationId: string }) => operation.operationId)
      .sort(),
    [
      'operation:get:/api/a',
      'operation:get:/api/about',
      'operation:get:/api/b',
      'operation:get:/api/item',
    ],
  );

  // The explicit contract participates in planning, conflicts, probes, and reporting.
  const about = inventory.operations.find(
    (operation: { operationId: string }) =>
      operation.operationId === 'operation:get:/api/about',
  );
  assert.equal(about.documentationUrl, `${server.origin}/docs/about`);
  const aboutReport = await readJson(
    path.join(outputDir, about.artifacts.report),
  );
  assert.equal(aboutReport.operation.path, '/api/about');
  const item = inventory.operations.find(
    (operation: { operationId: string }) =>
      operation.operationId === 'operation:get:/api/item',
  );
  const itemPlanning = await readJson(
    path.join(outputDir, item.artifacts.planningContract),
  );
  assert.ok(
    itemPlanning.contract.parameters.some(
      (parameter: { name: string }) => parameter.name === 'verbose',
    ),
  );
  const conflicts = await readJson(
    path.join(outputDir, 'source-conflicts.json'),
  );
  assert.ok(
    conflicts.sourceConflicts.some(
      (conflict: { subjectId: string }) =>
        conflict.subjectId ===
        'operation:get:/api/item#parameter:query:limit:type',
    ),
  );

  // The configured policy resolves the conflict visibly without erasing it.
  const itemResolved = await readJson(
    path.join(outputDir, item.artifacts.resolvedContract),
  );
  const policyResolution = itemResolved.reconciliationBasis.find(
    (resolution: { ruleId: string }) =>
      resolution.ruleId === 'config:contract-parameter-types',
  );
  assert.equal(policyResolution?.status, 'selected');
  assert.equal(policyResolution?.selectedValue, 'string');
  assert.equal(
    itemResolved.contract.parameters.find(
      (parameter: { name: string }) => parameter.name === 'limit',
    ).type,
    'string',
  );
  assert.equal(
    manifest.configuration.reconciliation.policies[0].id,
    'contract-parameter-types',
  );

  // Planning policies drive the probes that are actually planned and sent.
  const itemPlanningLimit = itemPlanning.contract.parameters.find(
    (parameter: { name: string }) => parameter.name === 'limit',
  );
  assert.deepEqual(itemPlanningLimit.enum, ['5', '6']);
  const itemPlan = await readJson(
    path.join(outputDir, item.artifacts.probePlan),
  );
  const enumValues = itemPlan.cases
    .filter(
      (testCase: { rule: string; change?: { parameter: string } }) =>
        testCase.rule === 'documented-enum' &&
        testCase.change?.parameter === 'limit',
    )
    .map((testCase: { change: { value: unknown } }) =>
      String(testCase.change.value),
    );
  assert.deepEqual(enumValues.sort(), ['5', '6']);

  // Selecting only the newer release keeps the superseded release registered so lineage resolves.
  const selectedOutput = path.join(workDir, 'selected');
  await execFileAsync(
    process.execPath,
    [
      cliPath,
      '--config',
      configPath,
      '--source',
      'docs-release-b',
      '--out',
      selectedOutput,
    ],
    { timeout: 60_000 },
  );
  assert.deepEqual(await validateOutputPackageReferences(selectedOutput), []);
  const selectedSources = (
    await readJson(path.join(selectedOutput, 'sources.json'))
  ).sources as Array<Record<string, any>>;
  const releaseA = selectedSources.find(
    (source) => source.id === 'docs-release-a',
  );
  assert.deepEqual(releaseA?.revision, { kind: 'label', value: 'release-a' });
  assert.equal(
    selectedSources.some((source) =>
      source.lineage?.some(
        (entry: { relation: string; sourceId: string }) =>
          entry.relation === 'member-of' && entry.sourceId === 'docs-release-a',
      ),
    ),
    false,
  );
  const selectedManifest = await readJson(
    path.join(selectedOutput, 'manifest.json'),
  );
  assert.deepEqual(
    selectedManifest.configuration.referencedSources.map(
      (source: { id: string }) => source.id,
    ),
    ['docs-release-a'],
  );
});

test('CLI writes a complete, referentially valid package for dry and live runs', async (t) => {
  const server = await startFixtureServer();
  const workDir = await fs.mkdtemp(
    path.join(os.tmpdir(), 'doc-validator-cli-'),
  );
  t.after(async () => {
    await server.close();
    await fs.rm(workDir, { recursive: true, force: true });
  });

  const dryOutput = await runCli(server.origin, workDir, true);
  await assertCorePackage(dryOutput);
  // Only configured sources corroborate an operation; a rescuing manual override is not one.
  const corroboration = Object.fromEntries(
    (await readJson(path.join(dryOutput, 'inventory.json'))).operations.map(
      (operation: Record<string, any>) => [
        operation.operationId,
        [operation.corroboration, operation.contributingSourceIds],
      ],
    ),
  );
  assert.deepEqual(corroboration['operation:get:/api/rescue'], [
    'unattributed',
    [],
  ]);
  assert.deepEqual(corroboration['operation:get:/api/item'], [
    'multiple-sources',
    ['documentation', 'postman-collection'],
  ]);
  assert.equal(
    (await readJson(path.join(dryOutput, 'manifest.json'))).execution.mode,
    'dry-run',
  );

  const plansAtRequestTime: boolean[] = [];
  const liveDir = path.join(workDir, 'live');
  server.onApiRequest = (pathname) => {
    const slug = `get-${pathname.replace(/^\//, '').replaceAll('/', '-')}`;
    plansAtRequestTime.push(
      existsSync(path.join(liveDir, 'endpoints', slug, 'probe-plan.json')),
    );
  };
  const liveOutput = await runCli(server.origin, workDir, false);
  assert.ok(plansAtRequestTime.length > 0);
  assert.ok(
    plansAtRequestTime.every(Boolean),
    'every live request must have a persisted probe plan',
  );
  await assertCorePackage(liveOutput);
  assert.equal(
    (await readJson(path.join(liveOutput, 'manifest.json'))).execution.mode,
    'live',
  );
  const findings = await readJson(path.join(liveOutput, 'findings.json'));
  assert.ok(
    findings.findings.length > 0,
    'live fixture run should produce probe findings',
  );
  assert.deepEqual(
    validateArtifact(FINDINGS_CATALOG_SCHEMA_PATH, findings),
    [],
  );
  const ledger = await readJson(path.join(liveOutput, 'evidence-ledger.json'));
  assert.ok(
    ledger.evidence.some(
      (item: { modality: string }) => item.modality === 'observed',
    ),
  );
});

test('CLI sends no API request while a configured credential names an unset environment variable', async (t) => {
  const server = await startFixtureServer();
  const workDir = await fs.mkdtemp(
    path.join(os.tmpdir(), 'doc-validator-cli-'),
  );
  t.after(async () => {
    await server.close();
    await fs.rm(workDir, { recursive: true, force: true });
  });
  const apiRequests: string[] = [];
  server.onApiRequest = (pathname) => apiRequests.push(pathname);
  const outputDir = path.join(workDir, 'out');
  const configPath = path.join(workDir, 'unset.config.json');
  await fs.writeFile(
    configPath,
    JSON.stringify({
      docsRoot: `${server.origin}/docs/`,
      apiBaseUrl: `${server.origin}/`,
      outputDir,
      pages: [`${server.origin}/docs/item`],
      request: {
        timeoutMs: 3000,
        retries: 0,
        concurrency: 1,
        minIntervalMsPerHost: 0,
      },
      auth: { type: 'bearer', token: '${DOC_VALIDATOR_CLI_UNSET_TOKEN}' },
    }),
  );
  const env = { ...process.env };
  delete env.DOC_VALIDATOR_CLI_UNSET_TOKEN;
  const { stderr } = await execFileAsync(
    process.execPath,
    [cliPath, '--config', configPath],
    { timeout: 60_000, env, cwd: workDir },
  );
  assert.deepEqual(apiRequests, []);
  assert.match(
    stderr,
    /auth\.token references unset environment variable DOC_VALIDATOR_CLI_UNSET_TOKEN; no API request will be sent/,
  );
  const manifest = await readJson(path.join(outputDir, 'manifest.json'));
  assert.deepEqual(
    manifest.warnings.find(
      (warning: { code: string }) => warning.code === 'UNRESOLVED_CREDENTIALS',
    ),
    { code: 'UNRESOLVED_CREDENTIALS', count: 1 },
  );
  const plan = await readJson(
    path.join(outputDir, 'endpoints', 'get-api-item', 'probe-plan.json'),
  );
  assert.equal(plan.counts.executable, 0);
  assert.ok(
    plan.cases.every(
      (testCase: { safety: { code?: string } }) =>
        testCase.safety.code === 'unresolved-placeholder',
    ),
  );
});

async function runReadinessFixture(
  t: { after: (fn: () => Promise<void>) => void },
  body: unknown,
  responseFields: unknown[],
): Promise<{
  readiness: Record<string, any>;
  resolved: Record<string, any>;
  unresolvedSubjects: string[];
}> {
  const server = http.createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify(body));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const workDir = await fs.mkdtemp(
    path.join(os.tmpdir(), 'doc-validator-readiness-'),
  );
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(workDir, { recursive: true, force: true });
  });
  await fs.writeFile(
    path.join(workDir, 'manual.json'),
    JSON.stringify({
      schemaVersion: '1.0.0',
      operations: [
        {
          endpoint: { method: 'GET', path: '/widgets' },
          parameters: [],
          requestExamples: [{ url: `${origin}/widgets` }],
          responseFields,
          completeness: { parameters: 'complete', responses: 'complete' },
        },
      ],
    }),
  );
  await fs.writeFile(
    path.join(workDir, 'collection.json'),
    JSON.stringify({
      info: {
        name: 'Widgets',
        schema:
          'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
      },
      item: [
        {
          name: 'Widgets',
          request: { method: 'GET', url: `${origin}/widgets` },
        },
      ],
    }),
  );
  const configPath = path.join(workDir, 'config.json');
  await fs.writeFile(
    configPath,
    JSON.stringify({
      apiBaseUrl: origin,
      outputDir: path.join(workDir, 'out'),
      sources: [
        {
          id: 'manual',
          kind: 'manual/contract',
          location: path.join(workDir, 'manual.json'),
        },
        {
          id: 'postman',
          kind: 'collection/postman',
          location: path.join(workDir, 'collection.json'),
        },
      ],
      acceptance: { classifier: 'http-status' },
      probe: { maxGeneratedPerEndpoint: 0 },
      request: { retries: 0, minIntervalMsPerHost: 0 },
    }),
  );
  await execFileAsync(process.execPath, [cliPath, '--config', configPath], {
    timeout: 60_000,
    cwd: workDir,
  });
  const out = path.join(workDir, 'out');
  const readiness = await readJson(path.join(out, 'release-readiness.json'));
  const resolvedFiles = (await filesUnder(out)).filter((file) =>
    file.endsWith('resolved-contract.json'),
  );
  const resolved = await readJson(resolvedFiles[0]);
  const groups = (await readJson(path.join(out, 'claim-groups.json')))
    .claimGroups as Array<{ id: string; subject: { id: string } }>;
  const unresolvedSubjects = resolved.unresolvedClaimGroupIds.map(
    (id: string) => groups.find((group) => group.id === id)?.subject.id ?? id,
  );
  return { readiness, resolved, unresolvedSubjects };
}

test('runtime containers implied by documented fields do not hold a complete agreeing contract for review', async (t) => {
  const root = await runReadinessFixture(t, { ok: true }, [
    { path: 'ok', type: 'boolean', required: true },
  ]);
  assert.deepEqual(root.resolved.unresolvedClaimGroupIds, []);
  assert.equal(root.readiness.outcome, 'candidate-ready');

  const nested = await runReadinessFixture(t, { items: [{ id: 1 }] }, [
    { path: 'items', type: 'array', required: true },
    { path: 'items[].id', type: 'integer', required: true },
  ]);
  assert.deepEqual(nested.resolved.unresolvedClaimGroupIds, []);
  assert.equal(nested.readiness.outcome, 'candidate-ready');
});

test('undocumented runtime containers remain unresolved rather than becoming contract facts', async (t) => {
  const run = await runReadinessFixture(t, { ok: true, extra: { a: 1 } }, [
    { path: 'ok', type: 'boolean', required: true },
  ]);
  assert.ok(
    run.unresolvedSubjects.some((id) =>
      id.endsWith('#response-field:extra:type'),
    ),
    run.unresolvedSubjects.join(),
  );
  assert.ok(
    !run.unresolvedSubjects.some((id) => id.endsWith('#response-field:$:type')),
  );
  assert.notEqual(run.readiness.outcome, 'candidate-ready');
});

test('a completed run exits 0 even when release readiness is blocked', async (t) => {
  const server = http.createServer((_request, response) => {
    response.writeHead(500, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ status: 'ERROR' }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const workDir = await fs.mkdtemp(
    path.join(os.tmpdir(), 'doc-validator-exit-'),
  );
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(workDir, { recursive: true, force: true });
  });
  await fs.writeFile(
    path.join(workDir, 'manual.json'),
    JSON.stringify({
      schemaVersion: '1.0.0',
      operations: [
        {
          endpoint: { method: 'GET', path: '/widgets' },
          requestExamples: [{ url: `${origin}/widgets` }],
        },
      ],
    }),
  );
  const configPath = path.join(workDir, 'config.json');
  await fs.writeFile(
    configPath,
    JSON.stringify({
      apiBaseUrl: origin,
      outputDir: path.join(workDir, 'out'),
      sources: [
        {
          id: 'manual',
          kind: 'manual/contract',
          location: path.join(workDir, 'manual.json'),
        },
      ],
      acceptance: { classifier: 'http-status' },
      probe: { maxGeneratedPerEndpoint: 0 },
      request: { retries: 0, minIntervalMsPerHost: 0 },
    }),
  );
  // execFile rejects on a non-zero exit, so resolving is the exit-status assertion.
  await execFileAsync(process.execPath, [cliPath, '--config', configPath], {
    timeout: 60_000,
    cwd: workDir,
  });
  assert.equal(
    (await readJson(path.join(workDir, 'out', 'release-readiness.json')))
      .outcome,
    'blocked',
  );
});

test('a page operation sharing its sections runs with what the page settles, and identities without a contract are listed but never probed', async (t) => {
  const apiRequests: string[] = [];
  let origin = '';
  const server = http.createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://fixture.invalid');
    if (url.pathname === '/docs/') {
      response.writeHead(200, { 'content-type': 'text/html' });
      response.end('<html><body><a href="/docs/items">Items</a></body></html>');
      return;
    }
    if (url.pathname === '/docs/items') {
      // GET and POST share one contract; no container gives either its own sections. The page also
      // shows an example for another path, which it does not document.
      response.writeHead(200, { 'content-type': 'text/html' });
      response.end(`<html><body><main><h1>Items</h1>
        <section><h2>GET</h2><pre>GET ${origin}/api/items?id=a</pre></section>
        <section><h2>POST</h2><pre>curl -X POST ${origin}/api/items -H 'Content-Type: application/json' -d '{"id":"a"}'</pre></section>
        <section><h2>Archive</h2><pre>POST ${origin}/api/archive</pre></section>
        <h2>Parameters</h2>
        <table><tr><th>Name</th><th>Type</th><th>Required</th></tr><tr><td>id</td><td>string</td><td>yes</td></tr></table>
        <h2>Response</h2><ul><li><code>ok</code><code>boolean</code></li></ul></main></body></html>`);
      return;
    }
    apiRequests.push(`${request.method} ${url.pathname}`);
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ ok: true }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const workDir = await fs.mkdtemp(
    path.join(os.tmpdir(), 'doc-validator-uncovered-'),
  );
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(workDir, { recursive: true, force: true });
  });
  const collection = path.join(workDir, 'collection.json');
  await fs.writeFile(
    collection,
    JSON.stringify({
      info: {
        name: 'Fixture',
        schema:
          'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
      },
      item: [
        {
          name: 'Create order',
          request: {
            method: 'POST',
            url: { raw: `${origin}/api/orders`, path: ['api', 'orders'] },
          },
        },
      ],
    }),
  );
  const outputDir = path.join(workDir, 'out');
  const configPath = path.join(workDir, 'config.json');
  await fs.writeFile(
    configPath,
    JSON.stringify({
      docsRoot: `${origin}/docs/`,
      apiBaseUrl: `${origin}/`,
      outputDir,
      postmanCollection: collection,
      // Write methods are allowed, so only the missing contract keeps these operations from being probed.
      allowWriteMethods: true,
      maxPages: 5,
      request: { retries: 0, minIntervalMsPerHost: 0 },
    }),
  );
  await execFileAsync(process.execPath, [cliPath, '--config', configPath], {
    timeout: 60_000,
    cwd: workDir,
  });

  const inventory = await readJson(path.join(outputDir, 'inventory.json'));
  const byId = new Map<string, Record<string, any>>(
    inventory.operations.map((operation: Record<string, any>) => [
      operation.operationId,
      operation,
    ]),
  );
  assert.deepEqual([...byId.keys()].sort(), [
    'operation:get:/api/items',
    'operation:post:/api/archive',
    'operation:post:/api/items',
    'operation:post:/api/orders',
  ]);
  // The same-path POST is documented by the page, so it is planned with the shared sections.
  for (const id of ['operation:get:/api/items', 'operation:post:/api/items'])
    assert.equal(byId.get(id)?.planningBlock, undefined, id);
  // GET's own example puts id in the query; nothing on the page says where POST sends it.
  const groups = new Map<string, string>(
    (await readJson(path.join(outputDir, 'claim-groups.json'))).claimGroups.map(
      (group: { subject: { id: string }; status: string }) => [
        group.subject.id,
        group.status,
      ],
    ),
  );
  assert.equal(
    groups.get('operation:get:/api/items#parameter:query:id:location'),
    'agreement',
  );
  assert.equal(
    groups.get('operation:post:/api/items#parameter:unknown:id:location'),
    'unresolved',
  );
  // Each endpoint review states the same validation result as the inventory.
  for (const operation of inventory.operations) {
    const endpointReview = await fs.readFile(
      path.join(outputDir, operation.artifacts.review),
      'utf8',
    );
    assert.ok(
      endpointReview.includes(
        `- Validation: **${operation.validationResult}** (`,
      ),
      operation.operationId,
    );
  }
  const readiness = await readJson(
    path.join(outputDir, 'release-readiness.json'),
  );
  for (const id of [
    'operation:post:/api/archive',
    'operation:post:/api/orders',
  ]) {
    const operation = byId.get(id);
    assert.equal(
      operation?.planningBlock?.code,
      'OPERATION_CONTRACT_UNAVAILABLE',
    );
    assert.equal(operation?.validationResult, 'not-run');
    // Like any operation that was not run, it cannot be candidate-ready and needs review.
    assert.equal(operation?.readiness, 'review-required');
    const gate = readiness.operations
      .find((entry: Record<string, any>) => entry.operationId === id)
      ?.gates.find(
        (entry: Record<string, any>) => entry.id === 'runtime-validation',
      );
    assert.equal(gate?.outcome, 'review-required');
    assert.match(gate?.summary, /no source supplied a contract/);
    const plan = await readJson(
      path.join(outputDir, operation?.artifacts.probePlan),
    );
    assert.deepEqual(plan.cases, []);
    assert.equal(plan.blockedReason, operation?.planningBlock.reason);
  }
  // The documentation page identifies the archive POST; only the collection identifies the order operation.
  assert.equal(
    byId.get('operation:post:/api/archive')?.documentationUrl,
    `${origin}/docs/items`,
  );
  assert.equal(
    byId.get('operation:post:/api/orders')?.documentationUrl,
    undefined,
  );
  assert.match(
    byId.get('operation:post:/api/orders')?.planningBlock.reason,
    /identified only by .*\(collection\/postman\)/,
  );
  assert.ok(apiRequests.includes('POST /api/items'));
  assert.deepEqual(
    apiRequests.filter(
      (request) =>
        request === 'POST /api/archive' || request === 'POST /api/orders',
    ),
    [],
  );

  const review = await fs.readFile(
    path.join(outputDir, 'run-review.md'),
    'utf8',
  );
  assert.match(review, /## Operations not planned/);
  const uncovered =
    review.split('## Operations not planned')[1]?.split('\n## ')[0] ?? '';
  assert.match(uncovered, /\| POST \/api\/archive \|/);
  assert.match(uncovered, /\| POST \/api\/orders \|/);
  assert.doesNotMatch(uncovered, /\| POST \/api\/items \|/);
  assert.deepEqual(await validateOutputPackageReferences(outputDir), []);
});

test('evidence-only operations are planned when safe, and the path, value, and body rules block the rest', async (t) => {
  const apiRequests: string[] = [];
  let origin = '';
  const server = http.createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://fixture.invalid');
    if (url.pathname === '/docs/') {
      response.writeHead(200, { 'content-type': 'text/html' });
      response.end('<html><body><a href="/docs/item">Item</a></body></html>');
      return;
    }
    if (url.pathname === '/docs/item') {
      // The page documents a concrete record path, not a template.
      response.writeHead(200, { 'content-type': 'text/html' });
      response.end(`<html><body><main><h1>Item</h1>
        <pre>GET ${origin}/api/items/42?fields=id</pre>
        <h2>Parameters</h2>
        <table><tr><th>Name</th><th>Type</th><th>Required</th></tr><tr><td>fields</td><td>string</td><td>no</td></tr></table>
        <h2>Response</h2><ul><li><code>ok</code><code>boolean</code></li></ul></main></body></html>`);
      return;
    }
    apiRequests.push(`${request.method} ${url.pathname}`);
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ ok: true }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const workDir = await fs.mkdtemp(
    path.join(os.tmpdir(), 'doc-validator-evidence-only-'),
  );
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(workDir, { recursive: true, force: true });
  });
  const request = (method: string, segments: string[], query: string) => ({
    method,
    url: {
      raw: `${origin}/${segments.join('/')}?${query}`,
      path: segments,
      query: [{ key: query.split('=')[0], value: query.split('=')[1] }],
    },
    ...(method === 'POST'
      ? { body: { mode: 'raw', raw: '{"item":"a"}' } }
      : {}),
  });
  const collection = path.join(workDir, 'collection.json');
  await fs.writeFile(
    collection,
    JSON.stringify({
      info: {
        name: 'Fixture',
        schema:
          'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
      },
      item: [
        {
          name: 'Search',
          request: request('GET', ['api', 'search'], 'q=tehran'),
        },
        {
          name: 'One order',
          request: request('GET', ['api', 'orders', '9001'], 'verbose=1'),
        },
        {
          name: 'Create order',
          request: request('POST', ['api', 'orders'], 'dry=1'),
        },
        {
          // The unresolved variable becomes a template that no evidence gives a value for.
          name: 'One widget',
          request: request(
            'GET',
            ['api', 'widgets', '{{widgetId}}'],
            'verbose=1',
          ),
        },
      ],
    }),
  );
  const outputDir = path.join(workDir, 'out');
  const configPath = path.join(workDir, 'config.json');
  await fs.writeFile(
    configPath,
    JSON.stringify({
      docsRoot: `${origin}/docs/`,
      apiBaseUrl: `${origin}/`,
      outputDir,
      postmanCollection: collection,
      // Write methods are allowed, so only the planning rules keep an operation from being probed.
      allowWriteMethods: true,
      maxPages: 5,
      request: { retries: 0, minIntervalMsPerHost: 0 },
    }),
  );
  await execFileAsync(process.execPath, [cliPath, '--config', configPath], {
    timeout: 60_000,
    cwd: workDir,
  });

  const inventory = await readJson(path.join(outputDir, 'inventory.json'));
  assert.equal(inventory.schemaVersion, '1.3.0');
  const byId = new Map<string, Record<string, any>>(
    inventory.operations.map((operation: Record<string, any>) => [
      operation.operationId,
      operation,
    ]),
  );
  const code = (id: string) => byId.get(id)?.planningBlock?.code;
  // A documented operation and an evidence-only one are blocked by the same path rule.
  assert.equal(code('operation:get:/api/items/42'), 'CONCRETE_PATH');
  assert.equal(code('operation:get:/api/orders/9001'), 'CONCRETE_PATH');
  assert.equal(code('operation:post:/api/orders'), 'NO_REQUEST_BODY_EVIDENCE');
  assert.equal(
    code('operation:get:/api/widgets/{widgetId}'),
    'PARAMETER_VALUE_UNKNOWN',
  );
  // The collection alone describes the search query, which is enough for a safe request.
  const search = byId.get('operation:get:/api/search');
  assert.equal(search?.planningBlock, undefined);
  assert.notEqual(search?.validationResult, 'not-run');
  assert.deepEqual(search?.contributingSourceIds, ['postman-collection']);
  assert.equal(search?.corroboration, 'single-source');
  const plan = await readJson(
    path.join(outputDir, search?.artifacts.probePlan),
  );
  assert.match(plan.baseline.url, /\/api\/search\?q=tehran/);
  assert.deepEqual([...new Set(apiRequests)].sort(), ['GET /api/search']);

  const discovery = await readJson(path.join(outputDir, 'discovery.json'));
  const discoveryExecutable = new Map(
    discovery.reconciliation.planningContracts.map(
      (entry: Record<string, any>) => [entry.operationId, entry.executable],
    ),
  );
  for (const id of [
    'operation:get:/api/items/42',
    'operation:get:/api/orders/9001',
    'operation:post:/api/orders',
    'operation:get:/api/widgets/{widgetId}',
  ]) {
    const blocked = byId.get(id);
    assert.equal(blocked?.validationResult, 'not-run', id);
    const blockedPlan = await readJson(
      path.join(outputDir, blocked?.artifacts.probePlan),
    );
    assert.deepEqual(blockedPlan.cases, [], id);
    assert.equal(blockedPlan.blockedReason, blocked?.planningBlock.reason, id);
    // Every planning artifact states the same decision as the inventory.
    const projection = await readJson(
      path.join(outputDir, blocked?.artifacts.planningContract),
    );
    assert.equal(projection.executable, false, id);
    assert.equal(discoveryExecutable.get(id), false, id);
  }
  const readiness = await readJson(
    path.join(outputDir, 'release-readiness.json'),
  );
  const gate = readiness.operations
    .find(
      (entry: Record<string, any>) =>
        entry.operationId === 'operation:get:/api/orders/9001',
    )
    ?.gates.find(
      (entry: Record<string, any>) => entry.id === 'runtime-validation',
    );
  assert.match(gate?.summary, /no request was planned \(CONCRETE_PATH\)/);

  const review = await fs.readFile(
    path.join(outputDir, 'run-review.md'),
    'utf8',
  );
  const unplanned =
    review.split('## Operations not planned')[1]?.split('\n## ')[0] ?? '';
  assert.match(unplanned, /\| GET \/api\/items\/42 \| CONCRETE_PATH \|/);
  assert.match(
    unplanned,
    /\| POST \/api\/orders \| NO_REQUEST_BODY_EVIDENCE \|/,
  );
  assert.doesNotMatch(unplanned, /\/api\/search/);
  // Operation-set conflicts are reported as before.
  assert.match(review, /## Operation-set conflicts/);
});
