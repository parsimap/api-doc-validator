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
import { PLUGINS_SCHEMA_PATH } from '../src/output/artifact-schemas.js';
import { validateArtifact } from '../src/output/artifact-validation.js';
import { validateOutputPackageReferences } from '../src/output/package-integrity.js';

const execFileAsync = promisify(execFile);
const cliPath = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const pluginModule = fileURLToPath(
  new URL('../../examples/plugins/acme/plugin.mjs', import.meta.url),
);
const clientSecret = 'acme-client-secret-5b8e21';
const accessToken = 'acme-access-token-9f2c44';

const pages: Record<string, string> = {
  '/docs/': '<html><body><a href="/docs/orders">Orders</a></body></html>',
  '/docs/orders': `<html><body>
    <article class="acme-operation" data-verb="GET" data-route="/v1/orders"><h2>List orders</h2>
      <dl><dt data-name="limit" data-in="query" data-type="integer" data-required="false" data-example="2">Page size</dt>
      <dt data-name="locale" data-in="query" data-type="string" data-required="false" data-example="en-US">Language</dt></dl>
      <ul><li data-path="result.code" data-type="integer"></li><li data-path="orders" data-type="array"></li></ul></article>
    <article class="acme-operation" data-verb="GET" data-route="/v1/orders/{orderId}"><h2>Get order</h2>
      <dl><dt data-name="orderId" data-in="path" data-type="string" data-required="true" data-example="o-1">Order</dt></dl></article>
  </body></html>`,
};

interface AcmeServer {
  origin: string;
  tokenRequests: number;
  apiRequests: string[];
  failTokens: boolean;
  activeApiRequests: number;
  maxActiveApiRequests: number;
  close(): Promise<void>;
}

async function startAcme(): Promise<AcmeServer> {
  const state = {
    tokenRequests: 0,
    apiRequests: [] as string[],
    failTokens: false,
    activeApiRequests: 0,
    maxActiveApiRequests: 0,
  };
  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://acme.invalid');
    if (pages[url.pathname]) {
      response.writeHead(200, { 'content-type': 'text/html' });
      response.end(pages[url.pathname]);
      return;
    }
    if (url.pathname === '/oauth/token' && request.method === 'POST') {
      state.tokenRequests += 1;
      let body = '';
      for await (const chunk of request) body += chunk;
      const granted =
        !state.failTokens && JSON.parse(body).client_secret === clientSecret;
      response.writeHead(granted ? 200 : 500, {
        'content-type': 'application/json',
      });
      response.end(
        JSON.stringify(
          granted
            ? { access_token: accessToken, expires_in: 600 }
            : { error: 'unavailable' },
        ),
      );
      return;
    }
    if (url.pathname.startsWith('/v1/')) {
      state.apiRequests.push(`${request.method} ${url.pathname}${url.search}`);
      state.activeApiRequests += 1;
      state.maxActiveApiRequests = Math.max(
        state.maxActiveApiRequests,
        state.activeApiRequests,
      );
      await new Promise((resolve) => setTimeout(resolve, 15));
      const authorized =
        request.headers.authorization === `Bearer ${accessToken}`;
      const versioned = request.headers['x-acme-api-version'] === '2024-06';
      response.writeHead(200, { 'content-type': 'application/json' });
      // The API reflects the caller's credential, as some real APIs do; it must still never be persisted.
      response.end(
        JSON.stringify({
          result: { code: authorized && versioned ? 0 : 401 },
          orders: [],
          caller: request.headers.authorization ?? null,
        }),
      );
      state.activeApiRequests -= 1;
      return;
    }
    response.writeHead(404);
    response.end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return Object.assign(state, {
    origin,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  }) as AcmeServer;
}

