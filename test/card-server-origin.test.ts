import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const cliPath = fileURLToPath(new URL('../src/cli.js', import.meta.url));

// #189: a card on another origin is listed, its probes are blocked by the declared-server rule,
// and nothing is sent to the configured API for it.
test('a card whose origin differs from apiBaseUrl is listed but never sent', async (t) => {
  const apiRequests: string[] = [];
  let origin = '';
  const server = http.createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://fixture.invalid');
    if (url.pathname === '/docs/') {
      response.writeHead(200, { 'content-type': 'text/html' });
      response.end(`<html><body><main><h1>Endpoint list</h1>
        <div><span>GET</span><code>${origin}/api/local</code></div>
        <div><span>GET</span><code>https://elsewhere.example.test/api/remote</code></div>
        <h2>Response fields</h2>
        <table><tr><th>Path</th><th>Type</th></tr><tr><td>value</td><td>string</td></tr></table>
        </main></body></html>`);
      return;
    }
    apiRequests.push(url.pathname);
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end('{"value":"x"}');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'card-origin-'));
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
      apiBaseUrl: `${origin}/`,
      outputDir,
      maxPages: 2,
      request: { retries: 0, minIntervalMsPerHost: 0 },
    }),
  );
  await promisify(execFile)(process.execPath, [cliPath, '--config', config], {
    timeout: 60_000,
  });
  const read = async (file: string) =>
    JSON.parse(await fs.readFile(path.join(outputDir, file), 'utf8'));
  const inventory = await read('inventory.json');
  assert.deepEqual(
    inventory.operations
      .map((operation: Record<string, unknown>) => operation.operationId)
      .sort(),
    ['operation:get:/api/local', 'operation:get:/api/remote'],
  );
  const remote = inventory.operations.find(
    (operation: Record<string, any>) =>
      operation.operationId === 'operation:get:/api/remote',
  );
  const plan = await read(remote.artifacts.probePlan);
  assert.ok(plan.cases.length > 0);
  assert.ok(
    plan.cases.every(
      (testCase: Record<string, any>) =>
        testCase.safety?.code === 'server-origin-mismatch',
    ),
  );
  const discovery = await read('discovery.json');
  assert.match(JSON.stringify(discovery), /SERVER_ORIGIN_MISMATCH/);
  assert.ok(apiRequests.includes('/api/local'), apiRequests.join(', '));
  assert.ok(!apiRequests.includes('/api/remote'), apiRequests.join(', '));
});

/** Dry-runs a documentation page and returns its operation IDs. */
async function dryRunOperations(
  t: { after: (fn: () => Promise<void>) => void },
  html: string,
  apiBaseUrl?: string,
): Promise<string[]> {
  const server = http.createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/html' });
    response.end(html);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'card-identity-'));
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
      ...(apiBaseUrl ? { apiBaseUrl } : {}),
      dryRun: true,
      outputDir,
      maxPages: 1,
      sources: [
        {
          id: 'docs',
          kind: 'documentation/html',
          location: `${origin}/docs/`,
          pages: [`${origin}/docs/`],
        },
      ],
    }),
  );
  await promisify(execFile)(process.execPath, [cliPath, '--config', config], {
    timeout: 60_000,
  });
  const inventory = JSON.parse(
    await fs.readFile(path.join(outputDir, 'inventory.json'), 'utf8'),
  );
  return inventory.operations
    .map((operation: Record<string, unknown>) => String(operation.operationId))
    .sort();
}

// #189 review: a method-less URL example beside the cards is admitted only with `apiBaseUrl`, so it
// must not decide whether the cards are kept.
test('cards beside a method-less URL example are kept with or without apiBaseUrl', async (t) => {
  const html = `<html><body><main><h1>Endpoint list</h1>
    <div><span>GET</span><code>https://api.example.test/alpha</code></div>
    <div><span>HEAD</span><code>https://api.example.test/beta</code></div>
    <h2>Example</h2>
    <pre><code>https://api.example.test/example</code></pre>
    <h2>Response fields</h2>
    <table><tr><th>Path</th><th>Type</th></tr><tr><td>value</td><td>string</td></tr></table>
    </main></body></html>`;
  const expected = ['operation:get:/alpha', 'operation:head:/beta'];
  assert.deepEqual(await dryRunOperations(t, html), expected);
  assert.deepEqual(
    await dryRunOperations(t, html, 'https://api.example.test/'),
    expected,
  );
});
