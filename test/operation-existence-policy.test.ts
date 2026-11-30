import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyOperationExistencePlanningPolicy,
  operationExistenceDecisions,
  operationExistenceFinding,
} from '../src/reconciliation/operation-existence.js';
import { validateReconciliationConfiguration } from '../src/reconciliation/configured.js';
import {
  fullyExaminedSourceIds,
  findOperationSetConflicts,
} from '../src/evidence/operation-sets.js';
import { buildInventory } from '../src/output/run-artifacts.js';
import { validateArtifact } from '../src/output/artifact-validation.js';
import { INVENTORY_SCHEMA_PATH } from '../src/output/schemas/run.js';
import type { DocumentationContract, ReportEntry } from '../src/types.js';

const support = [
  {
    operationId: 'operation:get:/documented',
    sourceIds: ['docs', 'collection'],
    evidenceIds: ['docs-method', 'docs-path'],
  },
  {
    operationId: 'operation:post:/collection-only',
    sourceIds: ['collection'],
    evidenceIds: ['collection-method', 'collection-path'],
  },
];

const policy = {
  id: 'documented-operations',
  referenceSources: ['spec', 'docs'],
  outsideReferenceSources: 'do-not-plan' as const,
};

test('operation reference sources use union membership and retain every operation', () => {
  const decisions = operationExistenceDecisions(
    [policy],
    support.map((entry) => entry.operationId),
    support,
  );
  assert.deepEqual(
    decisions.map((decision) => [
      decision.operationId,
      decision.membership,
      decision.referenceSourceIds,
    ]),
    [
      ['operation:get:/documented', 'inside-reference-set', ['docs', 'spec']],
      [
        'operation:post:/collection-only',
        'outside-reference-set',
        ['docs', 'spec'],
      ],
    ],
  );
});

test('do-not-plan adds an explicit block only outside the reference set', () => {
  const decisions = operationExistenceDecisions(
    [policy],
    support.map((entry) => entry.operationId),
    support,
  );
  const contract: DocumentationContract = {
    endpoint: { method: 'POST', path: '/collection-only' },
  };
  assert.equal(
    applyOperationExistencePlanningPolicy(contract, decisions[0]),
    contract,
  );
  assert.deepEqual(
    applyOperationExistencePlanningPolicy(contract, decisions[1]).planningBlock,
    {
      code: 'OUTSIDE_REFERENCE_SOURCES',
      reason:
        'operation:post:/collection-only is not identified by any reference source configured by config:documented-operations; it remains listed, but no request was planned.',
      identifiedBy: ['collection'],
    },
  );
});

test('finding disposition derives a finding without erasing the operation-set conflict', () => {
  const [decision] = operationExistenceDecisions(
    [{ ...policy, outsideReferenceSources: 'finding' }],
    ['operation:post:/collection-only'],
    support,
  );
  const finding = operationExistenceFinding(decision);
  assert.equal(finding?.category, 'operation-outside-reference-sources');
  assert.deepEqual(finding?.details?.referenceSourceIds, ['docs', 'spec']);
  assert.equal(
    findOperationSetConflicts(support, ['docs', 'collection']).some(
      (conflict) => conflict.operationId === 'operation:post:/collection-only',
    ),
    true,
  );
});

test('operation-existence policy validation rejects unknown sources and multiple policies', () => {
  const issues = validateReconciliationConfiguration(
    {
      operationExistence: [
        policy,
        {
          id: 'second',
          referenceSources: ['missing'],
          outsideReferenceSources: 'list',
        },
      ],
    },
    ['docs', 'collection', 'spec'],
  );
  assert.deepEqual(
    issues.map((issue) => issue.path),
    [
      'reconciliation.operationExistence',
      'reconciliation.operationExistence.1.referenceSources.0',
    ],
  );
});

test('inventory records applied policy state while no-policy output stays unchanged', () => {
  const entry: ReportEntry = {
    slug: 'post-collection-only',
    dir: 'endpoints/post-collection-only',
    report: {
      operation: { method: 'POST', path: '/collection-only' },
      executions: [],
      findings: [],
      decisions: [],
    },
    openapiInput: {},
  };
  const withoutPolicy = buildInventory([entry]);
  assert.equal(
    JSON.stringify(withoutPolicy),
    JSON.stringify(buildInventory([entry], [], undefined, undefined, [], [])),
  );
  const [decision] = operationExistenceDecisions(
    [policy],
    ['operation:post:/collection-only'],
    support,
  );
  const withPolicy = buildInventory(
    [entry],
    [],
    undefined,
    undefined,
    [],
    [decision],
  );
  assert.deepEqual(withPolicy.operations[0].operationExistencePolicy, {
    ruleId: 'config:documented-operations',
    referenceSourceIds: ['docs', 'spec'],
    disposition: 'do-not-plan',
    membership: 'outside-reference-set',
  });
  assert.equal(withPolicy.schemaVersion, '1.4.0');
  assert.deepEqual(validateArtifact(INVENTORY_SCHEMA_PATH, withPolicy), []);
  assert.notDeepEqual(
    validateArtifact(INVENTORY_SCHEMA_PATH, {
      ...withPolicy,
      schemaVersion: '1.3.0',
    }),
    [],
  );
});

