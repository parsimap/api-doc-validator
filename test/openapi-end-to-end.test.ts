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
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { Validator } from '@seriousme/openapi-schema-validator';
import { validateOutputPackageReferences } from '../src/output/package-integrity.js';
import { RESPONSE_CATALOG_SCHEMA_PATH } from '../src/output/artifact-schemas.js';
import { validateArtifact } from '../src/output/artifact-validation.js';

const execFileAsync = promisify(execFile);
const cliPath = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const secret = 'openapi-e2e-secret-91c2';

interface Server {
  origin: string;
  apiRequests: string[];
  close: () => Promise<void>;
}

/** Serves a Swagger UI shell, its initializer script, an OpenAPI document with an external reference, and the API. */
async function startServer(): Promise<Server> {
  const apiRequests: string[] = [];
  // Edit the fixture structurally so the test does not depend on the checkout's line endings.
  const document = parseYaml(
    await fs.readFile(
      path.resolve('test', 'fixtures', 'openapi', 'catalog-3.0.yaml'),
      'utf8',
    ),
  );
  document.servers = [{ url: 'ORIGIN/api' }];
  // Move one request schema into an external, same-directory document.
  document.paths['/items'].post.requestBody.content['application/json'].schema =
    { $ref: 'schemas/new-item.yaml' };
  const specification = stringifyYaml(document);
  assert.match(specification, /schemas\/new-item\.yaml/);
  let origin = '';
  const server = http.createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://fixture.invalid');
    const send = (status: number, type: string, body: string) => {
      response.writeHead(status, { 'content-type': type });
      response.end(body);
    };
    if (url.pathname === '/docs/')
      return send(
        200,
        'text/html',
        '<html><body><a href="/docs/reference/">API reference</a></body></html>',
      );
    if (url.pathname === '/docs/reference/') {
      return send(
        200,
        'text/html',
        '<html><body><div id="swagger-ui"></div><script src="swagger-ui-bundle.js"></script><script src="swagger-initializer.js"></script></body></html>',
      );
    }
    if (url.pathname === '/docs/reference/swagger-initializer.js')
      return send(
        200,
        'application/javascript',
        'window.onload = () => { window.ui = SwaggerUIBundle({ url: "/specs/openapi.yaml", dom_id: "#swagger-ui" }); };',
      );
    if (url.pathname === '/specs/openapi.yaml')
      return send(
        200,
        'application/yaml',
        specification.replace('ORIGIN', origin),
      );
    if (url.pathname === '/specs/schemas/new-item.yaml')
      return send(
        200,
        'application/yaml',
        'type: object\nrequired: [name]\nproperties:\n  name: {type: string}\n',
      );
    if (url.pathname.startsWith('/api/')) {
      apiRequests.push(`${request.method} ${url.pathname}${url.search}`);
      if (url.searchParams.get('sort') === '__DOC_VALIDATOR_INVALID_ENUM__')
        return send(
          400,
          'application/problem+json',
          JSON.stringify({ title: 'Bad sort', status: 400 }),
        );
      return send(
        200,
        'application/json',
        JSON.stringify({
          items: [{ id: 1, name: 'Lamp', status: 'active' }],
          next: null,
        }),
      );
    }
    return send(404, 'text/plain', '');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    origin,
    apiRequests,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

async function run(
  server: Server,
  dir: string,
  dryRun: boolean,
): Promise<string> {
  const outputDir = path.join(dir, dryRun ? 'dry' : 'live');
  const configPath = path.join(dir, `${dryRun ? 'dry' : 'live'}.json`);
  await fs.writeFile(
    configPath,
    JSON.stringify({
      apiBaseUrl: `${server.origin}/api/`,
      outputDir,
      dryRun,
      request: {
        timeoutMs: 3000,
        retries: 0,
        concurrency: 1,
        minIntervalMsPerHost: 0,
      },
      auth: {
        headers: {},
        query: { key: secret },
        securitySchemes: { apiKey: 'configured' },
      },
      probe: { maxGeneratedPerEndpoint: 4 },
      openapiOutput: { enabled: true, title: 'Catalog candidate' },
      sources: [
        {
          id: 'docs',
          kind: 'documentation/html',
          location: `${server.origin}/docs/`,
          maxPages: 5,
        },
      ],
    }),
  );
  await execFileAsync(process.execPath, [cliPath, '--config', configPath], {
    timeout: 120_000,
  });
  return outputDir;
}

async function json(file: string): Promise<any> {
  return JSON.parse(await fs.readFile(file, 'utf8'));
}

test('discovers a specification from documentation and runs it end to end', async (t) => {
  const server = await startServer();
  t.after(() => server.close());
  const dir = await fs.mkdtemp(
    path.join(os.tmpdir(), 'doc-validator-openapi-e2e-'),
  );
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const dry = await run(server, dir, true);
  assert.deepEqual(server.apiRequests, [], 'dry runs never call the API');
  assert.deepEqual(await validateOutputPackageReferences(dry), []);

  // Source registration: the page, the discovered specification, and its external reference.
  const sources = (await json(path.join(dry, 'sources.json'))).sources as Array<
    Record<string, any>
  >;
  const page = sources.find(
    (source) => source.locator === `${server.origin}/docs/reference/`,
  );
  const spec = sources.find((source) => source.kind === 'openapi/document');
  assert.ok(page && spec);
  assert.equal(spec.locator, `${server.origin}/specs/openapi.yaml`);
  assert.deepEqual(spec.lineage, [
    { relation: 'member-of', sourceId: 'docs' },
    { relation: 'discovered-from', sourceId: page.id },
  ]);
  assert.deepEqual(page.lineage, [
    { relation: 'member-of', sourceId: 'docs' },
    { relation: 'generated-from', sourceId: spec.id },
  ]);
  const discovery = await json(path.join(dry, 'discovery.json'));
  const discovered = discovery.specifications.find(
    (entry: any) => entry.sourceId === spec.id,
  );
  assert.equal(discovered.configuredSourceId, 'docs');
  assert.ok(
    discovered.diagnostics.some(
      (diagnostic: any) =>
        diagnostic.code === 'OPENAPI_DOCUMENT_LOADED' &&
        diagnostic.details.documents.includes(
          `${server.origin}/specs/schemas/new-item.yaml`,
        ),
    ),
  );

  // Multiple operations, endpoint reports, and planning artifacts.
  const inventory = await json(path.join(dry, 'inventory.json'));
  assert.deepEqual(
    inventory.operations.map((operation: any) => operation.operationId).sort(),
    [
      'operation:get:/api/items',
      'operation:get:/api/items/{itemId}',
      'operation:get:/api/items/{itemId}/image',
      'operation:post:/api/items',
    ],
  );
  for (const operation of inventory.operations) {
    assert.deepEqual(operation.contributingSourceIds, ['docs']);
    assert.equal(operation.corroboration, 'single-source');
    for (const artifact of [
      'report',
      'review',
      'probePlan',
      'responseCatalog',
      'sourceMap',
      'planningContract',
      'resolvedContract',
    ])
      assert.ok(
        operation.artifacts[artifact],
        `${operation.operationId} lacks ${artifact}`,
      );
  }
  const listPlan = await json(
    path.join(dry, 'endpoints', 'get-api-items', 'probe-plan.json'),
  );
  assert.equal(listPlan.mode, 'dry-run');
  assert.ok(listPlan.cases.length > 1);
  assert.ok(
    listPlan.cases.every(
      (testCase: any) => testCase.safety.classification === 'blocked',
    ),
  );
  const createPlan = await json(
    path.join(dry, 'endpoints', 'post-api-items', 'probe-plan.json'),
  );
  assert.ok(
    createPlan.cases.every(
      (testCase: any) => testCase.safety.classification === 'blocked',
    ),
    'write methods stay blocked',
  );
  const manifest = await json(path.join(dry, 'manifest.json'));
  assert.ok(
    manifest.providers.some(
      (provider: any) => provider.name === 'openapi-document',
    ),
  );
  assert.equal(
    manifest.artifacts.openapiCandidateSpecification,
    'openapi/generated.yaml',
  );

  // Candidate OpenAPI package.
  const generated = parseYaml(
    await fs.readFile(path.join(dry, 'openapi', 'generated.yaml'), 'utf8'),
  );
  assert.equal((await new Validator().validate(generated)).valid, true);
  assert.equal(generated.info.title, 'Catalog candidate');
  assert.deepEqual(Object.keys(generated.paths).sort(), [
    '/api/items',
    '/api/items/{itemId}',
    '/api/items/{itemId}/image',
  ]);

  // Live run: observed variants join the response catalog with execution evidence.
  const live = await run(server, dir, false);
  assert.ok(server.apiRequests.length > 0);
  assert.ok(
    server.apiRequests.every((request) => request.startsWith('GET ')),
    'only safe methods were executed',
  );
  assert.deepEqual(await validateOutputPackageReferences(live), []);
  const catalog = await json(
    path.join(live, 'endpoints', 'get-api-items', 'response-catalog.json'),
  );
  assert.deepEqual(validateArtifact(RESPONSE_CATALOG_SCHEMA_PATH, catalog), []);
  assert.deepEqual(catalog.summary.documentedStatuses, ['200', '400']);
  const accepted = catalog.observed.find(
    (variant: any) => variant.httpStatus === 200,
  );
  assert.equal(accepted.matchesDocumented, 'documented:200');
  assert.ok(
    accepted.executions.every((execution: any) =>
      execution.artifact.startsWith('evidence/'),
    ),
  );
  for (const file of (await fs.readdir(live, { recursive: true })).map(
    String,
  )) {
    const full = path.join(live, file);
    if ((await fs.stat(full)).isFile())
      assert.equal(
        (await fs.readFile(full, 'utf8')).includes(secret),
        false,
        `secret leaked into ${file}`,
      );
  }
});

test('a specification that several ordinary pages link to is discovered once per page without breaking the run (#181)', async (t) => {
  let origin = '';
  const server = http.createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://fixture.invalid');
    const send = (status: number, type: string, body: string) => {
      response.writeHead(status, { 'content-type': type });
      response.end(body);
    };
    const nav = '<nav><a href="/openapi.json">OpenAPI</a></nav>';
    if (url.pathname === '/docs/')
      return send(
        200,
        'text/html',
        `<html><body>${nav}<a href="/docs/items">Items</a></body></html>`,
      );
    if (url.pathname === '/docs/items')
      return send(
        200,
        'text/html',
        `<html><body>${nav}<main><h1>Items</h1><pre>GET ${origin}/api/items</pre></main></body></html>`,
      );
    if (url.pathname === '/openapi.json')
      return send(
        200,
        'application/json',
        JSON.stringify({
          openapi: '3.0.3',
          info: { title: 'Linked', version: '1' },
          servers: [{ url: `${origin}/api` }],
          paths: {
            '/widgets': {
              get: { responses: { '200': { description: 'OK' } } },
            },
          },
        }),
      );
    send(404, 'application/json', '{}');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const dir = await fs.mkdtemp(
    path.join(os.tmpdir(), 'doc-validator-generic-'),
  );
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(dir, { recursive: true, force: true });
  });
  const outputDir = path.join(dir, 'out');
  const config = path.join(dir, 'config.json');
  await fs.writeFile(
    config,
    JSON.stringify({
      docsRoot: `${origin}/docs/`,
      apiBaseUrl: `${origin}/api/`,
      outputDir,
      dryRun: true,
      maxPages: 5,
      request: { retries: 0, minIntervalMsPerHost: 0 },
    }),
  );
  await execFileAsync(process.execPath, [cliPath, '--config', config], {
    timeout: 60_000,
  });
  const inventory = await json(path.join(outputDir, 'inventory.json'));
  assert.deepEqual(
    inventory.operations.map((operation: any) => operation.operationId).sort(),
    ['operation:get:/api/items', 'operation:get:/api/widgets'],
  );
  const sources = (await json(path.join(outputDir, 'sources.json')))
    .sources as Array<Record<string, any>>;
  const specs = sources.filter((source) => source.kind === 'openapi/document');
  assert.equal(specs.length, 1);
  assert.equal(
    specs[0].lineage.filter(
      (entry: any) => entry.relation === 'discovered-from',
    ).length,
    2,
  );
  assert.ok(
    sources.every(
      (source) =>
        !source.lineage?.some(
          (entry: any) => entry.relation === 'generated-from',
        ),
    ),
  );
  assert.deepEqual(await validateOutputPackageReferences(outputDir), []);
});
