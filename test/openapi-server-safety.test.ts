import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);
const cliPath = fileURLToPath(new URL('../src/cli.js', import.meta.url));

test('blocks OpenAPI operations whose effective server is outside apiBaseUrl', async (t) => {
  const requests: string[] = [];
  const server = http.createServer((request, response) => {
    requests.push(request.url ?? '/');
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end('{"ok":true}');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const dir = await fs.mkdtemp(
    path.join(os.tmpdir(), 'openapi-server-safety-'),
  );
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const specification = path.join(dir, 'openapi.json');
  const outputDir = path.join(dir, 'output');
  const config = path.join(dir, 'config.json');
  const response = {
    '200': {
      description: 'ok',
      content: {
        'application/json': {
          schema: {
            type: 'object',
            properties: { ok: { type: 'boolean' } },
          },
        },
      },
    },
  };
  await fs.writeFile(
    specification,
    JSON.stringify({
      openapi: '3.0.3',
      info: { title: 'server safety', version: '1' },
      servers: [{ url: origin }],
      paths: {
        '/main': { get: { responses: response } },
        '/fallback': {
          get: {
            servers: [
              { url: 'https://tablebase.example.test' },
              { url: origin },
            ],
            responses: response,
          },
        },
        '/lookup': {
          get: {
            servers: [{ url: 'https://tablebase.example.test' }],
            responses: response,
          },
        },
      },
    }),
  );
  await fs.writeFile(
    config,
    JSON.stringify({
      apiBaseUrl: `${origin}/`,
      outputDir,
      request: { retries: 0, concurrency: 1, minIntervalMsPerHost: 0 },
      sources: [
        { id: 'spec', kind: 'openapi/document', location: specification },
      ],
    }),
  );

  await execFileAsync(process.execPath, [cliPath, '--config', config], {
    timeout: 60_000,
  });

  assert.deepEqual(new Set(requests), new Set(['/main', '/fallback']));
  const discovery = JSON.parse(
    await fs.readFile(path.join(outputDir, 'discovery.json'), 'utf8'),
  );
  const mismatchDiagnostics = discovery.specifications[0].diagnostics.filter(
    (diagnostic: { code: string; operationId?: string }) =>
      diagnostic.code === 'SERVER_ORIGIN_MISMATCH' &&
      diagnostic.operationId === 'operation:get:/lookup',
  );
  assert.equal(mismatchDiagnostics.length, 1);
  assert.equal(
    discovery.specifications[0].diagnostics.some(
      (diagnostic: { code: string; operationId?: string }) =>
        diagnostic.code === 'SERVER_ORIGIN_MISMATCH' &&
        diagnostic.operationId === 'operation:get:/fallback',
    ),
    false,
  );
  const plan = JSON.parse(
    await fs.readFile(
      path.join(outputDir, 'endpoints', 'get-lookup', 'probe-plan.json'),
      'utf8',
    ),
  );
  assert.equal(plan.cases[0].safety.code, 'server-origin-mismatch');
  assert.deepEqual(plan.counts, { planned: 1, executable: 0, blocked: 1 });
  const findings = JSON.parse(
    await fs.readFile(path.join(outputDir, 'findings.json'), 'utf8'),
  ).findings;
  assert.equal(
    findings.some(
      (finding: { operationId?: string; code?: string }) =>
        finding.operationId === 'operation:get:/lookup' &&
        ['path-method-unreachable', 'published-example-failed'].includes(
          finding.code ?? '',
        ),
    ),
    false,
  );
});
