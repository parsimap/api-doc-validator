import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractSpecification } from '../src/openapi/acquire.js';
import type { TextFetcher } from '../src/openapi/references.js';
import { createDefaultProviderRegistry } from '../src/sources/default-registry.js';
import type { ExtractionResult } from '../src/evidence/model.js';
import type { DocumentationContract } from '../src/types.js';

const fixtures = fileURLToPath(
  new URL('../../test/fixtures/openapi/', import.meta.url),
);
const capturedAt = '2026-10-25T10:00:00.000Z';
const noNetwork: TextFetcher = async (url) => ({
  ok: false,
  status: 0,
  finalUrl: url,
  error: 'network disabled in tests',
});

async function extract(file: string, settings = {}): Promise<ExtractionResult> {
  return extractSpecification(
    {
      location: path.join(fixtures, file),
      locator: `fixtures/${file}`,
      settings,
    },
    createDefaultProviderRegistry(),
    noNetwork,
    capturedAt,
  );
}

function contract(result: ExtractionResult, id: string): DocumentationContract {
  const candidate = result.operationCandidates.find((entry) => entry.id === id);
  assert.ok(
    candidate,
    `missing ${id}; found ${result.operationCandidates.map((entry) => entry.id).join(', ')}`,
  );
  return candidate.contract;
}

