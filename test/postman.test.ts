import test from 'node:test';
import assert from 'node:assert/strict';
import {
  matchPostman,
  normalizeOperationPath,
  operationIdentity,
  postmanCollectionIssues,
} from '../src/postman.js';

test('normalizes Postman and documentation operation identity independent of host/query/trailing slash', () => {
  assert.equal(
    normalizeOperationPath('https://api.example.test/catalog/item?x=1'),
    '/catalog/item',
  );
  assert.equal(
    normalizeOperationPath('{{baseUrl}}/catalog/item/'),
    '/catalog/item',
  );
  assert.equal(operationIdentity('get', '/catalog/item/'), 'GET /catalog/item');
  const postman = {
    requests: [
      {
        method: 'GET',
        path: '/catalog/item',
        operationIdentity: 'GET /catalog/item',
      },
    ],
  };
  assert.equal(
    matchPostman({ method: 'GET', path: '/catalog/item/' }, postman).length,
    1,
  );
});

test('normalizes unresolved Postman variable hosts without treating them as path segments', () => {
  assert.equal(
    normalizeOperationPath('https://{{baseUrl}}/catalog/item?x=1'),
    '/catalog/item',
  );
  assert.equal(
    normalizeOperationPath('{{baseUrl}}/catalog/item'),
    '/catalog/item',
  );
  const postman = {
    requests: [
      {
        method: 'GET',
        path: normalizeOperationPath('https://{{baseUrl}}/catalog/item'),
        operationIdentity: operationIdentity(
          'GET',
          'https://{{baseUrl}}/catalog/item',
        ),
      },
    ],
  };
  assert.equal(
    matchPostman({ method: 'GET', path: '/catalog/item' }, postman).length,
    1,
  );
});

test('treats unresolved Postman path variables as one-segment wildcards', () => {
  assert.equal(
    normalizeOperationPath('{{base-url}}/{{catalog}}/item'),
    '/{catalog}/item',
  );
  assert.equal(
    normalizeOperationPath('{{base-url}}/{{ catalog }}/item'),
    '/{catalog}/item',
  );
  assert.equal(operationIdentity('GET', '/{catalog}/item'), 'GET /{}/item');
  const postman = {
    requests: [
      {
        method: 'GET',
        path: '/{catalog}/item',
        operationIdentity: 'GET /{}/item',
      },
    ],
  };
  assert.equal(
    matchPostman({ method: 'GET', path: '/catalog/item' }, postman).length,
    1,
  );
  assert.equal(
    matchPostman({ method: 'POST', path: '/catalog/item' }, postman).length,
    0,
  );
  assert.equal(
    matchPostman({ method: 'GET', path: '/catalog/item/extra' }, postman)
      .length,
    0,
  );
});

test('matches a concrete Postman path to a documented operation template', () => {
  const postman = {
    requests: [{ method: 'GET', path: '/assets/image/2/logo/dark' }],
  };
  assert.equal(
    matchPostman(
      { method: 'GET', path: '/assets/{kind}/{version}/{name}/{variant}' },
      postman,
    ).length,
    1,
  );
});

