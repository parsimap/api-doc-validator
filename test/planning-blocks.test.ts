import test from 'node:test';
import assert from 'node:assert/strict';
import {
  concretePathSegment,
  declaredRoutes,
  identifyingSources,
  planningBlockFor,
} from '../src/run/planning-blocks.js';
import { uncoveredIdentityCandidates } from '../src/run/uncovered-identities.js';
import {
  EVIDENCE_ITEM_SCHEMA_VERSION,
  type EvidenceItem,
} from '../src/evidence/model.js';
import type { DocumentationContract } from '../src/types.js';

test('a segment that looks like a concrete value marks the path as concrete', () => {
  for (const [path, segment] of [
    ['/items/42', '42'],
    [
      '/orders/9f2c1a7e-0b3d-4c5e-8f9a-1b2c3d4e5f60',
      '9f2c1a7e-0b3d-4c5e-8f9a-1b2c3d4e5f60',
    ],
    ['/blobs/deadbeef01', 'deadbeef01'],
    ['/users/:id', ':id'],
    ['/users/<id>', '<id>'],
    ['/users/{id/profile', '{id'],
    ['/items/42?verbose=true', '42'],
  ])
    assert.equal(concretePathSegment(path), segment, path);
  for (const path of [
    '/items',
    '/items/{id}',
    '/files/{name}.{ext}',
    '/v1/items',
    '/geocode/forward',
    '/deadbeef',
    '/',
  ])
    assert.equal(concretePathSegment(path), undefined, path);
});

const contract = (
  method: string,
  path: string,
  parameters: DocumentationContract['parameters'] = [],
): DocumentationContract => ({ endpoint: { method, path }, parameters });

test('the concrete-path rule blocks documented and evidence-only operations alike', () => {
  for (const evidenceOnly of [false, true]) {
    const block = planningBlockFor(contract('GET', '/items/42'), {
      evidenceOnly,
      identifiedBy: ['source:docs'],
    });
    assert.equal(block?.code, 'CONCRETE_PATH');
    assert.match(block?.reason ?? '', /segment "42"/);
    assert.deepEqual(block?.identifiedBy, ['source:docs']);
  }
  assert.equal(
    planningBlockFor(contract('GET', '/items/{id}'), {
      evidenceOnly: false,
      identifiedBy: [],
    }),
    undefined,
  );
});

test('an evidence-only contract needs settled locations and no request body', () => {
  const options = { evidenceOnly: true, identifiedBy: ['source:collection'] };
  assert.equal(
    planningBlockFor(
      contract('GET', '/search', [
        { name: 'q', location: 'query', example: 'x' },
      ]),
      options,
    ),
    undefined,
  );
  const unlocated = planningBlockFor(
    contract('GET', '/search', [{ name: 'q' }]),
    options,
  );
  assert.equal(unlocated?.code, 'PARAMETER_LOCATION_UNKNOWN');
  assert.match(unlocated?.reason ?? '', /"q"/);
  const bodyField = planningBlockFor(
    contract('DELETE', '/items', [{ name: 'ids', location: 'body' }]),
    options,
  );
  assert.equal(bodyField?.code, 'NO_REQUEST_BODY_EVIDENCE');
  assert.match(bodyField?.reason ?? '', /request-body fields \("ids"\)/);
  const write = planningBlockFor(
    contract('POST', '/orders', [{ name: 'dry', location: 'query' }]),
    options,
  );
  assert.equal(write?.code, 'NO_REQUEST_BODY_EVIDENCE');
  // A documented contract keeps today's rules: only the path rule applies to it here.
  assert.equal(
    planningBlockFor(contract('POST', '/orders', [{ name: 'dry' }]), {
      evidenceOnly: false,
      identifiedBy: [],
    }),
    undefined,
  );
});

