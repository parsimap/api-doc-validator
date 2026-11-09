import test from 'node:test';
import assert from 'node:assert/strict';
import { uncoveredIdentityCandidates } from '../src/run/uncovered-identities.js';
import {
  EVIDENCE_ITEM_SCHEMA_VERSION,
  SOURCE_DESCRIPTOR_SCHEMA_VERSION,
  type EvidenceItem,
  type OperationCandidate,
  type SourceDescriptor,
} from '../src/evidence/model.js';
import { operationId } from '../src/evidence/identity.js';

function source(id: string, kind: string, locator: string): SourceDescriptor {
  return {
    schemaVersion: SOURCE_DESCRIPTOR_SCHEMA_VERSION,
    id,
    kind,
    locator,
    revision: { kind: 'sha256', value: '0'.repeat(64) },
    capturedAt: '2026-11-09T10:00:00.000Z',
    provider: { name: `${kind}-provider`, version: '1.0.0' },
  };
}

function identity(
  sourceId: string,
  method: string,
  path: string,
  properties: Array<'method' | 'path'> = ['method', 'path'],
): EvidenceItem[] {
  const operation = operationId(method, path);
  return properties.map((property) => ({
    schemaVersion: EVIDENCE_ITEM_SCHEMA_VERSION,
    id: `evidence:${sourceId}:${operation}:${property}`,
    subject: {
      id: `${operation}#${property}`,
      kind: 'operation',
      operationId: operation,
      property,
    },
    modality: 'declared',
    state: 'supports',
    value: property === 'method' ? method : path,
    source: { sourceId, pointer: `${property}-pointer` },
    provenance: {
      provider: 'test',
      capturedAt: '2026-11-09T10:00:00.000Z',
    },
  }));
}

function candidate(method: string, path: string): OperationCandidate {
  return {
    id: operationId(method, path),
    contract: { endpoint: { method, path } },
    sourceEvidenceIds: [],
    confidence: 'high',
  };
}

const sources = [
  source('source:catalog', 'acme/catalog', 'catalog.json'),
  source(
    'source:page',
    'documentation/html',
    'https://docs.example.test/items',
  ),
  source('source:collection', 'collection/postman', 'collection.json'),
];

test('lists an operation that any source identifies without a candidate, blocked from planning', () => {
  // A plugin provider kind, not a built-in one: the rule does not depend on source kind.
  const [listed] = uncoveredIdentityCandidates(
    identity('source:catalog', 'DELETE', '/items/{id}'),
    sources,
    [],
  );
  assert.equal(listed.id, 'operation:delete:/items/{id}');
  assert.equal(listed.confidence, 'low');
  assert.deepEqual(listed.contract.endpoint, {
    method: 'DELETE',
    path: '/items/{id}',
    evidence: { source: 'path-pointer' },
  });
  assert.deepEqual(listed.contract.sampleRequests, []);
  assert.equal(listed.contract.documentationUrl, undefined);
  assert.deepEqual(listed.contract.planningBlock?.identifiedBy, [
    'source:catalog',
  ]);
  assert.equal(
    listed.contract.planningBlock?.code,
    'OPERATION_CONTRACT_UNAVAILABLE',
  );
  assert.match(
    listed.contract.planningBlock?.reason ?? '',
    /identified only by catalog\.json \(acme\/catalog\)/,
  );
  assert.deepEqual(listed.sourceEvidenceIds, [
    'evidence:source:catalog:operation:delete:/items/{id}:method',
    'evidence:source:catalog:operation:delete:/items/{id}:path',
  ]);
});

test('names every identifying source and takes the documentation URL from a documentation source', () => {
  const [listed] = uncoveredIdentityCandidates(
    [
      ...identity('source:collection', 'POST', '/items'),
      ...identity('source:page', 'POST', '/items'),
    ],
    sources,
    [],
  );
  assert.deepEqual(listed.contract.planningBlock?.identifiedBy, [
    'source:collection',
    'source:page',
  ]);
  assert.equal(
    listed.contract.documentationUrl,
    'https://docs.example.test/items',
  );
});

test('skips identities a candidate covers, including a concrete path under its template', () => {
  assert.deepEqual(
    uncoveredIdentityCandidates(
      [
        ...identity('source:collection', 'GET', '/items'),
        ...identity('source:collection', 'GET', '/items/42'),
      ],
      sources,
      [candidate('GET', '/items'), candidate('GET', '/items/{id}')],
    ),
    [],
  );
  // The same path with another method is a different operation.
  assert.deepEqual(
    uncoveredIdentityCandidates(
      identity('source:collection', 'POST', '/items/42'),
      sources,
      [candidate('GET', '/items/{id}')],
    ).map((listed) => listed.id),
    ['operation:post:/items/42'],
  );
});

test('needs both method and path, ignores non-supporting evidence, and is order-independent', () => {
  const methodOnly = identity('source:catalog', 'PUT', '/a', ['method']);
  const contradicted = identity('source:catalog', 'PATCH', '/b').map(
    (item) => ({
      ...item,
      state: 'contradicts' as const,
    }),
  );
  const complete = [
    ...identity('source:catalog', 'GET', '/z'),
    ...identity('source:page', 'GET', '/c'),
  ];
  const evidence = [...methodOnly, ...contradicted, ...complete];
  const forward = uncoveredIdentityCandidates(evidence, sources, []);
  assert.deepEqual(
    forward.map((listed) => listed.id),
    ['operation:get:/c', 'operation:get:/z'],
  );
  assert.deepEqual(
    uncoveredIdentityCandidates([...evidence].reverse(), sources, []),
    forward,
  );
});
