import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildResponseCatalog,
  compactSample,
} from '../src/output/response-catalog.js';
import { RESPONSE_CATALOG_SCHEMA_PATH } from '../src/output/artifact-schemas.js';
import { validateArtifact } from '../src/output/artifact-validation.js';
import {
  ENDPOINT_CONTRACT_SCHEMA_VERSION,
  type EndpointContractProjection,
} from '../src/contracts/model.js';
import type { Execution, JsonValue } from '../src/types.js';

function contract(
  response: EndpointContractProjection['response'],
): EndpointContractProjection {
  const evidence = { status: 'complete' as const, evidenceIds: ['e:c'] };
  return {
    schemaVersion: ENDPOINT_CONTRACT_SCHEMA_VERSION,
    stage: 'planning',
    operation: {
      id: 'operation:get:/v1/items',
      method: 'GET',
      path: '/v1/items',
      evidenceIds: ['e:op'],
    },
    parameters: [],
    requestExamples: [],
    response,
    semanticAssertions: [],
    completeness: {
      parameters: evidence,
      responses: evidence,
      semantics: evidence,
    },
    behavioralStatements: [],
    referencedUrls: [],
    sourceEvidenceIds: ['e:op'],
    reconciliationBasis: [],
    unresolvedClaimGroupIds: [],
  };
}

function execution(
  id: string,
  status: number,
  acceptance: string,
  json?: JsonValue,
  observed?: JsonValue,
): Execution {
  return {
    id,
    rule: 'documented-example',
    response: { status, contentType: 'application/json; charset=utf-8', json },
    validation: {
      acceptance: {
        result: acceptance,
        evidence: observed === undefined ? undefined : { observed },
      },
    },
  };
}

const specificationContract = contract({
  examples: [],
  fields: [],
  variants: [
    {
      status: '200',
      description: 'A page.',
      content: [{ mediaType: 'application/json', schema: { type: 'object' } }],
      evidenceIds: ['e:200'],
    },
    {
      status: '4XX',
      content: [{ mediaType: 'application/problem+json' }],
      evidenceIds: ['e:4xx'],
    },
    { status: '503', content: [], evidenceIds: ['e:503'] },
  ],
});

test('keeps documented and observed variants apart and links consistent ones', () => {
  const executions = [
    execution('documented-example-1', 200, 'accepted', {
      items: [{ id: 1 }],
      next: 'b',
    }),
    execution('omit-limit', 200, 'accepted', { items: [] }),
    execution(
      'invalid-enum-sort',
      200,
      'rejected',
      { status: 'ERROR', message: 'bad sort' },
      'ERROR',
    ),
    execution('omit-required-key', 401, 'rejected', { title: 'Unauthorized' }),
    {
      id: 'blocked',
      rule: 'documented-example',
      response: { skipped: true, status: 0 },
    },
  ];
  const catalog = buildResponseCatalog(
    'operation:get:/v1/items',
    specificationContract,
    executions,
  );
  assert.deepEqual(validateArtifact(RESPONSE_CATALOG_SCHEMA_PATH, catalog), []);
  assert.deepEqual(
    catalog.documented.map((variant) => [variant.id, variant.evidenceIds]),
    [
      ['documented:200', ['e:200']],
      ['documented:4XX', ['e:4xx']],
      ['documented:503', ['e:503']],
    ],
  );
  assert.deepEqual(
    catalog.observed.map((variant) => [
      variant.httpStatus,
      variant.acceptance,
      variant.matchesDocumented,
    ]),
    [
      [200, 'accepted', 'documented:200'],
      [200, 'application-error', 'documented:200'],
      [401, 'rejected', undefined],
    ],
  );
  const accepted = catalog.observed[0];
  assert.equal(accepted.schema.executions, 2);
  assert.deepEqual(accepted.conditionalFields, [
    'items[]',
    'items[].id',
    'next',
  ]);
  assert.deepEqual(catalog.observed[1].applicationStatus, ['ERROR']);
  assert.deepEqual(catalog.summary, {
    documentedStatuses: ['200', '4XX', '503'],
    observedStatuses: [200, 401],
    documentedOnly: ['4XX', '503'],
    observedOnly: [401],
  });
  // 401 has application/json, not the documented problem type, so it is not claimed by 4XX.
});

