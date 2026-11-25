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

// #179: a declared literal route and the configured base path are literal; a concrete request
// path that nothing declares stays blocked, and configured patterns add concrete segments.
test('declared routes and the configured base path are literal for the concrete-path rule', async (t) => {
  const received: string[] = [];
  const server = http.createServer((request, response) => {
    received.push(
      `${request.method} ${new URL(request.url ?? '/', 'http://x').pathname}`,
    );
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ ok: true }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'concrete-path-'));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(dir, { recursive: true, force: true });
  });
  const ok = {
    responses: {
      '200': {
        description: 'ok',
        content: {
          'application/json': {
            schema: { type: 'object', properties: { ok: { type: 'boolean' } } },
          },
        },
      },
    },
  };
  const specification = path.join(dir, 'openapi.json');
  await fs.writeFile(
    specification,
    JSON.stringify({
      openapi: '3.0.3',
      info: { title: 'Status', version: '1' },
      servers: [{ url: origin }],
      paths: {
        '/status/404': { get: ok },
        '/status/health': { get: ok },
        // Declared, but the configured prefixed-ID pattern still makes it concrete.
        '/declared/acct_1Nv0FGQ9RKHgCVdK': { get: ok },
      },
    }),
  );
  const request = (segments: string[]) => ({
    method: 'GET',
    url: {
      raw: `${origin}/${segments.join('/')}?verbose=1`,
      path: segments,
      query: [{ key: 'verbose', value: '1' }],
    },
  });
  const collection = path.join(dir, 'collection.json');
  await fs.writeFile(
    collection,
    JSON.stringify({
      info: {
        name: 'Fixture',
        schema:
          'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
      },
      item: [
        { name: 'Versioned', request: request(['2', 'tweets']) },
        { name: 'Undeclared', request: request(['status', '500']) },
        {
          name: 'Account',
          request: request(['accounts', 'acct_1Nv0FGQ9RKHgCVdK']),
        },
      ],
    }),
  );
  const outputDir = path.join(dir, 'out');
  const config = path.join(dir, 'config.json');
  await fs.writeFile(
    config,
    JSON.stringify({
      apiBaseUrl: `${origin}/2/`,
      outputDir,
      sources: [
        { id: 'spec', kind: 'openapi/document', location: specification },
        { id: 'collection', kind: 'collection/postman', location: collection },
      ],
      planning: { concretePathSegmentPatterns: ['^acct_[A-Za-z0-9]{8,}$'] },
      probe: { maxGeneratedPerEndpoint: 0 },
      request: { retries: 0, minIntervalMsPerHost: 0 },
    }),
  );
  await promisify(execFile)(process.execPath, [cliPath, '--config', config], {
    timeout: 60_000,
  });
  const inventory = JSON.parse(
    await fs.readFile(path.join(outputDir, 'inventory.json'), 'utf8'),
  );
  const blocks = Object.fromEntries(
    inventory.operations.map((operation: Record<string, any>) => [
      operation.operationId,
      operation.planningBlock?.code ?? null,
    ]),
  );
  assert.deepEqual(blocks, {
    'operation:get:/2/tweets': null,
    'operation:get:/accounts/acct_1Nv0FGQ9RKHgCVdK': 'CONCRETE_PATH',
    'operation:get:/declared/acct_1Nv0FGQ9RKHgCVdK': 'CONCRETE_PATH',
    'operation:get:/status/404': null,
    'operation:get:/status/500': 'CONCRETE_PATH',
    'operation:get:/status/health': null,
  });
  assert.ok(received.includes('GET /status/404'), received.join(', '));
  assert.ok(!received.includes('GET /status/500'), received.join(', '));
  assert.ok(
    !received.includes('GET /declared/acct_1Nv0FGQ9RKHgCVdK'),
    received.join(', '),
  );
});
