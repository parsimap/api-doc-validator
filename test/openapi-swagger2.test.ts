import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { extractSpecification } from '../src/openapi/acquire.js';
import type { TextFetcher } from '../src/openapi/references.js';
import { convertSwagger2, pointerTranslator } from '../src/openapi/swagger2.js';
import { createDefaultProviderRegistry } from '../src/sources/default-registry.js';
import type { ExtractionResult } from '../src/evidence/model.js';
import type { DocumentationContract } from '../src/types.js';

const fixtures = fileURLToPath(
  new URL('../../test/fixtures/openapi/', import.meta.url),
);
const fixture = path.join(fixtures, 'petstore-swagger-2.0.yaml');
const capturedAt = '2026-11-08T10:00:00.000Z';
const noNetwork: TextFetcher = async (url) => ({
  ok: false,
  status: 0,
  finalUrl: url,
  error: 'network disabled in tests',
});

async function extractFile(location: string): Promise<ExtractionResult> {
  return extractSpecification(
    { location, locator: path.basename(location) },
    createDefaultProviderRegistry(),
    noNetwork,
    capturedAt,
  );
}

async function extractDocument(document: unknown): Promise<ExtractionResult> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'swagger2-'));
  const file = path.join(dir, 'swagger.json');
  await fs.writeFile(file, JSON.stringify(document));
  return extractFile(file);
}

function contract(result: ExtractionResult, id: string): DocumentationContract {
  const candidate = result.operationCandidates.find((entry) => entry.id === id);
  assert.ok(
    candidate,
    `missing ${id}; found ${result.operationCandidates.map((entry) => entry.id).join(', ')}`,
  );
  return candidate.contract;
}

/**
 * Resolves a JSON pointer (with or without a leading `#`) inside a parsed document. Like the mapper's field
 * pointers, it passes through local `$ref`s on the way, so `.../schema/properties/id` reaches a referenced definition.
 */