test('every observed variant references its execution evidence', () => {
  const catalog = buildResponseCatalog(
    'operation:get:/v1/items',
    specificationContract,
    [
      execution('documented-example-1', 200, 'accepted', { ok: true }),
      execution('boolean-details-true', 200, 'accepted', { ok: true }),
    ],
  );
  assert.deepEqual(catalog.observed[0].executions, [
    {
      executionId: 'documented-example-1',
      artifact: 'evidence/documented-example-1.json',
    },
    {
      executionId: 'boolean-details-true',
      artifact: 'evidence/boolean-details-true.json',
    },
  ]);
});

test('prose documentation contributes one unspecified documented variant', () => {
  const prose = contract({
    examples: [{ value: { items: [] }, evidenceIds: ['e:example'] }],
    fields: [
      {
        name: 'items',
        path: 'items',
        pathConfidence: 'explicit',
        type: 'array',
        evidenceIds: ['e:field'],
      },
    ],
  });
  const catalog = buildResponseCatalog('operation:get:/v1/items', prose, [
    execution('documented-example-1', 200, 'accepted', { items: [] }),
  ]);
  assert.deepEqual(
    catalog.documented.map((variant) => [
      variant.status,
      variant.fields,
      variant.evidenceIds,
    ]),
    [
      [
        'unspecified',
        [{ path: 'items', type: 'array', required: undefined }],
        ['e:example', 'e:field'],
      ],
    ],
  );
  assert.equal(catalog.observed[0].matchesDocumented, 'documented:unspecified');
  assert.deepEqual(catalog.summary.documentedOnly, []);
});

test('large payloads become schemas and compact samples, not copied bodies', () => {
  const big = {
    items: Array.from({ length: 2000 }, (_, index) => ({
      id: index,
      text: 'x'.repeat(500),
      nested: { a: { b: { c: { d: 1 } } } },
    })),
  };
  const catalog = buildResponseCatalog(
    'operation:get:/v1/items',
    specificationContract,
    [execution('documented-example-1', 200, 'accepted', big)],
  );
  const serialized = JSON.stringify(catalog);
  assert.ok(serialized.length < 3000, `catalog is ${serialized.length} bytes`);
  const sample = catalog.observed[0].sample as {
    items: Array<{ text: string; nested: unknown }>;
  };
  assert.equal(sample.items.length, 1);
  assert.ok(sample.items[0].text.length <= 81);
  assert.deepEqual(
    catalog.observed[0].schema.fields.map((field) => field.path),
    [
      '$',
      'items',
      'items[]',
      'items[].id',
      'items[].nested',
      'items[].nested.a',
      'items[].nested.a.b',
      'items[].nested.a.b.c',
      'items[].nested.a.b.c.d',
      'items[].text',
    ],
  );
  assert.deepEqual(
    compactSample(
      Object.fromEntries(
        Array.from({ length: 25 }, (_, index) => [`k${index}`, index]),
      ),
    )?.['…' as never],
    '5 more',
  );
});

test('records an unknown acceptance variant without treating it as success or rejection', () => {
  const catalog = buildResponseCatalog(
    'operation:get:/v1/items',
    specificationContract,
    [
      execution(
        'unrecognized-status',
        200,
        'unknown',
        { status: 'MAYBE', items: [] },
        'MAYBE',
      ),
    ],
  );
  assert.deepEqual(validateArtifact(RESPONSE_CATALOG_SCHEMA_PATH, catalog), []);
  assert.equal(catalog.observed.length, 1);
  assert.deepEqual(
    [
      catalog.observed[0].httpStatus,
      catalog.observed[0].acceptance,
      catalog.observed[0].applicationStatus,
      catalog.observed[0].matchesDocumented,
    ],
    [200, 'unknown', ['MAYBE'], 'documented:200'],
  );
  assert.deepEqual(catalog.observed[0].executions, [
    {
      executionId: 'unrecognized-status',
      artifact: 'evidence/unrecognized-status.json',
    },
  ]);
});