for (const file of ['catalog-3.0.yaml', 'catalog-3.1.json']) {
  test(`maps operations, parameters, bodies, responses, and security from ${file}`, async () => {
    const result = await extract(file);
    assert.equal(result.source.kind, 'openapi/document');
    assert.equal(result.source.provider.name, 'openapi-document');
    assert.deepEqual(
      result.operationCandidates.map((candidate) => candidate.id).sort(),
      [
        'operation:get:/v1/items',
        'operation:get:/v1/items/{itemId}',
        'operation:get:/v1/items/{itemId}/image',
        'operation:post:/v1/items',
      ],
    );
    assert.ok(
      !result.diagnostics.some(
        (diagnostic) => diagnostic.code === 'OPENAPI_SCHEMA_VIOLATION',
      ),
    );

    const list = contract(result, 'operation:get:/v1/items');
    assert.equal(list.service, 'List items');
    assert.deepEqual(list.operationMetadata, {
      operationId: 'listItems',
      summary: 'List items',
      description: 'Returns catalog items.',
      tags: ['items'],
    });
    assert.deepEqual(list.servers, ['https://eu.api.example.test/v1']);
    const parameter = (name: string) =>
      list.parameters?.find((entry) => entry.name === name);
    assert.deepEqual(
      [
        parameter('X-Trace-Id')?.location,
        parameter('X-Trace-Id')?.format,
        parameter('X-Trace-Id')?.required,
      ],
      ['header', 'uuid', false],
    );
    const limit = parameter('limit');
    assert.deepEqual(
      [
        limit?.location,
        limit?.type,
        limit?.format,
        limit?.min,
        limit?.max,
        limit?.default,
        limit?.example,
      ],
      ['query', 'integer', 'int32', 1, 100, 20, 10],
    );
    assert.deepEqual(parameter('sort')?.allowedValues, ['name', 'created']);
    assert.equal(parameter('cursor')?.nullable, true);
    assert.equal(parameter('cursor')?.type, 'string');
    assert.equal(parameter('session')?.location, 'cookie');
    assert.deepEqual(
      list.documentedResponses?.map((response) => [
        response.status,
        response.content.map((entry) => entry.mediaType),
      ]),
      [
        ['200', ['application/json', 'text/csv']],
        ['400', ['application/problem+json']],
      ],
    );
    assert.deepEqual(
      list.documentedResponseFields?.map((field) => [
        field.path,
        field.type,
        field.required,
        field.nullable ?? false,
      ]),
      [
        ['items', 'array', true, false],
        ['items[].id', 'integer', true, false],
        ['items[].name', 'string', true, false],
        ['items[].status', 'string', false, false],
        ['items[].note', 'string', false, true],
        ['next', 'string', false, true],
      ],
    );
    assert.deepEqual(
      list.documentedResponseFields?.find(
        (field) => field.path === 'items[].status',
      )?.allowedValues,
      ['active', 'retired'],
    );
    assert.deepEqual(list.sampleResponses?.[0].value, {
      items: [{ id: 1, name: 'Lamp', status: 'active' }],
      next: null,
    });
    assert.equal(list.sourceCompleteness?.responses?.status, 'complete');
    assert.deepEqual(list.security, [
      [
        {
          scheme: 'apiKey',
          type: 'apiKey',
          in: 'query',
          name: 'key',
          scopes: [],
        },
      ],
    ]);

    const create = contract(result, 'operation:post:/v1/items');
    assert.equal(create.requestBody?.required, true);
    assert.deepEqual(
      create.requestBody?.content.map((entry) => entry.mediaType),
      [
        'application/json',
        'application/x-www-form-urlencoded',
        'multipart/form-data',
        'text/plain',
      ],
    );
    assert.equal(
      (
        create.requestBody?.content[0]?.schema as
          Record<string, unknown> | undefined
      )?.['x-source-ref'],
      '#/components/schemas/NewItem',
    );
    assert.deepEqual(
      create.security?.map((set) =>
        set.map((requirement) => requirement.scheme),
      ),
      [['bearer'], ['apiKey']],
    );
    assert.equal(create.security?.[0][0].httpScheme, 'bearer');
    assert.deepEqual(
      create.documentedResponses?.map((response) => response.status),
      ['201', '4XX'],
    );

    const item = contract(result, 'operation:get:/v1/items/{itemId}');
    assert.equal(item.operationMetadata?.deprecated, true);
    assert.deepEqual(
      item.security,
      [],
      'an empty security list declares anonymous access',
    );
    assert.deepEqual(
      item.parameters?.map((entry) => [
        entry.name,
        entry.location,
        entry.required,
        entry.format,
      ]),
      [['itemId', 'path', true, 'int64']],
    );
    assert.deepEqual(
      item.documentedResponses?.map((response) => response.status),
      ['200', 'default'],
    );

    const image = contract(result, 'operation:get:/v1/items/{itemId}/image');
    assert.deepEqual(image.documentedResponse, {
      kind: 'binary',
      mediaTypes: ['image/png'],
      evidence: image.documentedResponse?.evidence,
    });

    // Evidence points into the specification and keeps reference provenance.
    const trace = result.evidence.find(
      (entry) =>
        entry.subject.id ===
        'operation:get:/v1/items#parameter:header:X-Trace-Id:format',
    );
    assert.equal(trace?.source.pointer, '#/paths/~1items/parameters/0');
    assert.deepEqual(trace?.metadata, {
      'openapi:refs': ['#/components/parameters/TraceId'],
    });
    assert.ok(
      result.evidence.every(
        (entry) =>
          entry.modality === 'declared' &&
          entry.source.pointer?.startsWith('#/'),
      ),
    );
    assert.ok(
      result.evidence.some(
        (entry) => entry.subject.kind === 'operation-security',
      ),
    );
    assert.ok(
      result.evidence.some(
        (entry) =>
          entry.subject.id ===
          'operation:post:/v1/items#request-body:multipart/form-data:schema',
      ),
    );
  });
}

test('OpenAPI 3.1 webhooks are diagnosed rather than validated', async () => {
  const result = await extract('catalog-3.1.json');
  assert.ok(
    result.diagnostics.some(
      (diagnostic) =>
        diagnostic.code === 'OPENAPI_UNSUPPORTED_FEATURE' &&
        diagnostic.details?.pointer === '/webhooks',
    ),
  );
});

test('path prefixes follow servers unless configured otherwise', async () => {
  assert.ok(
    (
      await extract('catalog-3.0.yaml', { pathPrefix: 'none' })
    ).operationCandidates.some(
      (candidate) => candidate.id === 'operation:get:/items',
    ),
  );
  assert.ok(
    (
      await extract('catalog-3.0.yaml', { pathPrefix: '/api' })
    ).operationCandidates.some(
      (candidate) => candidate.id === 'operation:get:/api/items',
    ),
  );
});