test('an evidence-only contract needs a value for every path template and required parameter', () => {
  const options = { evidenceOnly: true, identifiedBy: ['source:collection'] };
  const template = planningBlockFor(
    contract('GET', '/items/{id}', [
      { name: 'verbose', location: 'query', example: '1' },
    ]),
    options,
  );
  assert.equal(template?.code, 'PARAMETER_VALUE_UNKNOWN');
  assert.match(template?.reason ?? '', /no value for "id"/);
  // A path template needs a valued parameter located in the path, not a query parameter of that name.
  assert.equal(
    planningBlockFor(
      contract('GET', '/items/{id}', [
        { name: 'id', location: 'query', example: '7' },
      ]),
      options,
    )?.code,
    'PARAMETER_VALUE_UNKNOWN',
  );
  const required = planningBlockFor(
    contract('GET', '/search', [
      { name: 'q', location: 'query', required: true },
    ]),
    options,
  );
  assert.equal(required?.code, 'PARAMETER_VALUE_UNKNOWN');
  // `unknown`, or any location a request cannot carry, is unsettled like a missing one (#186).
  for (const location of [undefined, 'unknown', 'somewhere'])
    assert.equal(
      planningBlockFor(
        contract('GET', '/search', [
          { name: 'q', location, example: 'x' } as never,
        ]),
        options,
      )?.code,
      'PARAMETER_LOCATION_UNKNOWN',
      String(location),
    );
  assert.match(required?.reason ?? '', /no value for "q"/);
  for (const parameters of [
    [{ name: 'id', location: 'path', example: '7' }],
    [{ name: 'id', location: 'path', default: '7' }],
    [{ name: 'id', location: 'path', allowedValues: ['7'] }],
  ])
    assert.equal(
      planningBlockFor(contract('GET', '/items/{id}', parameters), options),
      undefined,
    );
  // A documented contract keeps today's rules.
  assert.equal(
    planningBlockFor(contract('GET', '/items/{id}'), {
      evidenceOnly: false,
      identifiedBy: [],
    }),
    undefined,
  );
});

test('an existing planning block is kept as it is', () => {
  const planningBlock = {
    code: 'OPERATION_CONTRACT_UNAVAILABLE' as const,
    reason: 'No contract.',
    identifiedBy: ['source:collection'],
  };
  assert.equal(
    planningBlockFor(
      { ...contract('GET', '/items/42'), planningBlock },
      { evidenceOnly: true, identifiedBy: [] },
    ),
    planningBlock,
  );
});

function item(
  id: string,
  operationId: string,
  kind: string,
  property: string,
  value: unknown,
  path?: string[],
  sourceId = 'source:collection',
): EvidenceItem {
  return {
    schemaVersion: EVIDENCE_ITEM_SCHEMA_VERSION,
    id,
    subject: {
      id: `${operationId}#${path ? `${path.join(':')}:` : ''}${property}`,
      kind,
      operationId,
      property,
      ...(path ? { path } : {}),
    },
    modality: 'declared',
    state: 'supports',
    value: value as EvidenceItem['value'],
    source: { sourceId, pointer: id },
    provenance: { provider: 'test', capturedAt: '2026-11-23T00:00:00.000Z' },
  };
}

test('an evidence-only operation is seeded with the parameters its evidence describes', () => {
  const operation = 'operation:get:/search';
  const evidence = [
    item('e1', operation, 'operation', 'method', 'GET'),
    item('e2', operation, 'operation', 'path', '/search'),
    item('e3', operation, 'operation-parameter', 'location', 'query', [
      'query',
      'q',
    ]),
    item('e4', operation, 'operation-parameter', 'example', 'tehran', [
      'query',
      'q',
    ]),
    item(
      'e5',
      operation,
      'operation-parameter',
      'enum',
      ['a', 'b'],
      ['query', 'mode'],
    ),
    item('e6', operation, 'operation-parameter', 'location', 'query', [
      'query',
      'mode',
    ]),
    item(
      'e7',
      operation,
      'operation-parameter',
      'location',
      'body',
      ['body', 'mode'],
      'source:other',
    ),
  ];
  const [listed] = uncoveredIdentityCandidates(evidence, [], []);
  assert.equal(listed.contract.planningBlock, undefined);
  assert.deepEqual(listed.contract.parameters, [
    // Two sources state different locations, so neither is chosen here.
    { name: 'mode', location: undefined, allowedValues: ['a', 'b'] },
    { name: 'q', location: 'query', example: 'tehran' },
  ]);
  assert.deepEqual(listed.sourceEvidenceIds, [
    'e1',
    'e2',
    'e3',
    'e4',
    'e5',
    'e6',
    'e7',
  ]);
  assert.deepEqual(identifyingSources(operation, evidence), [
    'source:collection',
  ]);
});

