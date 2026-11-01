import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { loadPostmanCollection, matchPostman } from '../src/postman.js';

async function loadFixture(t: test.TestContext, value: unknown) {
  const directory = await fs.mkdtemp(
    path.join(os.tmpdir(), 'postman-normalization-'),
  );
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'collection.json');
  await fs.writeFile(file, JSON.stringify(value));
  return loadPostmanCollection(file);
}

test('Postman normalization retains nested request context and substitutes structured values', async (t) => {
  const collection = await loadFixture(t, {
    info: { name: 'Catalog' },
    variable: [
      { key: 'host', value: 'api.example.test' },
      { key: 'version', value: 'v1' },
      { key: 'token', value: 'abc123' },
    ],
    item: [
      {
        name: 'Catalog folder',
        item: [
          {
            name: 'Items folder',
            item: [
              {
                name: 'Create item',
                request: {
                  description: 'Creates an item.',
                  method: 'POST',
                  url: {
                    protocol: 'https',
                    host: ['{{host}}'],
                    path: ['{{version}}', 'items'],
                    query: [
                      { key: 'tag', value: 'first' },
                      { key: 'tag', value: 'second' },
                      { key: 'future', value: '{{missing}}' },
                      { key: 'disabled', value: 'ignored', disabled: true },
                    ],
                  },
                  header: [
                    {
                      key: 'Authorization',
                      value: 'Bearer {{token}}',
                      description: 'Runtime credential.',
                    },
                    { key: 'X-Disabled', value: 'ignored', disabled: true },
                  ],
                  body: { mode: 'raw', raw: '{"name":"sample"}' },
                },
              },
            ],
          },
        ],
      },
    ],
  });
  const request = collection?.requests[0];

  assert.equal(collection?.name, 'Catalog');
  assert.equal(request?.name, 'Create item');
  assert.deepEqual(request?.folderPath, ['Catalog folder', 'Items folder']);
  assert.equal(request?.description, 'Creates an item.');
  assert.equal(
    request?.rawUrl,
    'https://api.example.test/v1/items?tag=first&tag=second&future=%7B%7Bmissing%7D%7D',
  );
  assert.equal(request?.path, '/v1/items');
  assert.deepEqual(
    request?.parameters?.map(({ name, example }) => ({ name, example })),
    [
      { name: 'tag', example: 'first' },
      { name: 'future', example: '{{missing}}' },
    ],
  );
  // A saved credential is never request evidence; loading reports it for redaction instead.
  assert.deepEqual(request?.headers, [
    {
      name: 'Authorization',
      value: '{{credential}}',
      description: 'Runtime credential.',
    },
  ]);
  assert.deepEqual(collection?.credentialLiterals, ['Bearer abc123', 'abc123']);
  assert.deepEqual(request?.body, { mode: 'raw', raw: '{"name":"sample"}' });
});

test('structured query values deterministically outrank duplicate raw query values', async (t) => {
  const collection = await loadFixture(t, {
    item: [
      {
        name: 'Items',
        request: {
          method: 'GET',
          url: {
            raw: 'https://api.example.test/v1/items?q=raw&q=second&bad=%E0%A4%A',
            query: [{ key: 'q', value: 'structured' }],
          },
        },
      },
    ],
  });
  const parameters = collection?.requests[0].parameters ?? [];

  assert.deepEqual(
    parameters.map(({ name, example }) => ({ name, example })),
    [
      { name: 'q', example: 'structured' },
      { name: 'bad', example: '%E0%A4%A' },
    ],
  );
});

test('empty and minimally valid Postman collections normalize stably', async (t) => {
  const empty = await loadFixture(t, {});
  const minimal = await loadFixture(t, {
    info: { name: 'Minimal' },
    item: [{ name: 'Ping', request: { url: 'https://api.example.test/ping' } }],
  });

  assert.equal(empty?.name, 'Postman collection');
  assert.deepEqual(empty?.requests, []);
  assert.deepEqual(
    minimal?.requests.map((request) => ({
      name: request.name,
      method: request.method,
      path: request.path,
    })),
    [{ name: 'Ping', method: 'GET', path: '/ping' }],
  );
  assert.equal(
    matchPostman({ method: 'GET', path: '/ping' }, minimal).length,
    1,
  );
  assert.equal(
    matchPostman({ method: 'POST', path: '/ping' }, minimal).length,
    0,
  );
});