test('each operation takes the base path of its effective servers', async (t) => {
  const directory = await fs.mkdtemp(
    path.join(os.tmpdir(), 'openapi-server-scopes-'),
  );
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const location = path.join(directory, 'spec.json');
  const responses = { 200: { description: 'OK' } };
  await fs.writeFile(
    location,
    JSON.stringify({
      openapi: '3.0.3',
      info: { title: 'Scopes', version: '1' },
      servers: [{ url: 'https://api.example.test/v1' }],
      paths: {
        '/root': { get: { responses } },
        '/widgets': {
          servers: [{ url: 'https://api.example.test/v2' }],
          get: { responses },
          post: {
            servers: [{ url: 'https://api.example.test/v3' }],
            responses,
          },
        },
        '/split': {
          servers: [
            { url: 'https://api.example.test/a' },
            { url: 'https://api.example.test/b' },
          ],
          get: { responses },
          put: { responses },
        },
      },
    }),
  );
  const run = (settings = {}) =>
    extractSpecification(
      { location, locator: 'spec.json', settings },
      createDefaultProviderRegistry(),
      noNetwork,
      capturedAt,
    );

  const result = await run();
  assert.deepEqual(
    result.operationCandidates.map((candidate) => candidate.id).sort(),
    [
      'operation:get:/split',
      'operation:get:/v1/root',
      'operation:get:/v2/widgets',
      'operation:post:/v3/widgets',
      'operation:put:/split',
    ],
  );
  assert.deepEqual(contract(result, 'operation:post:/v3/widgets').servers, [
    'https://api.example.test/v3',
  ]);
  const ambiguous = result.diagnostics.filter(
    (diagnostic) => diagnostic.code === 'OPENAPI_AMBIGUOUS_SERVER_PATH',
  );
  assert.deepEqual(
    ambiguous.map((diagnostic) => diagnostic.details?.pointer),
    ['/paths/~1split/servers'],
    'one diagnostic per server list',
  );

  // An explicit prefix still applies to every operation, whatever its servers.
  assert.deepEqual(
    (await run({ pathPrefix: '/api' })).operationCandidates
      .map((candidate) => candidate.id)
      .sort(),
    [
      'operation:get:/api/root',
      'operation:get:/api/split',
      'operation:get:/api/widgets',
      'operation:post:/api/widgets',
      'operation:put:/api/split',
    ],
  );
});

test('relative servers in an externally referenced path item resolve against that document', async () => {
  const responses = { 200: { description: 'OK' } };
  const documents: Record<string, unknown> = {
    'https://docs.example.test/specs/api.json': {
      openapi: '3.1.0',
      info: { title: 'External servers', version: '1' },
      servers: [{ url: 'https://api.example.test/v1' }],
      paths: { '/widgets': { $ref: 'paths/widgets.json' } },
    },
    'https://docs.example.test/specs/paths/widgets.json': {
      servers: [{ url: 'v2' }],
      get: { responses },
      post: { servers: [{ url: '../v3' }], responses },
    },
  };
  const fetcher: TextFetcher = async (url) =>
    url in documents
      ? {
          ok: true,
          status: 200,
          finalUrl: url,
          text: JSON.stringify(documents[url]),
        }
      : { ok: false, status: 404, finalUrl: url, error: 'not found' };
  const location = 'https://docs.example.test/specs/api.json';
  const result = await extractSpecification(
    { location, locator: location },
    createDefaultProviderRegistry(),
    fetcher,
    capturedAt,
  );

  // Against the root document these would be /specs/v2 and /v3.
  assert.deepEqual(
    result.operationCandidates.map((candidate) => candidate.id).sort(),
    [
      'operation:get:/specs/paths/v2/widgets',
      'operation:post:/specs/v3/widgets',
    ],
  );
  assert.deepEqual(
    contract(result, 'operation:get:/specs/paths/v2/widgets').servers,
    ['https://docs.example.test/specs/paths/v2'],
  );
  assert.deepEqual(
    contract(result, 'operation:post:/specs/v3/widgets').servers,
    ['https://docs.example.test/specs/v3'],
  );
});