test('one source placing a name in two locations seeds two parameters; sources that disagree seed one unsettled row (#186)', () => {
  const operation = 'operation:get:/evidence';
  const located = (id: string, location: string, sourceId?: string) =>
    item(
      id,
      operation,
      'operation-parameter',
      'location',
      location,
      [location, 'selector'],
      sourceId,
    );
  const identity = [
    item('e1', operation, 'operation', 'method', 'GET'),
    item('e2', operation, 'operation', 'path', '/evidence'),
  ];
  const rows = (evidence: EvidenceItem[]) =>
    uncoveredIdentityCandidates(evidence, [], [])[0].contract.parameters?.map(
      (parameter) => [parameter.name, parameter.location],
    );
  assert.deepEqual(
    rows([...identity, located('e3', 'query'), located('e4', 'header')]),
    [
      ['selector', 'header'],
      ['selector', 'query'],
    ],
  );
  assert.deepEqual(
    rows([
      ...identity,
      located('e3', 'query'),
      located('e4', 'header', 'source:other'),
    ]),
    [['selector', undefined]],
  );
});

test('only the base path, a declared route, or a configured pattern changes the concrete-path rule (#179)', () => {
  // A digit-only segment is not exempt by position alone.
  assert.equal(concretePathSegment('/2/tweets'), '2');
  assert.equal(concretePathSegment('/v1/reports/2024'), '2024');
  assert.equal(
    concretePathSegment('/2/tweets', { basePath: '/2/' }),
    undefined,
  );
  assert.equal(
    concretePathSegment('/api/1/users', { basePath: '/api/1' }),
    undefined,
  );
  assert.equal(concretePathSegment('/2/tweets/42', { basePath: '/2' }), '42');
  assert.equal(concretePathSegment('/3/tweets', { basePath: '/2' }), '3');
  assert.equal(
    concretePathSegment('/status/404', { declaredRoutes: ['/status/404'] }),
    undefined,
  );
  assert.equal(
    concretePathSegment('/status/500', { declaredRoutes: ['/status/404'] }),
    '500',
  );
  const patterns = [/^acct_[A-Za-z0-9]{8,}$/];
  assert.equal(
    concretePathSegment('/v1/accounts/acct_1Nv0FGQ9RKHgCVdK'),
    undefined,
  );
  assert.equal(
    concretePathSegment('/v1/accounts/acct_1Nv0FGQ9RKHgCVdK', {
      concreteSegmentPatterns: patterns,
    }),
    'acct_1Nv0FGQ9RKHgCVdK',
  );
  // A configured pattern applies even to a declared route.
  assert.equal(
    concretePathSegment('/v1/accounts/acct_1Nv0FGQ9RKHgCVdK', {
      declaredRoutes: ['/v1/accounts/acct_1Nv0FGQ9RKHgCVdK'],
      concreteSegmentPatterns: patterns,
    }),
    'acct_1Nv0FGQ9RKHgCVdK',
  );
});

test('route declarations come only from marked path evidence for the operation (#179)', () => {
  const item = (
    operationId: string,
    value: string,
    metadata?: Record<string, string>,
  ): EvidenceItem => ({
    schemaVersion: EVIDENCE_ITEM_SCHEMA_VERSION,
    id: `${operationId}:${value}`,
    subject: {
      id: `${operationId}#path`,
      kind: 'operation',
      operationId,
      property: 'path',
    },
    modality: 'declared',
    state: 'supports',
    value,
    source: { sourceId: 'source:x' },
    provenance: { provider: 'test', capturedAt: '2026-01-01T00:00:00.000Z' },
    ...(metadata ? { metadata } : {}),
  });
  const marked = { 'path:declaration': 'route-template' };
  assert.deepEqual(
    declaredRoutes('operation:get:/status/404', [
      item('operation:get:/status/404', '/status/404', marked),
      item('operation:get:/status/404', '/status/404'),
      item('operation:get:/other', '/other', marked),
    ]),
    ['/status/404'],
  );
});
