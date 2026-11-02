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
import type { JsonValue } from '../src/types.js';

const nested = {
  type: 'object',
  properties: {
    result: { type: 'object', properties: { status: { type: 'string' } } },
  },
};
const plain = { type: 'object', properties: { id: { type: 'integer' } } };
const cases = [
  {
    name: 'plain',
    schema: plain,
    body: { id: 1 },
    expected: 'http-success-no-application-status',
  },
  {
    name: 'nested',
    schema: nested,
    body: { result: { status: 'OK' } },
    expected: 'known-success',
  },
  {
    name: 'missing',
    schema: nested,
    body: { id: 1 },
    expected: 'status-unresolved',
  },
  {
    name: 'example',
    schema: { type: 'object' },
    example: { result: { status: 'OK' } },
    body: { result: { status: 'ERROR' } },
    expected: 'known-failure',
  },
  {
    name: 'top',
    schema: { type: 'object', properties: { status: { type: 'string' } } },
    body: { status: 'ERROR' },
    expected: 'known-failure',
  },
] as const;

test('global status paths apply only to endpoints with matching documented fields or examples', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'status-path-scope-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const server = http.createServer((request, response) => {
    const entry = cases.find((entry) => '/' + entry.name === request.url);
    response.writeHead(entry ? 200 : 404, {
      'content-type': 'application/json',
    });
    response.end(JSON.stringify(entry?.body ?? {}));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  const specification = path.join(dir, 'openapi.json');
  const paths = Object.fromEntries(
    cases.map((entry) => [
      '/' + entry.name,
      {
        get: {
          responses: {
            '200': {
              description: 'ok',
              content: {
                'application/json': {
                  schema: entry.schema,
                  ...('example' in entry ? { example: entry.example } : {}),
                },
              },
            },
          },
        },
      },
    ]),
  );
  await fs.writeFile(
    specification,
    JSON.stringify({
      openapi: '3.0.3',
      info: { title: 'Scope', version: '1' },
      servers: [{ url: origin }],
      paths,
    }),
  );
  const outputDir = path.join(dir, 'output');
  const config = path.join(dir, 'config.json');
  await fs.writeFile(
    config,
    JSON.stringify({
      apiBaseUrl: origin,
      outputDir,
      sources: [
        { id: 'api', kind: 'openapi/document', location: specification },
      ],
      acceptance: {
        applicationStatus: {
          fieldPaths: ['$.result.status'],
          successValues: ['OK'],
          failureValues: ['ERROR'],
        },
      },
      probe: { maxGeneratedPerEndpoint: 1 },
      request: { retries: 0, minIntervalMsPerHost: 0 },
    }),
  );
  await promisify(execFile)(
    process.execPath,
    [
      fileURLToPath(new URL('../src/cli.js', import.meta.url)),
      '--config',
      config,
    ],
    { timeout: 30000 },
  );
  for (const entry of cases) {
    const evidenceDir = path.join(
      outputDir,
      'endpoints',
      'get-' + entry.name,
      'evidence',
    );
    const files = (await fs.readdir(evidenceDir)).filter((file) =>
      file.endsWith('.json'),
    );
    assert.ok(files.length > 0);
    const evidence = await Promise.all(
      files.map(
        async (file) =>
          JSON.parse(
            await fs.readFile(path.join(evidenceDir, file), 'utf8'),
          ) as JsonValue,
      ),
    );
    assert.ok(
      JSON.stringify(evidence).includes(entry.expected),
      entry.name + ' should classify as ' + entry.expected,
    );
  }
});