function resolvePointer(document: unknown, pointer: string): unknown {
  const body = pointer.replace(/^#/, '');
  if (!body) return document;
  let value: unknown = document;
  for (const raw of body.slice(1).split('/')) {
    const segment = raw.replaceAll('~1', '/').replaceAll('~0', '~');
    if (!value || typeof value !== 'object') return undefined;
    let record = value as Record<string, unknown>;
    while (
      !(segment in record) &&
      typeof record.$ref === 'string' &&
      record.$ref.startsWith('#/')
    )
      record = resolvePointer(document, record.$ref) as Record<string, unknown>;
    value = record[segment];
  }
  return value;
}

const minimal = {
  swagger: '2.0',
  info: { title: 'Example', version: '1' },
  paths: {
    '/ping': { get: { responses: { 200: { description: 'OK' } } } },
  },
};

test('the minimal Swagger 2.0 document from the issue yields an operation and a conversion diagnostic', async () => {
  const result = await extractDocument(minimal);
  assert.notEqual(result.completeness, 'unavailable');
  assert.deepEqual(
    result.operationCandidates.map((candidate) => candidate.id),
    ['operation:get:/ping'],
  );
  const codes = result.diagnostics.map((diagnostic) => diagnostic.code);
  assert.ok(codes.includes('OPENAPI_CONVERTED_FROM_SWAGGER2'));
  assert.ok(!codes.includes('OPENAPI_UNSUPPORTED_VERSION'));
  assert.ok(!codes.includes('OPENAPI_SCHEMA_VIOLATION'));
  const converted = result.diagnostics.find(
    (diagnostic) => diagnostic.code === 'OPENAPI_CONVERTED_FROM_SWAGGER2',
  );
  assert.equal(converted?.severity, 'info');
  assert.equal(converted?.sourceId, result.source.id);
  assert.deepEqual(converted?.details, {
    from: 'swagger-2.0',
    to: '3.0',
    unsupportedCount: 0,
  });
  const ping = contract(result, 'operation:get:/ping');
  assert.equal(ping.servers, undefined);
  assert.equal(ping.endpoint?.evidence?.source, '/paths/~1ping/get');
});

test('other Swagger versions stay unsupported', async () => {
  const result = await extractDocument({ ...minimal, swagger: '1.2' });
  assert.equal(result.completeness, 'unavailable');
  assert.equal(result.diagnostics[0].code, 'OPENAPI_UNSUPPORTED_VERSION');
  assert.match(result.diagnostics[0].message, /Swagger 1\.2/);
});

test('maps Swagger 2.0 operations, shared objects, bodies, media types, and security', async () => {
  const result = await extractFile(fixture);
  assert.deepEqual(
    result.operationCandidates.map((candidate) => candidate.id).sort(),
    [
      'operation:delete:/v2/pets/{petId}',
      'operation:get:/v2/pets',
      'operation:get:/v2/pets/{petId}',
      'operation:post:/v2/pets',
      'operation:post:/v2/pets/{petId}/photo',
    ],
  );
  assert.ok(
    !result.diagnostics.some((diagnostic) =>
      [
        'OPENAPI_SCHEMA_VIOLATION',
        'OPENAPI_SWAGGER2_UNSUPPORTED',
        'OPENAPI_MISSING_REFERENCE',
      ].includes(diagnostic.code),
    ),
    JSON.stringify(result.diagnostics),
  );

  // host, basePath, and schemes become the server; reusable parameters keep their constraints.
  const list = contract(result, 'operation:get:/v2/pets');
  assert.deepEqual(list.servers, ['https://api.example.test/v2']);
  assert.deepEqual(list.operationMetadata, {
    operationId: 'listPets',
    summary: 'List pets',
    tags: ['pets'],
  });
  const parameter = (name: string) =>
    list.parameters?.find((entry) => entry.name === name);
  assert.deepEqual(
    [
      parameter('limit')?.type,
      parameter('limit')?.min,
      parameter('limit')?.max,
      parameter('limit')?.default,
      parameter('limit')?.description,
    ],
    ['integer', 1, 100, 20, 'Page size.'],
  );
  assert.deepEqual(
    [parameter('tags')?.type, parameter('tags')?.itemsType],
    ['array', 'string'],
  );
  assert.deepEqual(
    [
      parameter('X-Request-Id')?.location,
      parameter('X-Request-Id')?.format,
      parameter('X-Request-Id')?.example,
    ],
    ['header', 'uuid', '3f2a7c1e-0000-4000-8000-000000000000'],
  );

  // Response schemas from definitions, `x-nullable`, examples, and reusable responses.
  assert.deepEqual(
    (list.documentedResponseFields ?? []).map((field) => [
      field.path,
      field.type,
      field.required,
      field.nullable ?? false,
    ]),
    [
      ['[].id', 'integer', true, false],
      ['[].name', 'string', true, false],
      ['[].tag', 'string', false, true],
    ],
  );
  assert.deepEqual(list.sampleResponses?.[0]?.value, [{ id: 1, name: 'Rex' }]);
  const fallback = list.documentedResponses?.find(
    (response) => response.status === 'default',
  );
  assert.equal(fallback?.description, 'Not found');
  assert.equal(fallback?.content[0].mediaType, 'application/json');

  // Operation `produces` overrides the document media types.
  const get = contract(result, 'operation:get:/v2/pets/{petId}');
  assert.deepEqual(
    get.documentedResponses
      ?.find((response) => response.status === '200')
      ?.content.map((entry) => entry.mediaType),
    ['application/xml', 'application/json'],
  );
  assert.deepEqual(
    get.parameters?.map((entry) => [entry.name, entry.location, entry.type]),
    [['petId', 'path', 'integer']],
  );

  // A body parameter becomes the request body for each `consumes` media type.
  const create = contract(result, 'operation:post:/v2/pets');
  assert.equal(create.requestBody?.required, true);
  assert.equal(create.requestBody?.description, 'The pet to create.');
  assert.deepEqual(
    create.requestBody?.content.map((entry) => entry.mediaType),
    ['application/json'],
  );
  assert.deepEqual(
    (create.requestBody?.content[0].schema as { required?: string[] })
      ?.required,
    ['name'],
  );
  assert.equal(create.parameters?.length, 0);

  // Form parameters become one object schema; `type: file` becomes a binary string.
  const upload = contract(result, 'operation:post:/v2/pets/{petId}/photo');
  assert.deepEqual(upload.requestBody?.content, [
    {
      mediaType: 'multipart/form-data',
      schema: {
        type: 'object',
        properties: {
          caption: { type: 'string' },
          file: { type: 'string', format: 'binary' },
        },
        required: ['file'],
      },
    },
  ]);
  assert.deepEqual(
    upload.parameters?.map((entry) => entry.name),
    ['petId'],
  );

  // securityDefinitions become security schemes.
  assert.deepEqual(list.security, [
    [
      {
        scheme: 'api_key',
        type: 'apiKey',
        in: 'header',
        name: 'X-Api-Key',
        scopes: [],
      },
    ],
  ]);
  assert.deepEqual(create.security, [
    [{ scheme: 'petstore_auth', type: 'oauth2', scopes: ['write:pets'] }],
  ]);
  assert.deepEqual(
    contract(result, 'operation:delete:/v2/pets/{petId}').security,
    [[{ scheme: 'basicAuth', type: 'http', httpScheme: 'basic', scopes: [] }]],
  );
});

test('every Swagger 2.0 evidence pointer and reference resolves in the original document', async () => {
  const original = parseYaml(await fs.readFile(fixture, 'utf8')) as unknown;
  const result = await extractFile(fixture);
  assert.ok(result.evidence.length > 0);
  for (const item of result.evidence) {
    const pointer = item.source.pointer ?? '';
    assert.doesNotMatch(pointer, /\/components\/|\/requestBody|\/content\//);
    assert.notEqual(
      resolvePointer(original, pointer),
      undefined,
      `evidence pointer ${pointer} does not resolve in the Swagger document`,
    );
    for (const ref of (item.metadata?.['openapi:refs'] as string[]) ?? [])
      assert.notEqual(resolvePointer(original, ref), undefined, ref);
  }
  const refs = new Set(
    result.evidence.flatMap(
      (item) => (item.metadata?.['openapi:refs'] as string[]) ?? [],
    ),
  );
  assert.deepEqual([...refs].sort(), [
    '#/parameters/limit',
    '#/parameters/petId',
  ]);

  const create = contract(result, 'operation:post:/v2/pets');
  assert.equal(
    create.requestBody?.evidence?.source,
    '/paths/~1pets/post/parameters/0',
  );
  const upload = contract(result, 'operation:post:/v2/pets/{petId}/photo');
  assert.equal(
    upload.requestBody?.evidence?.source,
    '/paths/~1pets~1{petId}~1photo/post/parameters/1',
  );
  const list = contract(result, 'operation:get:/v2/pets');
  assert.deepEqual(
    (list.documentedResponseFields ?? []).map(
      (field) => field.evidence?.source,
    ),
    [
      '/paths/~1pets/get/responses/200/schema/items/properties/id',
      '/paths/~1pets/get/responses/200/schema/items/properties/name',
      '/paths/~1pets/get/responses/200/schema/items/properties/tag',
    ],
  );
  const schema = list.documentedResponses?.[0].content[0].schema as {
    items?: Record<string, unknown>;
  };
  assert.equal(schema.items?.['x-source-ref'], '#/definitions/Pet');
  assert.equal(
    contract(result, 'operation:get:/v2/pets/{petId}').parameters?.[0].evidence
      ?.source,
    '/paths/~1pets~1{petId}/parameters/0',
  );
  // Server facts come from host, basePath, and schemes, so they point at the host.
  assert.ok(result.evidence.some((item) => item.source.pointer === '#/host'));
});

test('unsupported Swagger 2.0 constructs are diagnosed against original pointers', async () => {
  const result = await extractDocument({
    swagger: '2.0',
    info: { title: 'Edge cases', version: '1' },
    host: 'api.example.test',
    schemes: ['https', 'ws'],
    paths: {
      '/legacy': {
        get: {
          parameters: [
            {
              name: 'ids',
              in: 'query',
              type: 'array',
              items: { type: 'integer' },
              collectionFormat: 'tsv',
            },
            { $ref: 'shared.json#/parameters/page' },
          ],
          responses: { 200: { description: 'OK', schema: { type: 'object' } } },
        },
        post: {
          consumes: ['application/json'],
          parameters: [
            { name: 'payload', in: 'body', schema: { type: 'object' } },
            { name: 'note', in: 'formData', type: 'string' },
          ],
          responses: { 204: { description: 'Accepted' } },
        },
      },
    },
  });
  const unsupported = result.diagnostics.filter(
    (diagnostic) => diagnostic.code === 'OPENAPI_SWAGGER2_UNSUPPORTED',
  );
  assert.deepEqual(
    unsupported.map((diagnostic) => diagnostic.details?.pointer).sort(),
    [
      '/paths/~1legacy/get/parameters/0/collectionFormat',
      '/paths/~1legacy/get/parameters/1',
      '/paths/~1legacy/post/parameters/1',
      '/schemes',
    ],
  );
  assert.ok(
    unsupported.every((diagnostic) => diagnostic.sourceId === result.source.id),
  );
  assert.equal(result.completeness, 'partial');
  assert.deepEqual(contract(result, 'operation:get:/legacy').servers, [
    'https://api.example.test',
  ]);
  const converted = result.diagnostics.find(
    (diagnostic) => diagnostic.code === 'OPENAPI_CONVERTED_FROM_SWAGGER2',
  );
  assert.equal(converted?.details?.unsupportedCount, unsupported.length);
  assert.match(converted?.message ?? '', /could not be converted/);
});

test('mapper diagnostics on converted constructs point into the Swagger document', async () => {
  const result = await extractDocument({
    swagger: '2.0',
    info: { title: 'Broken', version: '1' },
    paths: {
      '/items/{id}': {
        get: {
          responses: {
            200: {
              description: 'OK',
              schema: { $ref: '#/definitions/Missing' },
            },
          },
        },
      },
    },
  });
  const missing = result.diagnostics.find(
    (diagnostic) => diagnostic.code === 'OPENAPI_MISSING_REFERENCE',
  );
  assert.equal(
    missing?.details?.pointer,
    '/paths/~1items~1{id}/get/responses/200/schema',
  );
  const undeclared = result.diagnostics.find(
    (diagnostic) => diagnostic.code === 'OPENAPI_UNDECLARED_PATH_PARAMETER',
  );
  assert.equal(undeclared?.details?.pointer, '/paths/~1items~1{id}/get');
});

test('the converter defaults schemes from the document location and normalizes OAuth2 flows', () => {
  const conversion = convertSwagger2(
    {
      swagger: '2.0',
      host: 'api.example.test',
      basePath: '/base',
      securityDefinitions: {
        app: {
          type: 'oauth2',
          flow: 'application',
          tokenUrl: 'https://auth.example.test/token',
          scopes: { read: 'Read' },
        },
      },
      paths: {},
    },
    'http://docs.example.test/swagger.json',
  );
  assert.deepEqual(conversion.document.servers, [
    { url: 'http://api.example.test/base' },
  ]);
  assert.deepEqual(conversion.notes, []);
  assert.deepEqual(
    (conversion.document.components as Record<string, unknown>).securitySchemes,
    {
      app: {
        type: 'oauth2',
        flows: {
          clientCredentials: {
            tokenUrl: 'https://auth.example.test/token',
            scopes: { read: 'Read' },
          },
        },
      },
    },
  );
  const fromFile = convertSwagger2(
    { swagger: '2.0', host: 'api.example.test', paths: {} },
    '/specs/swagger.json',
  );
  assert.deepEqual(fromFile.document.servers, [
    { url: 'https://api.example.test' },
  ]);
  assert.equal(fromFile.notes.length, 1);

  const translate = pointerTranslator(conversion.pointers);
  assert.equal(
    translate('/components/securitySchemes/app/flows/clientCredentials'),
    '/securityDefinitions/app',
  );
  assert.equal(translate('/servers/0'), '/host');
  assert.equal(translate('/paths/~1x/get'), '/paths/~1x/get');
});
