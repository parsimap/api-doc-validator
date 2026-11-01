import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildClaimGroups,
  findSourceConflicts,
} from '../src/evidence/claim-groups.js';
import { EvidenceLedger } from '../src/evidence/ledger.js';
import {
  EVIDENCE_ITEM_SCHEMA_VERSION,
  SOURCE_DESCRIPTOR_SCHEMA_VERSION,
  type EvidenceItem,
  type SourceDescriptor,
} from '../src/evidence/model.js';
import {
  projectPlanningContract,
  type ReconciliationPolicy,
} from '../src/reconciliation/planning.js';

function source(id: string, revision: string): SourceDescriptor {
  return {
    schemaVersion: SOURCE_DESCRIPTOR_SCHEMA_VERSION,
    id,
    kind: 'test/custom-source',
    locator: `memory://${id}`,
    revision: { kind: 'sha256', value: revision.repeat(64) },
    capturedAt: '2026-10-24T10:00:00.000Z',
    provider: { name: 'test-provider', version: '1.0.0' },
  };
}

function evidence(
  id: string,
  sourceId: string,
  value: string,
  modality: EvidenceItem['modality'] = 'declared',
): EvidenceItem {
  return {
    schemaVersion: EVIDENCE_ITEM_SCHEMA_VERSION,
    id,
    subject: {
      id: 'operation:get:/items#parameter:query:limit:type',
      kind: 'operation-parameter',
      operationId: 'operation:get:/items',
      property: 'type',
      path: ['query', 'limit'],
    },
    modality,
    state: 'supports',
    value,
    source: { sourceId },
    provenance: {
      provider: 'test-provider',
      capturedAt: '2026-10-24T10:00:00.000Z',
    },
  };
}

test('stores arbitrary source counts and protects immutable snapshots', () => {
  const ledger = new EvidenceLedger();
  const firstSource = source('source:first', 'a');
  const secondSource = source('source:second', 'b');
  const firstEvidence = evidence('evidence:first', firstSource.id, 'integer');
  ledger.addSource(firstSource);
  ledger.addEvidence(firstEvidence);
  ledger.addSource(secondSource);
  ledger.addEvidence(
    evidence('evidence:second', secondSource.id, 'integer', 'observed'),
  );

  firstSource.kind = 'mutated/source';
  firstEvidence.value = 'string';
  const snapshot = ledger.snapshot();
  assert.equal(snapshot.sources.length, 2);
  assert.equal(
    snapshot.sources.find((entry) => entry.id === 'source:first')?.kind,
    'test/custom-source',
  );
  assert.equal(
    snapshot.evidence.find((entry) => entry.id === 'evidence:first')?.value,
    'integer',
  );
  assert.throws(
    () => ledger.addSource({ ...source('source:first', 'c') }),
    /cannot be reused/,
  );
});

test('groups evidence by subject and preserves every source in conflicts', () => {
  const items = [
    evidence('evidence:first', 'source:first', 'integer'),
    evidence('evidence:second', 'source:second', 'string', 'observed'),
  ];
  const groups = buildClaimGroups(items);
  const conflicts = findSourceConflicts(groups);

  assert.equal(groups.length, 1);
  assert.equal(groups[0].status, 'conflict');
  assert.deepEqual(groups[0].modalities, ['declared', 'observed']);
  assert.deepEqual(groups[0].evidenceIds, [
    'evidence:first',
    'evidence:second',
  ]);
  assert.equal(conflicts.length, 1);
  assert.deepEqual(conflicts[0].evidenceIds, groups[0].evidenceIds);
});

test('projects exact agreement with a named rule without mutating evidence or candidates', () => {
  const items = [
    evidence('evidence:first', 'source:first', 'integer'),
    evidence('evidence:second', 'source:second', 'integer'),
  ];
  const groups = buildClaimGroups(items);
  const candidate = {
    id: 'operation:get:/items',
    contract: {
      endpoint: { method: 'GET', path: '/items' },
      parameters: [{ name: 'limit', location: 'query', type: 'integer' }],
    },
    sourceEvidenceIds: items.map((item) => item.id),
    confidence: 'high' as const,
  };
  const originalCandidate = structuredClone(candidate);
  const originalGroups = structuredClone(groups);
  const projection = projectPlanningContract(candidate, groups);

  assert.equal(projection.executable, true);
  assert.equal(
    projection.reconciliationBasis[0].ruleId,
    'core:exact-agreement',
  );
  assert.equal(projection.reconciliationBasis[0].selectedValue, 'integer');
  assert.deepEqual(candidate, originalCandidate);
  assert.deepEqual(groups, originalGroups);
  assert.notEqual(projection.contract, candidate.contract);
});

test('does not infer source authority when claims conflict', () => {
  const items = [
    evidence('evidence:first', 'source:first', 'integer'),
    evidence('evidence:second', 'source:second', 'string'),
  ];
  const candidate = {
    id: 'operation:get:/items',
    contract: { endpoint: { method: 'GET', path: '/items' } },
    sourceEvidenceIds: items.map((item) => item.id),
    confidence: 'high' as const,
  };
  const projection = projectPlanningContract(
    candidate,
    buildClaimGroups(items),
  );

  assert.equal(projection.executable, false);
  assert.equal(projection.reconciliationBasis[0].status, 'unresolved');
  assert.equal(projection.reconciliationBasis[0].selectedValue, undefined);
  assert.equal(projection.unresolvedClaimGroupIds.length, 1);
});