async function runAcme(
  server: AcmeServer,
  workDir: string,
  name: string,
  dryRun: boolean,
): Promise<string> {
  const outputDir = path.join(workDir, name);
  const catalog = path.join(workDir, 'catalog.txt');
  await fs.writeFile(
    catalog,
    '# Acme operation catalog\nGET /v1/customers locale:string\n',
  );
  const configPath = path.join(workDir, `${name}.config.json`);
  await fs.writeFile(
    configPath,
    JSON.stringify({
      sources: [
        {
          id: 'docs',
          kind: 'documentation/html',
          location: `${server.origin}/docs/`,
        },
        { id: 'catalog', kind: 'acme/catalog', location: catalog },
      ],
      apiBaseUrl: `${server.origin}/`,
      outputDir,
      dryRun,
      maxPages: 10,
      request: {
        timeoutMs: 5000,
        retries: 0,
        concurrency: 2,
        minIntervalMsPerHost: 0,
      },
      auth: { type: 'plugin', provider: 'acme-token' },
      acceptance: { classifier: 'acme-envelope' },
      plugins: [
        {
          module: pluginModule,
          options: { tokenUrl: `${server.origin}/oauth/token` },
          allowNetwork: true,
          secrets: { ACME_CLIENT_SECRET: '${ACME_CLIENT_SECRET}' },
        },
      ],
    }),
  );
  await execFileAsync(process.execPath, [cliPath, '--config', configPath], {
    cwd: workDir,
    timeout: 90_000,
    env: { ...process.env, ACME_CLIENT_SECRET: clientSecret },
  });
  return outputDir;
}

async function readJson(file: string): Promise<Record<string, any>> {
  return JSON.parse(await fs.readFile(file, 'utf8'));
}

async function filesUnder(directory: string): Promise<string[]> {
  const entries = await fs.readdir(directory, {
    withFileTypes: true,
    recursive: true,
  });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name));
}

async function operations(
  outputDir: string,
): Promise<Map<string, Record<string, any>>> {
  const inventory = await readJson(path.join(outputDir, 'inventory.json'));
  return new Map(
    inventory.operations.map((operation: Record<string, any>) => [
      operation.operationId,
      operation,
    ]),
  );
}

async function assertNoSecrets(outputDir: string): Promise<void> {
  for (const file of await filesUnder(outputDir)) {
    const text = await fs.readFile(file, 'utf8');
    assert.ok(
      !text.includes(clientSecret),
      `${file} contains the client secret`,
    );
    assert.ok(
      !text.includes(accessToken),
      `${file} contains the acquired access token`,
    );
  }
}

