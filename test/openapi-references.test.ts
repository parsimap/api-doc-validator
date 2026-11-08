import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { documentVersion, parseDocumentText } from '../src/openapi/document.js';
import {
  DEFAULT_REFERENCE_POLICY,
  loadDocumentSet,
  ReferenceResolver,
  type DocumentSet,
  type TextFetcher,
} from '../src/openapi/references.js';
import {
  CIRCULAR_REF,
  resolveSchema,
  schemaFields,
  SOURCE_REF,
  type SchemaContext,
} from '../src/openapi/schema.js';

const noNetwork: TextFetcher = async (url) => ({
  ok: false,
  status: 0,
  finalUrl: url,
  error: 'network disabled in tests',
});

function context(set: DocumentSet): SchemaContext {
  return {
    resolver: new ReferenceResolver(set),
    version: '3.1',
    diagnostics: [],
  };
}

async function tempDir(): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), 'openapi-refs-'));
}

async function inMemory(value: unknown): Promise<DocumentSet> {
  return loadDocumentSet(
    path.join(await tempDir(), 'api.json'),
    'api.json',
    value,
    DEFAULT_REFERENCE_POLICY,
    noNetwork,
  );
}

test('parses YAML with safe defaults and rejects duplicate keys and unknown tags', () => {
  assert.deepEqual(
    parseDocumentText(
      'openapi: 3.1.0\ninfo: {title: T, version: "1"}\n',
      'spec.yaml',
    ).value,
    { openapi: '3.1.0', info: { title: 'T', version: '1' } },
  );
  assert.throws(
    () => parseDocumentText('a: 1\na: 2\n', 'dup.yaml'),
    /could not be parsed/,
  );
  assert.throws(
    () => parseDocumentText('a: !!js/function "function () {}"\n', 'tag.yaml'),
    /could not be parsed/,
  );
  assert.deepEqual(documentVersion({ openapi: '3.0.3' }), {
    kind: 'openapi',
    version: '3.0',
    declared: '3.0.3',
  });
  assert.deepEqual(documentVersion({ swagger: '2.0' }), {
    kind: 'swagger',
    declared: '2.0',
  });
});

test('resolves local and nested references and keeps their provenance', async () => {
  const set = await inMemory({
    openapi: '3.1.0',
    components: {
      schemas: {
        Item: {
          type: 'object',
          required: ['id'],
          properties: {
            id: { type: 'integer' },
            owner: { $ref: '#/components/schemas/Owner' },
          },
        },
        Owner: {
          type: 'object',
          properties: { name: { type: 'string', description: 'Owner name' } },
        },
        List: { type: 'array', items: { $ref: '#/components/schemas/Item' } },
      },
    },
  });
  const ctx = context(set);
  const resolved = resolveSchema(
    { $ref: '#/components/schemas/List' },
    set.rootLocation,
    ctx,
    '/responses/200',
  ) as Record<string, any>;
  assert.equal(resolved[SOURCE_REF], '#/components/schemas/List');
  assert.equal(resolved.items[SOURCE_REF], '#/components/schemas/Item');
  assert.equal(
    resolved.items.properties.owner[SOURCE_REF],
    '#/components/schemas/Owner',
  );
  const { fields, complete } = schemaFields(resolved, ctx, '/responses/200');
  assert.ok(complete);
  assert.deepEqual(
    fields.map((field) => [field.path, field.type, field.required]),
    [
      ['[].id', 'integer', true],
      ['[].owner', 'object', false],
      ['[].owner.name', 'string', false],
    ],
  );
  assert.deepEqual(ctx.diagnostics, []);
});

test('keeps circular references as markers and diagnoses them', async () => {
  const set = await inMemory({
    openapi: '3.1.0',
    components: {
      schemas: {
        Node: {
          type: 'object',
          properties: {
            value: { type: 'string' },
            children: {
              type: 'array',
              items: { $ref: '#/components/schemas/Node' },
            },
          },
        },
      },
    },
  });
  const ctx = context(set);
  const resolved = resolveSchema(
    { $ref: '#/components/schemas/Node' },
    set.rootLocation,
    ctx,
    '/schema',
  ) as Record<string, any>;
  assert.equal(
    resolved.properties.children.items[CIRCULAR_REF],
    '#/components/schemas/Node',
  );
  assert.ok(
    ctx.diagnostics.some(
      (diagnostic) => diagnostic.code === 'OPENAPI_CIRCULAR_REFERENCE',
    ),
  );
  const { fields } = schemaFields(resolved, ctx, '/schema');
  assert.deepEqual(
    fields.map((field) => field.path),
    ['value', 'children'],
  );
});