test('treats overlapping policies as unresolved instead of using list order', () => {
  const group = buildClaimGroups([
    evidence('evidence:first', 'source:first', 'integer'),
  ]);
  const policy = (id: string): ReconciliationPolicy => ({
    id,
    appliesTo: () => true,
    resolve: (claimGroup) => ({
      ruleId: id,
      claimGroupId: claimGroup.id,
      status: 'selected',
      selectedValue: 'integer',
      evidenceIds: claimGroup.evidenceIds,
      reason: 'test',
    }),
  });
  const projection = projectPlanningContract(
    {
      id: 'operation:get:/items',
      contract: { endpoint: { method: 'GET', path: '/items' } },
      sourceEvidenceIds: ['evidence:first'],
      confidence: 'high',
    },
    group,
    [policy('policy:first'), policy('policy:second')],
  );

  assert.equal(projection.executable, false);
  assert.equal(
    projection.reconciliationBasis[0].ruleId,
    'core:ambiguous-policy',
  );
});

test('rejects a planning candidate without supporting evidence', () => {
  assert.throws(
    () =>
      projectPlanningContract(
        {
          id: 'operation:get:/items',
          contract: { endpoint: { method: 'GET', path: '/items' } },
          sourceEvidenceIds: [],
          confidence: 'low',
        },
        [],
      ),
    /supporting evidence reference/,
  );
});

test('subjects that differ only by an undefined optional field form one claim group', () => {
  const declared = evidence('evidence:a', 'source:a', 'GET');
  const withUndefinedPath: EvidenceItem = {
    ...declared,
    subject: {
      id: 'operation:get:/items#method',
      kind: 'operation',
      operationId: 'operation:get:/items',
      property: 'method',
      path: undefined,
    },
  };
  const withoutPath: EvidenceItem = {
    ...evidence('evidence:b', 'source:b', 'GET'),
    subject: {
      id: 'operation:get:/items#method',
      kind: 'operation',
      operationId: 'operation:get:/items',
      property: 'method',
    },
  };
  const groups = buildClaimGroups([withUndefinedPath, withoutPath]);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].status, 'agreement');
});

function parameterEvidence(
  id: string,
  sourceId: string,
  name: string,
  property: string,
  value: EvidenceItem['value'],
): EvidenceItem {
  return {
    ...evidence(id, sourceId, ''),
    subject: {
      id: `operation:get:/items#parameter:query:${name}:${property}`,
      kind: 'operation-parameter',
      operationId: 'operation:get:/items',
      property,
      path: ['query', name],
    },
    value,
  };
}

function exampleGroup(items: EvidenceItem[], name: string) {
  return buildClaimGroups(items).find(
    (group) =>
      group.subject.id ===
      `operation:get:/items#parameter:query:${name}:example`,
  );
}

test('compares text examples as the declared scalar type, keeping original evidence values', () => {
  const items = [
    parameterEvidence(
      'evidence:docs-type',
      'source:docs',
      'limit',
      'type',
      'integer',
    ),
    parameterEvidence(
      'evidence:docs-example',
      'source:docs',
      'limit',
      'example',
      2,
    ),
    parameterEvidence(
      'evidence:postman-example',
      'source:postman',
      'limit',
      'example',
      '2',
    ),
    parameterEvidence(
      'evidence:docs-flag-type',
      'source:docs',
      'flag',
      'type',
      'boolean',
    ),
    parameterEvidence(
      'evidence:docs-flag',
      'source:docs',
      'flag',
      'example',
      true,
    ),
    parameterEvidence(
      'evidence:postman-flag',
      'source:postman',
      'flag',
      'example',
      'true',
    ),
  ];
  for (const name of ['limit', 'flag']) {
    const group = exampleGroup(items, name);
    assert.equal(group?.status, 'agreement', name);
    assert.equal(group?.values.length, 1);
    assert.equal(
      typeof group?.values[0].value,
      name === 'limit' ? 'number' : 'boolean',
    );
    assert.equal(group?.evidenceIds.length, 2);
  }
  assert.equal(
    items.find((item) => item.id === 'evidence:postman-example')?.value,
    '2',
  );
});

test('genuine differences, non-canonical text and conflicting type declarations stay conflicts', () => {
  const base = [
    parameterEvidence(
      'evidence:type',
      'source:docs',
      'limit',
      'type',
      'integer',
    ),
    parameterEvidence('evidence:docs', 'source:docs', 'limit', 'example', 2),
  ];
  assert.equal(
    exampleGroup(
      [
        ...base,
        parameterEvidence(
          'evidence:pm',
          'source:postman',
          'limit',
          'example',
          '3',
        ),
      ],
      'limit',
    )?.status,
    'conflict',
  );
  assert.equal(
    exampleGroup(
      [
        ...base,
        parameterEvidence(
          'evidence:pm',
          'source:postman',
          'limit',
          'example',
          '02',
        ),
      ],
      'limit',
    )?.status,
    'conflict',
  );
  assert.equal(
    exampleGroup(
      [
        ...base,
        parameterEvidence(
          'evidence:pm',
          'source:postman',
          'limit',
          'example',
          'two',
        ),
      ],
      'limit',
    )?.status,
    'conflict',
  );
  const conflictingTypes = [
    ...base,
    parameterEvidence(
      'evidence:other-type',
      'source:openapi',
      'limit',
      'type',
      'string',
    ),
    parameterEvidence('evidence:pm', 'source:postman', 'limit', 'example', '2'),
  ];
  assert.equal(exampleGroup(conflictingTypes, 'limit')?.status, 'conflict');
  // Without any declared type, text and numbers are not coerced.
  assert.equal(
    exampleGroup(
      [
        parameterEvidence(
          'evidence:docs',
          'source:docs',
          'limit',
          'example',
          2,
        ),
        parameterEvidence(
          'evidence:pm',
          'source:postman',
          'limit',
          'example',
          '2',
        ),
      ],
      'limit',
    )?.status,
    'conflict',
  );
});