test('uses explicit Postman Values descriptions as supporting enum evidence', async () => {
  const { loadPostmanCollection, summarizePostmanParameterValues } =
    await import('../src/postman.js');
  const { mkdtemp, writeFile, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = await mkdtemp(join(tmpdir(), 'postman-values-'));
  const file = join(dir, 'collection.json');
  try {
    await writeFile(
      file,
      JSON.stringify({
        info: { name: 'x' },
        item: [
          {
            name: 'Item',
            request: {
              method: 'GET',
              url: {
                raw: '{{base-url}}/{{catalog}}/item?format=json',
                host: ['{{base-url}}'],
                path: ['{{catalog}}', 'item'],
                query: [
                  {
                    key: 'format',
                    value: 'json',
                    description:
                      '(option) Values: json (default), csv, xml, yaml, text',
                  },
                ],
              },
            },
          },
        ],
      }),
    );
    const collection = await loadPostmanCollection(file);
    const matches = matchPostman(
      { method: 'GET', path: '/catalog/item' },
      collection,
    );
    assert.equal(matches.length, 1);
    const values = summarizePostmanParameterValues(matches);
    assert.deepEqual(values.format, ['json', 'csv', 'xml', 'yaml', 'text']);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('reports each malformed collection field the parser reads instead of crashing on it', () => {
  assert.deepEqual(postmanCollectionIssues(null), [
    'the collection must be a JSON object',
  ]);
  assert.deepEqual(postmanCollectionIssues([]), [
    'the collection must be a JSON object',
  ]);
  assert.deepEqual(
    postmanCollectionIssues({ variable: { key: 'v' }, item: {} }),
    ['variable must be an array', 'item must be an array'],
  );
  assert.deepEqual(
    postmanCollectionIssues({
      item: [
        'not an item',
        { name: 'folder', item: [{ request: { url: 7, header: 'h' } }] },
        { request: { url: { raw: 'https://api.example.test/x', query: {} } } },
      ],
    }),
    [
      'item[0] must be an object',
      'item[1].item[0].request.url must be a string or an object',
      'item[1].item[0].request.header must be an array',
      'item[2].request.url.query must be an array',
    ],
  );
  assert.deepEqual(
    postmanCollectionIssues({
      info: { name: 'Fixture' },
      variable: [],
      item: [
        {
          request: {
            method: 'GET',
            url: 'https://api.example.test/x',
            header: [],
          },
        },
      ],
    }),
    [],
  );
});

test('replaces credentials saved at configured or credential-named locations and reports them', async () => {
  const { loadPostmanCollection, summarizePostmanParameterValues } =
    await import('../src/postman.js');
  const { mkdtemp, writeFile, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = await mkdtemp(join(tmpdir(), 'postman-credentials-'));
  try {
    const file = join(dir, 'collection.json');
    await writeFile(
      file,
      JSON.stringify({
        item: [
          {
            name: 'Items',
            request: {
              method: 'GET',
              header: [
                { key: 'Authorization', value: 'Bearer header-token' },
                { key: 'Accept', value: 'application/json' },
              ],
              url: {
                raw: 'https://api.test/items?appId=saved-app&api_key=saved-key&limit=5&secret={{secret}}',
                path: ['items'],
                query: [
                  { key: 'appId', value: 'saved-app' },
                  { key: 'api_key', value: 'saved-key' },
                  { key: 'limit', value: '5', description: 'Values: 5, 10' },
                  { key: 'secret', value: '{{secret}}' },
                ],
              },
            },
          },
        ],
      }),
    );

    const collection = await loadPostmanCollection(file, {
      query: ['appid'],
      headers: [],
    });
    const [request] = collection.requests;
    assert.deepEqual(
      request.parameters?.map((parameter) => [
        parameter.name,
        parameter.example,
      ]),
      [
        ['appId', '{{credential}}'],
        ['api_key', '{{credential}}'],
        ['limit', '5'],
        ['secret', '{{credential}}'],
      ],
    );
    assert.equal(
      request.rawUrl,
      'https://api.test/items?appId={{credential}}&api_key={{credential}}&limit=5&secret={{credential}}',
    );
    assert.deepEqual(
      request.headers?.map((header) => header.value),
      ['{{credential}}', 'application/json'],
    );
    // Placeholders are not secrets; the bearer token is recorded with and without its scheme.
    assert.deepEqual([...(collection.credentialLiterals ?? [])].sort(), [
      'Bearer header-token',
      'header-token',
      'saved-app',
      'saved-key',
    ]);
    assert.deepEqual(summarizePostmanParameterValues([request]), {
      appId: [],
      api_key: [],
      limit: ['5', '10'],
      secret: [],
    });

    const unconfigured = await loadPostmanCollection(file);
    assert.equal(
      unconfigured.requests[0].parameters?.[0]?.example,
      'saved-app',
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