test('the example plugin runs through a dry run without network activity beyond documentation', async () => {
  const server = await startAcme();
  try {
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'acme-plugin-'));
    const outputDir = await runAcme(server, workDir, 'dry', true);
    assert.equal(server.tokenRequests, 0);
    assert.deepEqual(server.apiRequests, []);
    assert.deepEqual(await validateOutputPackageReferences(outputDir), []);

    const plugins = await readJson(path.join(outputDir, 'plugins.json'));
    assert.deepEqual(validateArtifact(PLUGINS_SCHEMA_PATH, plugins), []);
    assert.equal(plugins.plugins[0].name, 'acme-validator-plugin');
    assert.deepEqual(
      plugins.plugins[0].extensions.map(
        (extension: { kind: string }) => extension.kind,
      ),
      [
        'documentation-adapter',
        'evidence-provider',
        'request-builder',
        'authentication-provider',
        'acceptance-classifier',
        'probe-provider',
      ],
    );
    assert.deepEqual(plugins.plugins[0].requires, {
      network: true,
      credentials: ['ACME_CLIENT_SECRET'],
    });
    assert.deepEqual(plugins.diagnostics, []);

    const manifest = await readJson(path.join(outputDir, 'manifest.json'));
    assert.deepEqual(manifest.plugins, [
      { name: 'acme-validator-plugin', version: '1.0.0', apiVersion: '1.0' },
    ]);
    assert.equal(manifest.artifacts.plugins, 'plugins.json');
    assert.deepEqual(manifest.configuration.authentication, {
      type: 'plugin',
      provider: 'acme-token',
      headerNames: [],
      queryNames: [],
    });
    assert.deepEqual(manifest.configuration.acceptance, {
      classifier: 'acme-envelope',
    });
    assert.ok(
      manifest.providers.some(
        (provider: { name: string }) => provider.name === 'acme-catalog',
      ),
    );

    const byOperation = await operations(outputDir);
    assert.deepEqual([...byOperation.keys()].sort(), [
      'operation:get:/v1/customers',
      'operation:get:/v1/orders',
      'operation:get:/v1/orders/{orderId}',
    ]);

    const sources = await readJson(path.join(outputDir, 'sources.json'));
    const attributed = sources.sources.filter(
      (source: { plugin?: { name: string } }) =>
        source.plugin?.name === 'acme-validator-plugin',
    );
    assert.deepEqual(
      attributed.map((source: { kind: string }) => source.kind).sort(),
      ['acme/catalog', 'acme/catalog', 'documentation/html'],
    );
    const ledger = await readJson(path.join(outputDir, 'evidence-ledger.json'));
    const pageSource = attributed.find(
      (source: { kind: string }) => source.kind === 'documentation/html',
    );
    assert.ok(
      ledger.evidence
        .filter(
          (item: { source: { sourceId: string } }) =>
            item.source.sourceId === pageSource.id,
        )
        .every(
          (item: { provenance: { adapter: string } }) =>
            item.provenance.adapter === 'acme-docs',
        ),
    );

    const plan = await readJson(
      path.join(
        outputDir,
        byOperation.get('operation:get:/v1/orders')!.artifacts.probePlan,
      ),
    );
    assert.equal(plan.mode, 'dry-run');
    assert.ok(plan.baseline.headerNames.includes('x-acme-api-version'));
    assert.ok(!plan.baseline.headerNames.includes('authorization'));
    const pluginCases = plan.cases.filter(
      (testCase: { origin?: unknown }) => testCase.origin,
    );
    assert.deepEqual(
      pluginCases.map(
        (testCase: { origin: { probeId: string } }) => testCase.origin.probeId,
      ),
      ['locale-fa-ir', 'locale-de-de'],
    );
    assert.match(
      plan.omitted.find((entry: { id: string }) =>
        entry.id.endsWith('locale-en-us'),
      ).reason,
      /duplicates documented-example-1/,
    );
    await assertNoSecrets(outputDir);
  } finally {
    await server.close();
  }
});

test('the example plugin authenticates once, classifies responses, and runs its probes in a mocked live run', async () => {
  const server = await startAcme();
  try {
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'acme-plugin-'));
    const outputDir = await runAcme(server, workDir, 'live', false);
    assert.equal(server.tokenRequests, 1);
    assert.equal(
      server.maxActiveApiRequests,
      2,
      'the configured concurrency is reached but never exceeded',
    );
    assert.ok(server.apiRequests.includes('GET /v1/orders/o-1'));
    assert.ok(
      server.apiRequests.some(
        (request) =>
          request.startsWith('GET /v1/orders?') &&
          request.includes('locale=fa-IR'),
      ),
    );
    assert.deepEqual(await validateOutputPackageReferences(outputDir), []);

    const byOperation = await operations(outputDir);
    const orders = byOperation.get('operation:get:/v1/orders')!;
    assert.equal(orders.validationResult, 'pass');
    const evidenceIndex = await readJson(
      path.join(outputDir, orders.artifacts.evidenceIndex),
    );
    const executions = await Promise.all(
      evidenceIndex.executions.map((entry: { artifact: string }) =>
        readJson(
          path.join(
            outputDir,
            path.dirname(path.dirname(orders.artifacts.evidenceIndex)),
            entry.artifact,
          ),
        ),
      ),
    );
    assert.ok(executions.length >= 3);
    for (const execution of executions) {
      assert.equal(
        execution.validation.acceptance.result,
        'accepted',
        execution.id,
      );
      assert.deepEqual(execution.validation.acceptance.classifier, {
        name: 'acme-envelope',
        plugin: 'acme-validator-plugin',
      });
      assert.equal(
        execution.validation.acceptance.classification,
        'envelope-success',
      );
    }
    assert.ok(
      executions.some(
        (execution) =>
          execution.rule === 'plugin:acme-locales' &&
          execution.probe.plugin === 'acme-validator-plugin',
      ),
    );

    const manifest = await readJson(path.join(outputDir, 'manifest.json'));
    assert.ok(
      !manifest.warnings.some(
        (warning: { code: string }) => warning.code === 'PLUGIN_FAILURES',
      ),
    );
    await assertNoSecrets(outputDir);
  } finally {
    await server.close();
  }
});