test('reports missing references instead of inventing values', async () => {
  const set = await inMemory({ openapi: '3.0.3', components: { schemas: {} } });
  const ctx = context(set);
  const resolved = resolveSchema(
    { $ref: '#/components/schemas/Nope' },
    set.rootLocation,
    ctx,
    '/schema',
  );
  assert.deepEqual(resolved, { $ref: '#/components/schemas/Nope' });
  assert.equal(ctx.diagnostics[0].code, 'OPENAPI_MISSING_REFERENCE');
});

test('loads external file references under the specification directory only', async () => {
  const dir = await tempDir();
  await fs.mkdir(path.join(dir, 'specs', 'schemas'), { recursive: true });
  await fs.writeFile(
    path.join(dir, 'specs', 'schemas', 'pet.yaml'),
    'type: object\nproperties:\n  name: {type: string}\n',
  );
  await fs.writeFile(path.join(dir, 'outside.yaml'), 'type: string\n');
  const rootPath = path.join(dir, 'specs', 'api.yaml');
  const root = {
    openapi: '3.1.0',
    components: {
      schemas: {
        Pet: { $ref: './schemas/pet.yaml' },
        Outside: { $ref: '../outside.yaml' },
        Remote: { $ref: 'https://specs.example.test/remote.yaml' },
      },
    },
  };
  const fetched: string[] = [];
  const fetcher: TextFetcher = async (url) => {
    fetched.push(url);
    return { ok: true, status: 200, finalUrl: url, text: 'type: integer\n' };
  };

  const set = await loadDocumentSet(
    rootPath,
    'api.yaml',
    root,
    DEFAULT_REFERENCE_POLICY,
    fetcher,
  );
  assert.deepEqual(set.documents, ['api.yaml', 'schemas/pet.yaml']);
  assert.deepEqual(fetched, []);
  assert.deepEqual(
    set.diagnostics.map((diagnostic) => diagnostic.code),
    [
      'OPENAPI_EXTERNAL_REFERENCE_BLOCKED',
      'OPENAPI_EXTERNAL_REFERENCE_BLOCKED',
    ],
  );
  assert.ok(
    set.diagnostics.every(
      (diagnostic) => !String(diagnostic.details?.reference).includes(dir),
    ),
    'diagnostics never expose absolute local paths',
  );
  const ctx = context(set);
  const pet = resolveSchema(
    { $ref: './schemas/pet.yaml' },
    set.rootLocation,
    ctx,
    '/pet',
  ) as Record<string, any>;
  assert.equal(pet[SOURCE_REF], 'schemas/pet.yaml#');
  assert.equal(pet.properties.name.type, 'string');
  const outside = resolveSchema(
    { $ref: '../outside.yaml' },
    set.rootLocation,
    ctx,
    '/outside',
  );
  assert.deepEqual(outside, { $ref: '../outside.yaml' });
  assert.ok(
    ctx.diagnostics.some(
      (diagnostic) => diagnostic.code === 'OPENAPI_UNRESOLVED_REFERENCE',
    ),
  );

  const none = await loadDocumentSet(
    rootPath,
    'api.yaml',
    root,
    { ...DEFAULT_REFERENCE_POLICY, external: 'none' },
    fetcher,
  );
  assert.deepEqual(none.documents, ['api.yaml']);
  assert.equal(none.diagnostics.length, 3);

  const allowList = await loadDocumentSet(
    rootPath,
    'api.yaml',
    root,
    {
      ...DEFAULT_REFERENCE_POLICY,
      external: 'allow-list',
      allow: ['https://specs.example.test/'],
    },
    fetcher,
  );
  assert.deepEqual(fetched, ['https://specs.example.test/remote.yaml']);
  assert.deepEqual(allowList.documents, [
    'api.yaml',
    'schemas/pet.yaml',
    'https://specs.example.test/remote.yaml',
  ]);
});

