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

// #188: a reference source that could not be read, or that the run leaves out, is not evidence that
// an operation is missing from it.
test('unavailable or excluded reference sources make membership unknown rather than absent', async (t) => {
  let referenceStatus = 200;
  let origin = '';
  const spec = () =>
    JSON.stringify({
      openapi: '3.0.3',
      info: { title: 'Existing', version: '1' },
      servers: [{ url: origin }],
      paths: {
        '/existing': {
          get: {
            parameters: [
              {
                name: 'q',
                in: 'query',
                schema: { type: 'string' },
                example: 'x',
              },
            ],
            responses: { '200': { description: 'ok' } },
          },
        },
      },
    });
  const apiRequests: string[] = [];
  const server = http.createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://fixture.invalid');
    if (url.pathname === '/specs/reference.json') {
      response.writeHead(referenceStatus, {
        'content-type': 'application/json',
      });
      response.end(referenceStatus === 200 ? spec() : '{}');
      return;
    }
    if (url.pathname === '/specs/observed.json') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(spec());
      return;
    }
    apiRequests.push(url.pathname);
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end('{}');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'unexamined-'));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(dir, { recursive: true, force: true });
  });
  const run = async (name: string, args: string[] = []) => {
    const outputDir = path.join(dir, name);
    const config = path.join(dir, `${name}.json`);
    await fs.writeFile(
      config,
      JSON.stringify({
        apiBaseUrl: `${origin}/`,
        outputDir,
        sources: [
          {
            id: 'reference',
            kind: 'openapi/document',
            location: `${origin}/specs/reference.json`,
          },
          {
            id: 'observed',
            kind: 'openapi/document',
            location: `${origin}/specs/observed.json`,
          },
        ],
        reconciliation: {
          operationExistence: [
            {
              id: 'reference',
              referenceSources: ['reference'],
              outsideReferenceSources: 'do-not-plan',
            },
          ],
        },
        probe: { maxGeneratedPerEndpoint: 0 },
        request: { retries: 0, minIntervalMsPerHost: 0 },
      }),
    );
    apiRequests.length = 0;
    await promisify(execFile)(
      process.execPath,
      [cliPath, '--config', config, ...args],
      { timeout: 60_000 },
    ).catch((): undefined => undefined);
    const read = async (file: string) =>
      JSON.parse(await fs.readFile(path.join(outputDir, file), 'utf8'));
    const inventory = await read('inventory.json');
    const operation = inventory.operations.find(
      (entry: Record<string, unknown>) =>
        entry.operationId === 'operation:get:/existing',
    );
    const conflicts = await read('source-conflicts.json');
    return {
      operation,
      operationSetConflicts: conflicts.operationSetConflicts,
      requests: [...apiRequests],
    };
  };

  const both = await run('both');
  assert.equal(both.operation.planningBlock, undefined);
  assert.equal(
    both.operation.operationExistencePolicy.membership,
    'inside-reference-set',
  );
  assert.deepEqual(both.requests, ['/existing']);

  referenceStatus = 404;
  const unavailable = await run('unavailable');
  assert.equal(
    unavailable.operation.operationExistencePolicy.membership,
    'membership-unknown',
  );
  assert.deepEqual(
    unavailable.operation.operationExistencePolicy.unexaminedReferenceSourceIds,
    ['reference'],
  );
  assert.equal(
    unavailable.operation.planningBlock?.code,
    'REFERENCE_SOURCES_UNEXAMINED',
  );
  assert.deepEqual(unavailable.operationSetConflicts, []);
  assert.deepEqual(unavailable.requests, []);

  referenceStatus = 200;
  const excluded = await run('excluded', ['--source', 'observed']);
  assert.equal(
    excluded.operation.operationExistencePolicy.membership,
    'membership-unknown',
  );
  assert.equal(
    excluded.operation.planningBlock?.code,
    'REFERENCE_SOURCES_UNEXAMINED',
  );
  assert.deepEqual(excluded.requests, []);
});