test('relative servers in a redirected path item resolve against where it was served', async () => {
  const responses = { 200: { description: 'OK' } };
  const served = 'https://docs.example.test/specs/moved/widgets.json';
  const documents: Record<string, unknown> = {
    'https://docs.example.test/specs/api.json': {
      openapi: '3.1.0',
      info: { title: 'Redirected servers', version: '1' },
      servers: [{ url: 'https://api.example.test/v1' }],
      paths: { '/widgets': { $ref: 'paths/widgets.json' } },
    },
    [served]: {
      servers: [{ url: 'v2' }],
      get: { responses },
      post: { servers: [{ url: 'v3' }], responses },
    },
  };
  const redirects: Record<string, string> = {
    'https://docs.example.test/specs/paths/widgets.json': served,
  };
  const fetcher: TextFetcher = async (url) => {
    const finalUrl = redirects[url] ?? url;
    return finalUrl in documents
      ? {
          ok: true,
          status: 200,
          finalUrl,
          text: JSON.stringify(documents[finalUrl]),
        }
      : { ok: false, status: 404, finalUrl, error: 'not found' };
  };
  const location = 'https://docs.example.test/specs/api.json';
  const result = await extractSpecification(
    { location, locator: location },
    createDefaultProviderRegistry(),
    fetcher,
    capturedAt,
  );

  // Against the requested location these would be /specs/paths/v2 and /specs/paths/v3.
  assert.deepEqual(
    result.operationCandidates.map((candidate) => candidate.id).sort(),
    [
      'operation:get:/specs/moved/v2/widgets',
      'operation:post:/specs/moved/v3/widgets',
    ],
  );
  assert.deepEqual(
    contract(result, 'operation:get:/specs/moved/v2/widgets').servers,
    ['https://docs.example.test/specs/moved/v2'],
  );
  assert.deepEqual(
    contract(result, 'operation:post:/specs/moved/v3/widgets').servers,
    ['https://docs.example.test/specs/moved/v3'],
  );
});

test('the same specification kind registers distinct snapshots per revision and configured source', async () => {
  const registry = createDefaultProviderRegistry();
  const location = path.join(fixtures, 'catalog-3.0.yaml');
  const a = await extractSpecification(
    {
      location,
      locator: 'catalog.yaml',
      configuredSource: { id: 'spec-release-a' },
    },
    registry,
    noNetwork,
    capturedAt,
  );
  const b = await extractSpecification(
    {
      location,
      locator: 'catalog.yaml',
      configuredSource: { id: 'spec-release-b' },
    },
    registry,
    noNetwork,
    capturedAt,
  );
  assert.notEqual(a.source.id, b.source.id);
  assert.deepEqual(a.source.lineage, [
    { relation: 'member-of', sourceId: 'spec-release-a' },
  ]);
  assert.notDeepEqual(
    a.evidence.map((entry) => entry.id),
    b.evidence.map((entry) => entry.id),
  );
});

