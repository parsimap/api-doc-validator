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
import {
  findOperationSetConflicts,
  routeShape,
  type OperationSupport,
} from '../src/evidence/operation-sets.js';

const cliPath = fileURLToPath(new URL('../src/cli.js', import.meta.url));

const support = (
  operationId: string,
  sourceIds: string[],
): OperationSupport => ({
  operationId,
  sourceIds,
  evidenceIds: sourceIds.flatMap((id) => [`${id}:method`, `${id}:path`]),
});

test('route shapes erase placeholder names, repeated slashes and a trailing slash', () => {
  assert.deepEqual(routeShape('operation:get:/users/{userId}/'), {
    method: 'get',
    route: '/users/{}',
  });
  assert.deepEqual(routeShape('operation:get://users/{id}'), {
    method: 'get',
    route: '/users/{}',
  });
  assert.deepEqual(routeShape('operation:get:/'), {
    method: 'get',
    route: '/',
  });
});

// #188 review: absence is classified against the missing source's own normalized routes.
test('operation-set differences are classified after normalizing routes', () => {
  const conflicts = findOperationSetConflicts(
    [
      support('operation:get:/orders', ['a']),
      support('operation:get:/users', ['a', 'b']),
      support('operation:post:/users', ['a']),
      support('operation:get:/users/{id}', ['a']),
      support('operation:get:/users/{userId}', ['b']),
    ],
    ['a', 'b'],
  );
  assert.deepEqual(
    [...conflicts]
      .sort((left, right) => left.operationId.localeCompare(right.operationId))
      .map((conflict) => [
        conflict.operationId,
        conflict.kind,
        conflict.requiresReview,
        conflict.missingSourceIds,
        conflict.relatedOperationIds,
      ]),
    [
      ['operation:get:/orders', 'outside-coverage', false, ['b'], []],
      [
        'operation:get:/users/{id}',
        'spelling-difference',
        true,
        ['b'],
        ['operation:get:/users/{userId}'],
      ],
      [
        'operation:get:/users/{userId}',
        'spelling-difference',
        true,
        ['a'],
        ['operation:get:/users/{id}'],
      ],
      [
        'operation:post:/users',
        'method-difference',
        true,
        ['b'],
        ['operation:get:/users'],
      ],
    ],
  );
});

test('one operation can differ in different ways from different sources', () => {
  const conflicts = findOperationSetConflicts(
    [
      support('operation:post:/users', ['a']),
      support('operation:get:/users', ['b']),
    ],
    ['a', 'b', 'c'],
  );
  const post = conflicts.filter(
    (conflict) => conflict.operationId === 'operation:post:/users',
  );
  assert.deepEqual(
    post.map((conflict) => [conflict.kind, conflict.missingSourceIds]),
    [
      ['method-difference', ['b']],
      ['outside-coverage', ['c']],
    ],
  );
  assert.equal(new Set(post.map((conflict) => conflict.id)).size, 2);
});

// #188 review: two readable specs that document different parts of an API do not need review.
test('specs with disjoint coverage list their differences without requiring review', async (t) => {
  let origin = '';
  const spec = (route: string) =>
    JSON.stringify({
      openapi: '3.0.3',
      info: { title: route, version: '1' },
      servers: [{ url: origin }],
      paths: {
        [route]: {
          get: {
            responses: {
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
            },
          },
        },
      },
    });
  const server = http.createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://fixture.invalid');
    response.writeHead(200, { 'content-type': 'application/json' });
    if (url.pathname === '/specs/orders.json') response.end(spec('/orders'));
    else if (url.pathname === '/specs/users.json') response.end(spec('/users'));
    else response.end('{"ok":true}');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'disjoint-'));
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
      apiBaseUrl: `${origin}/`,
      outputDir,
      sources: [
        {
          id: 'orders',
          kind: 'openapi/document',
          location: `${origin}/specs/orders.json`,
        },
        {
          id: 'users',
          kind: 'openapi/document',
          location: `${origin}/specs/users.json`,
        },
      ],
      request: { retries: 0, minIntervalMsPerHost: 0 },
    }),
  );
  await promisify(execFile)(process.execPath, [cliPath, '--config', config], {
    timeout: 60_000,
  }).catch((error: { code?: number }) => {
    // A run that finds something to review still writes its artifacts.
    if (typeof error.code !== 'number') throw error;
  });
  const read = async (file: string) =>
    JSON.parse(await fs.readFile(path.join(outputDir, file), 'utf8'));
  const conflicts = await read('source-conflicts.json');
  assert.deepEqual(
    conflicts.operationSetConflicts
      .map(
        (conflict: Record<string, unknown>) =>
          `${String(conflict.operationId)} ${String(conflict.kind)} ${String(conflict.requiresReview)}`,
      )
      .sort(),
    [
      'operation:get:/orders outside-coverage false',
      'operation:get:/users outside-coverage false',
    ],
  );
  const readiness = await read('release-readiness.json');
  for (const operation of readiness.operations) {
    const gate = operation.gates.find(
      (candidate: Record<string, unknown>) =>
        candidate.id === 'source-conflicts',
    );
    assert.equal(gate?.outcome, 'pass', JSON.stringify(gate));
  }
});

// #188 review: declared coverage separates in-scope absence from out-of-scope differences.
test('declared coverage makes an in-scope absence a difference that needs review', () => {
  const operations = [
    support('operation:get:/orders/{id}', ['orders-spec']),
    support('operation:get:/users/{id}', ['users-spec']),
  ];
  const kinds = (coverage: Map<string, string[]>) =>
    findOperationSetConflicts(
      operations,
      ['orders-spec', 'users-spec'],
      coverage,
    ).map((conflict) => [
      conflict.operationId,
      conflict.kind,
      conflict.requiresReview,
    ]);
  // Without declarations, each spec covers the routes it documents.
  assert.deepEqual(kinds(new Map()), [
    ['operation:get:/orders/{id}', 'outside-coverage', false],
    ['operation:get:/users/{id}', 'outside-coverage', false],
  ]);
  // users-spec declares that it covers every route, so it should have had /orders/{id}.
  assert.deepEqual(kinds(new Map([['users-spec', ['/*']]])), [
    ['operation:get:/orders/{id}', 'missing-in-coverage', true],
    ['operation:get:/users/{id}', 'outside-coverage', false],
  ]);
  // A declaration that names only its own part of the API keeps the other part out of scope;
  // placeholder names in a pattern do not matter.
  assert.deepEqual(
    kinds(
      new Map([
        ['users-spec', ['/users/{userId}']],
        ['orders-spec', ['/orders/*']],
      ]),
    ),
    [
      ['operation:get:/orders/{id}', 'outside-coverage', false],
      ['operation:get:/users/{id}', 'outside-coverage', false],
    ],
  );
});