test('bounds remote references by origin, redirects, and document count', async () => {
  const root = {
    openapi: '3.1.0',
    components: {
      schemas: {
        A: { $ref: 'a.json' },
        B: { $ref: 'b.json' },
        C: { $ref: 'https://other.example.test/c.json' },
      },
    },
  };
  const fetcher: TextFetcher = async (url) =>
    url.endsWith('b.json')
      ? {
          ok: true,
          status: 200,
          finalUrl: 'https://evil.example.test/b.json',
          text: '{}',
        }
      : { ok: true, status: 200, finalUrl: url, text: '{"type":"string"}' };
  const location = 'https://docs.example.test/api/openapi.json';
  const set = await loadDocumentSet(
    location,
    location,
    root,
    DEFAULT_REFERENCE_POLICY,
    fetcher,
  );
  assert.deepEqual(set.documents, [
    location,
    'https://docs.example.test/api/a.json',
  ]);
  assert.deepEqual(
    set.diagnostics.map((diagnostic) => diagnostic.code).sort(),
    [
      'OPENAPI_EXTERNAL_REFERENCE_BLOCKED',
      'OPENAPI_EXTERNAL_REFERENCE_UNAVAILABLE',
    ],
  );
  assert.ok(
    set.diagnostics.some((diagnostic) =>
      /redirected outside/.test(diagnostic.message),
    ),
  );

  const local = await loadDocumentSet(
    location,
    location,
    { components: { schemas: { L: { $ref: 'file:///etc/passwd' } } } },
    DEFAULT_REFERENCE_POLICY,
    fetcher,
  );
  assert.ok(
    local.diagnostics.some((diagnostic) =>
      /remote specification cannot reference local files/.test(
        diagnostic.message,
      ),
    ),
  );

  const limited = await loadDocumentSet(
    location,
    location,
    root,
    { ...DEFAULT_REFERENCE_POLICY, maxDocuments: 1 },
    fetcher,
  );
  const limitDiagnostics = limited.diagnostics.filter(
    (diagnostic) => diagnostic.code === 'OPENAPI_REFERENCE_LIMIT_REACHED',
  );
  assert.equal(limitDiagnostics.length, 1);
  assert.match(limitDiagnostics[0].message, /import is partial/);
  assert.deepEqual(limitDiagnostics[0].details, {
    partial: true,
    limits: { maxDocuments: 2, maxTotalBytes: 0 },
    skipped: [
      {
        reference: 'https://docs.example.test/api/a.json',
        limit: 'maxDocuments',
      },
      {
        reference: 'https://docs.example.test/api/b.json',
        limit: 'maxDocuments',
      },
    ],
  });
});

test('enforces one cumulative byte budget and records every skipped reference', async () => {
  const location = 'https://docs.example.test/api/openapi.json';
  const set = await loadDocumentSet(
    location,
    location,
    {
      components: {
        schemas: {
          A: { $ref: 'a.json' },
          B: { $ref: 'b.json' },
        },
      },
    },
    { ...DEFAULT_REFERENCE_POLICY, maxTotalBytes: 20 },
    async (url) => ({
      ok: true,
      status: 200,
      finalUrl: url,
      text: '{"type":"string"}',
    }),
    undefined,
    10,
  );
  const diagnostic = set.diagnostics.find(
    (entry) => entry.code === 'OPENAPI_REFERENCE_LIMIT_REACHED',
  );
  assert.ok(diagnostic);
  assert.deepEqual(diagnostic.details, {
    partial: true,
    limits: { maxDocuments: 0, maxTotalBytes: 2 },
    skipped: [
      {
        reference: 'https://docs.example.test/api/a.json',
        limit: 'maxTotalBytes',
        bytes: 17,
      },
      {
        reference: 'https://docs.example.test/api/b.json',
        limit: 'maxTotalBytes',
        bytes: 17,
      },
    ],
  });
});

test('diagnoses compositions that fields cannot express', async () => {
  const ctx = context(await inMemory({ openapi: '3.1.0' }));
  const merged = schemaFields(
    {
      allOf: [
        {
          type: 'object',
          required: ['id'],
          properties: { id: { type: 'integer' } },
        },
        { type: 'object', properties: { name: { type: ['string', 'null'] } } },
      ],
    },
    ctx,
    '/a',
  );
  assert.ok(merged.complete);
  assert.deepEqual(
    merged.fields.map((field) => [
      field.path,
      field.type,
      field.required,
      field.nullable ?? false,
    ]),
    [
      ['id', 'integer', true, false],
      ['name', 'string', false, true],
    ],
  );

  const alternatives = schemaFields(
    {
      type: 'object',
      properties: {
        pet: {
          oneOf: [
            { type: 'object', properties: { bark: { type: 'boolean' } } },
            { type: 'object', properties: { meow: { type: 'boolean' } } },
          ],
        },
      },
    },
    ctx,
    '/b',
  );
  assert.equal(alternatives.complete, false);
  assert.deepEqual(
    alternatives.fields.map((field) => field.path),
    ['pet'],
  );
  assert.ok(
    ctx.diagnostics.some(
      (diagnostic) => diagnostic.code === 'OPENAPI_UNSUPPORTED_COMPOSITION',
    ),
  );
  const nullable = schemaFields(
    {
      type: 'object',
      properties: { note: { anyOf: [{ type: 'string' }, { type: 'null' }] } },
    },
    ctx,
    '/c',
  );
  assert.ok(nullable.complete);
  assert.equal(nullable.fields[0].type, 'string');
});