test('unsupported versions, syntax errors, and schema violations become diagnostics', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'openapi-provider-'));
  const write = async (name: string, text: string) => {
    await fs.writeFile(path.join(dir, name), text);
    return name;
  };
  const registry = createDefaultProviderRegistry();
  const run = async (name: string) =>
    extractSpecification(
      { location: path.join(dir, name), locator: name },
      registry,
      noNetwork,
      capturedAt,
    );

  const swagger = await run(
    await write(
      'swagger.json',
      JSON.stringify({
        swagger: '1.2',
        info: { title: 'Old', version: '1' },
        paths: {},
      }),
    ),
  );
  assert.equal(swagger.completeness, 'unavailable');
  assert.equal(swagger.diagnostics[0].code, 'OPENAPI_UNSUPPORTED_VERSION');
  assert.match(swagger.diagnostics[0].suggestion ?? '', /OpenAPI 3/);

  const broken = await run(
    await write('broken.yaml', 'openapi: 3.1.0\npaths: [unclosed\n'),
  );
  assert.equal(broken.diagnostics[0].code, 'OPENAPI_PARSE_FAILED');

  const missing = await run('absent.yaml');
  assert.equal(missing.diagnostics[0].code, 'OPENAPI_DOCUMENT_UNAVAILABLE');

  const invalid = await run(
    await write(
      'invalid.json',
      JSON.stringify({
        openapi: '3.1.0',
        info: { title: 'Invalid' },
        paths: {
          '/things/{id}': {
            get: { responses: { '200': { description: 'ok' } } },
          },
        },
      }),
    ),
  );
  assert.ok(
    invalid.diagnostics.some(
      (diagnostic) => diagnostic.code === 'OPENAPI_SCHEMA_VIOLATION',
    ),
  );
  assert.ok(
    invalid.diagnostics.some(
      (diagnostic) => diagnostic.code === 'OPENAPI_UNDECLARED_PATH_PARAMETER',
    ),
  );
  assert.equal(
    invalid.operationCandidates.length,
    1,
    'extraction continues past schema violations',
  );
  assert.equal(invalid.completeness, 'partial');
});

test('schemas nested in externally referenced parameters, bodies, and responses resolve against their own document', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'openapi-nested-'));
  await fs.mkdir(path.join(dir, 'schemas'));
  await fs.mkdir(path.join(dir, 'paths'));
  const write = (name: string, value: unknown) =>
    fs.writeFile(path.join(dir, name), JSON.stringify(value));
  await write('schemas/common.json', { type: 'integer', minimum: 1 });
  await write('schemas/param.json', {
    name: 'limit',
    in: 'query',
    schema: { $ref: 'common.json' },
  });
  await write('schemas/item.json', {
    type: 'object',
    required: ['id'],
    properties: { id: { $ref: 'common.json' } },
  });
  await write('schemas/body.json', {
    required: true,
    content: { 'application/json': { schema: { $ref: 'item.json' } } },
  });
  await write('schemas/ok.json', {
    description: 'OK',
    content: { 'application/json': { schema: { $ref: 'item.json' } } },
  });
  await write('paths/items.json', {
    post: {
      parameters: [{ $ref: '../schemas/param.json' }],
      requestBody: { $ref: '../schemas/body.json' },
      responses: { '201': { $ref: '../schemas/ok.json' } },
    },
  });
  await write('api.json', {
    openapi: '3.1.0',
    info: { title: 'Nested', version: '1' },
    paths: { '/items': { $ref: 'paths/items.json' } },
  });

  const result = await extractSpecification(
    { location: path.join(dir, 'api.json'), locator: 'api.json' },
    createDefaultProviderRegistry(),
    noNetwork,
    capturedAt,
  );
  assert.ok(
    !result.diagnostics.some((diagnostic) => /REFERENCE/.test(diagnostic.code)),
    JSON.stringify(
      result.diagnostics.filter((diagnostic) =>
        /REFERENCE/.test(diagnostic.code),
      ),
    ),
  );
  const create = contract(result, 'operation:post:/items');
  assert.deepEqual(
    create.parameters?.map((parameter) => [
      parameter.name,
      parameter.type,
      parameter.min,
    ]),
    [['limit', 'integer', 1]],
  );
  const bodySchema = create.requestBody?.content[0].schema as Record<
    string,
    any
  >;
  assert.equal(bodySchema.properties.id.type, 'integer');
  assert.equal(
    bodySchema.properties.id['x-source-ref'],
    'schemas/common.json#',
  );
  assert.deepEqual(
    create.documentedResponseFields?.map((field) => [
      field.path,
      field.type,
      field.required,
    ]),
    [['id', 'integer', true]],
  );
});
