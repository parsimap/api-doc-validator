import test from 'node:test';
import assert from 'node:assert/strict';
import {
  findOperationSetConflicts,
  operationSupport,
} from '../src/evidence/operation-sets.js';
import {
  EVIDENCE_ITEM_SCHEMA_VERSION,
  SOURCE_DESCRIPTOR_SCHEMA_VERSION,
  type EvidenceItem,
  type SourceDescriptor,
} from '../src/evidence/model.js';
import type { EvidenceLedgerSnapshot } from '../src/evidence/ledger.js';

const configured = ['docs', 'collection'];
const capturedAt = '2026-11-22T10:00:00.000Z';

function source(id: string, kind: string, memberOf?: string): SourceDescriptor {
  return {
    schemaVersion: SOURCE_DESCRIPTOR_SCHEMA_VERSION,
    id,
    kind,
    locator: `${id}.json`,
    revision: { kind: 'sha256', value: '0'.repeat(64) },
    capturedAt,
    provider: { name: 'test', version: '1.0.0' },
    lineage: memberOf
      ? [{ relation: 'member-of', sourceId: memberOf }]
      : undefined,
  };
}

function identity(
  sourceId: string,
  operationId: string,
  properties: Array<'method' | 'path'> = ['method', 'path'],
): EvidenceItem[] {
  const [, method, path] = operationId.split(':');
  return properties.map((property) => ({
    schemaVersion: EVIDENCE_ITEM_SCHEMA_VERSION,
    id: `evidence:${sourceId}:${operationId}:${property}`,
    subject: {
      id: `${operationId}#${property}`,
      kind: 'operation',
      operationId,
      property,
    },
    modality: 'declared',
    state: 'supports',
    value: property === 'method' ? method.toUpperCase() : path,
    source: { sourceId },
    provenance: { provider: 'test', capturedAt },
  }));
}

function ledger(evidence: EvidenceItem[]): EvidenceLedgerSnapshot {
  return {
    schemaVersion: '1.0.0',
    sources: [
      source('docs', 'documentation/html'),
      source('docs-page-a', 'documentation/html', 'docs'),
      source('docs-page-b', 'documentation/html', 'docs'),
      source('collection', 'collection/postman'),
    ],
    evidence,
  };
}

test('counts configured sources instead of individual provider snapshots', () => {
  const operationId = 'operation:get:/items';
  const support = operationSupport(
    ledger([
      ...identity('docs-page-a', operationId),
      ...identity('docs-page-b', operationId),
      ...identity('collection', operationId),
    ]),
    configured,
  );

  assert.deepEqual(support, [
    {
      operationId,
      sourceIds: ['collection', 'docs'],
      evidenceIds: [
        `evidence:collection:${operationId}:method`,
        `evidence:collection:${operationId}:path`,
        `evidence:docs-page-a:${operationId}:method`,
        `evidence:docs-page-a:${operationId}:path`,
        `evidence:docs-page-b:${operationId}:method`,
        `evidence:docs-page-b:${operationId}:path`,
      ],
    },
  ]);
});

test('requires a complete method and path identity from one logical source', () => {
  const operationId = 'operation:post:/items';
  assert.deepEqual(
    operationSupport(
      ledger([
        ...identity('docs-page-a', operationId, ['method']),
        ...identity('collection', operationId),
      ]),
      configured,
    )[0].sourceIds,
    ['collection'],
  );
});

test('records an operation-set conflict for each configured source that lacks the operation', () => {
  const getItems = 'operation:get:/items';
  const postItems = 'operation:post:/items';
  const support = operationSupport(
    ledger([
      ...identity('docs-page-a', getItems),
      ...identity('collection', getItems),
      ...identity('collection', postItems),
    ]),
    configured,
  );

  const conflicts = findOperationSetConflicts(support, ['docs', 'collection']);
  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0].operationId, postItems);
  assert.deepEqual(conflicts[0].supportingSourceIds, ['collection']);
  assert.deepEqual(conflicts[0].missingSourceIds, ['docs']);
  assert.deepEqual(conflicts[0].evidenceIds, [
    `evidence:collection:${postItems}:method`,
    `evidence:collection:${postItems}:path`,
  ]);
});

test('evidence from a source that is not configured supports no operation', () => {
  const rescued = 'operation:get:/rescue';
  const both = 'operation:get:/items';
  const evidence = ledger([
    ...identity('override', rescued),
    ...identity('override', both),
    ...identity('docs-page-a', both),
    ...identity('collection', both),
  ]);
  evidence.sources.push(source('override', 'manual/override'));
  const support = operationSupport(evidence, configured);

  // An identity only a manual override supplies has no configured support at all.
  assert.deepEqual(
    support.map((entry) => entry.operationId),
    [both],
  );
  assert.deepEqual(support[0].sourceIds, ['collection', 'docs']);
  assert.ok(
    support[0].evidenceIds.every((id) => !id.startsWith('evidence:override:')),
  );
  assert.deepEqual(findOperationSetConflicts(support, configured), []);
});