test('membership is unknown when no examined reference identifies an operation but a reference was not examined (#188)', () => {
  const decide = (examined: string[]) =>
    operationExistenceDecisions(
      [policy],
      support.map((entry) => entry.operationId),
      support,
      examined,
    ).map((decision) => [
      decision.operationId,
      decision.membership,
      decision.unexaminedReferenceSourceIds,
    ]);
  // `docs` identifies the first operation, so it is inside whatever else was examined.
  assert.deepEqual(decide(['docs', 'collection']), [
    ['operation:get:/documented', 'inside-reference-set', undefined],
    ['operation:post:/collection-only', 'membership-unknown', ['spec']],
  ]);
  assert.deepEqual(decide(['docs', 'spec', 'collection']), [
    ['operation:get:/documented', 'inside-reference-set', undefined],
    ['operation:post:/collection-only', 'outside-reference-set', undefined],
  ]);
  const [, unknown] = operationExistenceDecisions(
    [policy],
    support.map((entry) => entry.operationId),
    support,
    ['docs', 'collection'],
  );
  const block = applyOperationExistencePlanningPolicy(
    { endpoint: { method: 'POST', path: '/collection-only' } },
    unknown,
  ).planningBlock;
  assert.equal(block?.code, 'REFERENCE_SOURCES_UNEXAMINED');
  assert.match(
    block?.reason ?? '',
    /Operation discovery was incomplete for spec/,
  );
  // An unknown membership is not evidence of a missing operation, so it raises no finding.
  assert.equal(
    operationExistenceFinding({ ...unknown, disposition: 'finding' }),
    undefined,
  );
});

test('only fully examined sources can establish missing operations (#188)', () => {
  assert.deepEqual(
    fullyExaminedSourceIds(
      [
        { configuredSourceId: 'docs', result: { completeness: 'complete' } },
        {
          configuredSourceId: 'collection',
          result: { completeness: 'complete' },
        },
        {
          configuredSourceId: 'collection',
          result: { completeness: 'partial' },
        },
        {
          configuredSourceId: 'reference',
          result: { completeness: 'unavailable' },
        },
        { configuredSourceId: 'gone', result: { completeness: 'complete' } },
      ],
      ['docs', 'collection', 'reference'],
    ),
    ['docs'],
  );
  assert.deepEqual(
    findOperationSetConflicts(support, ['docs']).map((entry) => [
      entry.operationId,
      entry.supportingSourceIds,
      entry.missingSourceIds,
    ]),
    [['operation:post:/collection-only', ['collection'], ['docs']]],
  );
});

// #188 review: reference membership uses the same route identity as difference reporting.
test('a reference route spelled with other placeholder names puts an operation inside the set', () => {
  const routes = [
    {
      operationId: 'operation:get:/orders/{id}',
      sourceIds: ['reference'],
      evidenceIds: ['r'],
    },
    {
      operationId: 'operation:get:/orders/{orderId}/',
      sourceIds: ['observed'],
      evidenceIds: ['o'],
    },
    {
      operationId: 'operation:post:/orders/{orderId}',
      sourceIds: ['observed'],
      evidenceIds: ['p'],
    },
  ];
  const decisions = operationExistenceDecisions(
    [
      {
        id: 'reference',
        referenceSources: ['reference'],
        outsideReferenceSources: 'do-not-plan',
      },
    ],
    routes.map((route) => route.operationId),
    routes,
    ['reference', 'observed'],
  );
  assert.deepEqual(
    decisions.map((decision) => [decision.operationId, decision.membership]),
    [
      ['operation:get:/orders/{id}', 'inside-reference-set'],
      ['operation:get:/orders/{orderId}/', 'inside-reference-set'],
      // A different method is a different operation, so it stays outside.
      ['operation:post:/orders/{orderId}', 'outside-reference-set'],
    ],
  );
});