test('a recoverable plugin failure completes the run and is reported where it applies', async () => {
  const server = await startAcme();
  server.failTokens = true;
  try {
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'acme-plugin-'));
    const outputDir = await runAcme(server, workDir, 'failing', false);
    assert.equal(
      server.tokenRequests,
      1,
      'a failed acquisition is not retried',
    );
    assert.deepEqual(
      server.apiRequests,
      [],
      'no unauthenticated request is sent',
    );
    assert.deepEqual(await validateOutputPackageReferences(outputDir), []);

    const plugins = await readJson(path.join(outputDir, 'plugins.json'));
    assert.deepEqual(validateArtifact(PLUGINS_SCHEMA_PATH, plugins), []);
    const affected = plugins.diagnostics
      .map((diagnostic: { operationId: string }) => diagnostic.operationId)
      .sort();
    assert.deepEqual(affected, [
      'operation:get:/v1/customers',
      'operation:get:/v1/orders',
      'operation:get:/v1/orders/{orderId}',
    ]);
    for (const diagnostic of plugins.diagnostics) {
      assert.equal(diagnostic.code, 'PLUGIN_EXTENSION_FAILED');
      assert.deepEqual(diagnostic.extension, {
        kind: 'authentication-provider',
        name: 'acme-token',
      });
      assert.match(diagnostic.message, /token endpoint returned HTTP 500/);
      assert.ok(diagnostic.endpointReport);
    }

    const manifest = await readJson(path.join(outputDir, 'manifest.json'));
    assert.equal(manifest.run.status, 'completed-with-warnings');
    assert.deepEqual(
      manifest.warnings.find(
        (warning: { code: string }) => warning.code === 'PLUGIN_FAILURES',
      ),
      { code: 'PLUGIN_FAILURES', count: 3 },
    );

    const byOperation = await operations(outputDir);
    const orders = byOperation.get('operation:get:/v1/orders')!;
    assert.ok(orders.pendingDecisionCount >= 1);
    const report = await readJson(
      path.join(outputDir, orders.artifacts.report),
    );
    const decision = report.decisions.find(
      (entry: { id: string }) =>
        entry.id ===
        'plugin-failure-acme-validator-plugin-authentication-provider-acme-token',
    );
    assert.equal(decision.status, 'pending');
    assert.match(
      decision.question,
      /Requests for this operation were not sent/,
    );
    const decisions = await readJson(path.join(outputDir, 'decisions.json'));
    assert.ok(
      decisions.decisions.some(
        (entry: { reportId: string; operationId: string }) =>
          entry.reportId === decision.id &&
          entry.operationId === 'operation:get:/v1/orders',
      ),
    );
    const evidenceIndex = await readJson(
      path.join(outputDir, orders.artifacts.evidenceIndex),
    );
    const first = await readJson(
      path.join(
        outputDir,
        path.dirname(path.dirname(orders.artifacts.evidenceIndex)),
        evidenceIndex.executions[0].artifact,
      ),
    );
    assert.equal(first.response.skipped, true);
    assert.match(first.response.reason, /authentication failed/);
    await assertNoSecrets(outputDir);
  } finally {
    await server.close();
  }
});
