import test from 'node:test';
import assert from 'node:assert/strict';
import { SOURCE_CONFLICT_SCHEMA_VERSION } from '../src/evidence/claim-groups.js';
import { OPERATION_SET_CONFLICT_SCHEMA_VERSION } from '../src/evidence/operation-sets.js';
import { ENDPOINT_CONTRACT_SCHEMA_VERSION } from '../src/contracts/model.js';
import {
  RESOLVED_CONTRACT_SCHEMA_VERSION,
  type ResolvedContractProjection,
} from '../src/reconciliation/resolved.js';
import {
  applyReleaseReadiness,
  buildReleaseReadiness,
} from '../src/output/release-readiness.js';
import type {
  InventoryArtifact,
  InventoryEntry,
} from '../src/output/run-artifacts.js';
import { RELEASE_READINESS_SCHEMA_PATH } from '../src/output/artifact-schemas.js';
import { validateArtifact } from '../src/output/artifact-validation.js';
import { validateConfigurationShape } from '../src/configuration/schema.js';
import { validateReadinessConfiguration } from '../src/configuration/readiness.js';

function operation(overrides: Partial<InventoryEntry> = {}): InventoryEntry {
  return {
    operationId: 'operation:get:/items',
    slug: 'get-items',
    method: 'GET',
    path: '/items',
    contributingSourceIds: ['source:docs'],
    corroboration: 'single-source',
    validationResult: 'pass',
    responseExtractionCompleteness: 'complete',
    findingCount: 0,
    highSeverityFindingCount: 0,
    pendingDecisionCount: 0,
    readiness: 'not-evaluated',
    artifacts: {
      resolvedContract: 'endpoints/get-items/resolved-contract.json',
      evidenceIndex: 'endpoints/get-items/evidence/index.json',
      openapiInput: 'endpoints/get-items/openapi-input.json',
      report: 'endpoints/get-items/report.json',
      review: 'endpoints/get-items/review.md',
    },
    ...overrides,
  };
}

function resolved(publicationCandidate = true): ResolvedContractProjection {
  return {
    schemaVersion: RESOLVED_CONTRACT_SCHEMA_VERSION,
    stage: 'resolved',
    operationId: 'operation:get:/items',
    publicationCandidate,
    contract: {
      schemaVersion: ENDPOINT_CONTRACT_SCHEMA_VERSION,
      stage: 'resolved',
      operation: {
        id: 'operation:get:/items',
        method: 'GET',
        path: '/items',
        evidenceIds: ['evidence:method'],
      },
      parameters: [],
      requestExamples: [],
      response: { examples: [], fields: [] },
      semanticAssertions: [],
      completeness: {
        parameters: { status: 'complete', evidenceIds: ['evidence:method'] },
        responses: { status: 'complete', evidenceIds: ['evidence:method'] },
        semantics: { status: 'complete', evidenceIds: ['evidence:method'] },
      },
      behavioralStatements: [],
      referencedUrls: [],
      sourceEvidenceIds: ['evidence:method'],
      reconciliationBasis: [],
      unresolvedClaimGroupIds: [],
      resolutionStatus: publicationCandidate ? 'resolved' : 'review-required',
    },
    sourceEvidenceIds: ['evidence:method'],
    reconciliationBasis: [],
    unresolvedClaimGroupIds: publicationCandidate ? [] : ['claim:one'],
  };
}

function inventory(entry: InventoryEntry): InventoryArtifact {
  return { schemaVersion: '1.3.0', operations: [entry] };
}

test('marks an operation candidate-ready only when every gate passes', () => {
  const readiness = buildReleaseReadiness(
    inventory(operation()),
    [resolved()],
    [],
  );
  assert.equal(readiness.outcome, 'candidate-ready');
  assert.ok(
    readiness.operations[0].gates.every((gate) => gate.outcome === 'pass'),
  );
  assert.equal(
    applyReleaseReadiness(inventory(operation()), readiness).operations[0]
      .readiness,
    'candidate-ready',
  );
});

test('requires review for unresolved contracts, pending decisions, conflicts, or missing runtime proof', () => {
  const readiness = buildReleaseReadiness(
    inventory(
      operation({ validationResult: 'not-run', pendingDecisionCount: 1 }),
    ),
    [resolved(false)],
    [
      {
        schemaVersion: SOURCE_CONFLICT_SCHEMA_VERSION,
        id: 'conflict:one',
        claimGroupId: 'claim:one',
        subjectId: 'operation:get:/items#parameter:query:limit:type',
        evidenceIds: [],
        values: [],
      },
    ],
  );
  assert.equal(readiness.outcome, 'review-required');
  assert.ok(
    readiness.operations[0].gates.some(
      (gate) =>
        gate.id === 'pending-decisions' && gate.outcome === 'review-required',
    ),
  );
  assert.ok(
    readiness.operations[0].gates.some(
      (gate) =>
        gate.id === 'source-conflicts' && gate.outcome === 'review-required',
    ),
  );
});

test('blocks execution failures, high-severity findings, and empty runs', () => {
  const readiness = buildReleaseReadiness(
    inventory(
      operation({
        validationResult: 'execution-error',
        highSeverityFindingCount: 1,
      }),
    ),
    [resolved()],
    [],
  );
  assert.equal(readiness.outcome, 'blocked');
  assert.equal(
    buildReleaseReadiness({ schemaVersion: '1.3.0', operations: [] }, [], [])
      .outcome,
    'blocked',
  );
});

test('keeps reconciled conflicts visible without preventing candidate readiness', () => {
  const candidate = resolved();
  candidate.reconciliationBasis = [
    {
      ruleId: 'core:human-decision',
      claimGroupId: 'claim:one',
      status: 'selected',
      selectedValue: 'integer',
      evidenceIds: ['evidence:method'],
      reason: 'Decided.',
    },
  ];
  const readiness = buildReleaseReadiness(
    inventory(operation()),
    [candidate],
    [
      {
        schemaVersion: SOURCE_CONFLICT_SCHEMA_VERSION,
        id: 'conflict:one',
        claimGroupId: 'claim:one',
        subjectId: 'operation:get:/items#response-field:count:type',
        evidenceIds: [],
        values: [],
      },
    ],
  );
  assert.equal(readiness.outcome, 'candidate-ready');
  assert.match(
    readiness.operations[0].gates.find((gate) => gate.id === 'source-conflicts')
      .summary,
    /explicit reconciliation/,
  );
});

test('a source that does not cover an operation route needs no review', () => {
  const readiness = buildReleaseReadiness(
    inventory(operation()),
    [resolved()],
    [],
    {
      operationSetConflicts: [
        {
          schemaVersion: OPERATION_SET_CONFLICT_SCHEMA_VERSION,
          id: 'operation-set-conflict:items',
          operationId: 'operation:get:/items',
          kind: 'outside-coverage',
          requiresReview: false,
          supportingSourceIds: ['docs'],
          missingSourceIds: ['collection'],
          relatedOperationIds: [],
          evidenceIds: ['evidence:method', 'evidence:path'],
        },
      ],
    },
  );
  const gate = readiness.operations[0].gates.find(
    (candidate) => candidate.id === 'source-conflicts',
  );
  assert.notEqual(gate?.outcome, 'review-required');
});

test('requires review when configured sources disagree on operation existence', () => {
  const readiness = buildReleaseReadiness(
    inventory(operation()),
    [resolved()],
    [],
    {
      operationSetConflicts: [
        {
          schemaVersion: OPERATION_SET_CONFLICT_SCHEMA_VERSION,
          id: 'operation-set-conflict:items',
          operationId: 'operation:get:/items',
          kind: 'method-difference',
          requiresReview: true,
          supportingSourceIds: ['docs'],
          missingSourceIds: ['collection'],
          relatedOperationIds: ['operation:post:/items'],
          evidenceIds: ['evidence:method', 'evidence:path'],
        },
      ],
    },
  );

  assert.equal(readiness.outcome, 'review-required');
  assert.ok(
    readiness.operations[0].gates.some(
      (gate) =>
        gate.id === 'source-conflicts' && gate.outcome === 'review-required',
    ),
  );
});

test('successful execution does not imply publication readiness', () => {
  const readiness = buildReleaseReadiness(
    inventory(
      operation({
        validationResult: 'pass',
        responseExtractionCompleteness: 'partial',
      }),
    ),
    [resolved()],
    [],
  );
  assert.equal(
    readiness.operations[0].gates.find(
      (gate) => gate.id === 'runtime-validation',
    )?.outcome,
    'pass',
  );
  assert.equal(readiness.outcome, 'review-required');
  assert.deepEqual(
    validateArtifact(RELEASE_READINESS_SCHEMA_PATH, readiness),
    [],
  );
});

test('configured gates can be disabled or change their unmet outcome, and the configuration is recorded', () => {
  const readiness = buildReleaseReadiness(
    inventory(
      operation({
        highSeverityFindingCount: 2,
        responseExtractionCompleteness: 'partial',
      }),
    ),
    [resolved()],
    [],
    {
      configuration: {
        gates: {
          'response-extraction': { enabled: false },
          'high-severity-findings': { unmet: 'review-required' },
        },
      },
    },
  );
  const gates = readiness.operations[0].gates;
  assert.equal(
    gates.some((gate) => gate.id === 'response-extraction'),
    false,
  );
  assert.equal(
    gates.find((gate) => gate.id === 'high-severity-findings')?.outcome,
    'review-required',
  );
  assert.equal(readiness.outcome, 'review-required');
  assert.deepEqual(
    readiness.configuration.gates.find(
      (gate) => gate.id === 'response-extraction',
    ),
    {
      id: 'response-extraction',
      enabled: false,
      unmet: 'review-required',
      configured: true,
    },
  );
  assert.deepEqual(
    readiness.configuration.gates.find(
      (gate) => gate.id === 'pending-decisions',
    ),
    {
      id: 'pending-decisions',
      enabled: true,
      unmet: 'review-required',
      configured: false,
    },
  );
});

test('missing runtime proof always needs review even when failures are configured to block', () => {
  const readiness = buildReleaseReadiness(
    inventory(operation({ validationResult: 'not-run' })),
    [resolved()],
    [],
    {
      configuration: { gates: { 'runtime-validation': { unmet: 'blocked' } } },
    },
  );
  assert.equal(
    readiness.operations[0].gates.find(
      (gate) => gate.id === 'runtime-validation',
    )?.outcome,
    'review-required',
  );
});

test('summarises operations not run because declared security is unsatisfied', () => {
  const readiness = buildReleaseReadiness(
    inventory(operation({ validationResult: 'not-run' })),
    [resolved()],
    [],
    {
      notRun: new Map([
        [
          'operation:get:/items',
          { reason: 'security-unsatisfied', schemes: ['apiKey', 'oauth'] },
        ],
      ]),
    },
  );

  assert.deepEqual(readiness.operations[0].notRun, {
    reason: 'security-unsatisfied',
    schemes: ['apiKey', 'oauth'],
  });
  assert.match(readiness.summary, /1 operation.*security requirements/i);
  assert.deepEqual(
    validateArtifact(RELEASE_READINESS_SCHEMA_PATH, readiness),
    [],
  );
});

test('approved exceptions stay explicit, attributed, and evidence-linked', () => {
  const exception = {
    operation: 'GET /items',
    gate: 'response-extraction' as const,
    reason: 'Binary schema documented elsewhere.',
    approvedBy: 'api-review-board',
    references: ['https://tracker.example.test/API-12'],
  };
  const unused = {
    operation: 'operation:get:/other',
    gate: 'pending-decisions' as const,
    reason: 'Not applicable.',
    approvedBy: 'api-review-board',
    references: ['decision:7'],
  };
  const readiness = buildReleaseReadiness(
    inventory(operation({ responseExtractionCompleteness: 'partial' })),
    [resolved()],
    [],
    {
      configuration: { exceptions: [exception, unused] },
    },
  );
  const gate = readiness.operations[0].gates.find(
    (candidate) => candidate.id === 'response-extraction',
  );
  assert.equal(gate?.outcome, 'excepted');
  assert.deepEqual(gate?.exception, {
    reason: exception.reason,
    approvedBy: exception.approvedBy,
    references: exception.references,
    unmetOutcome: 'review-required',
  });
  assert.deepEqual(gate?.references, ['endpoints/get-items/report.json']);
  assert.equal(readiness.outcome, 'candidate-ready');
  assert.match(
    readiness.summary,
    /1 gate\(s\) pass only by approved exception/,
  );
  assert.deepEqual(readiness.unusedExceptions, [unused]);
  assert.deepEqual(
    validateArtifact(RELEASE_READINESS_SCHEMA_PATH, readiness),
    [],
  );
});

test('legacy Express-style operation IDs still apply readiness exceptions', () => {
  const exception = {
    operation: 'operation:get:/users/:id',
    gate: 'response-extraction' as const,
    reason: 'Binary schema documented elsewhere.',
    approvedBy: 'api-review-board',
    references: ['https://tracker.example.test/API-12'],
  };
  const readiness = buildReleaseReadiness(
    inventory(
      operation({
        operationId: 'operation:get:/users/{id}',
        slug: 'get-users-id',
        method: 'GET',
        path: '/users/{id}',
        responseExtractionCompleteness: 'partial',
      }),
    ),
    [],
    [],
    { configuration: { exceptions: [exception] } },
  );

  assert.equal(
    readiness.operations[0].gates.find(
      (gate) => gate.id === 'response-extraction',
    )?.outcome,
    'excepted',
  );
  assert.deepEqual(readiness.unusedExceptions, []);
});

test('the reproducible-baseline gate uses probe-plan evidence when it is available', () => {
  const withPlan = operation({
    artifacts: {
      ...operation().artifacts,
      probePlan: 'endpoints/get-items/probe-plan.json',
    },
  });
  const missing = buildReleaseReadiness(inventory(withPlan), [resolved()], [], {
    baselines: new Map([['operation:get:/items', false]]),
  });
  const gate = missing.operations[0].gates.find(
    (candidate) => candidate.id === 'reproducible-baseline',
  );
  assert.equal(gate?.outcome, 'review-required');
  assert.deepEqual(gate?.references, ['endpoints/get-items/probe-plan.json']);
  const unknown = buildReleaseReadiness(inventory(withPlan), [resolved()], []);
  assert.equal(
    unknown.operations[0].gates.some(
      (candidate) => candidate.id === 'reproducible-baseline',
    ),
    false,
  );
});

test('readiness configuration is schema-validated', () => {
  const issues = validateConfigurationShape({
    readiness: {
      gates: {
        'runtime-validation': { unmet: 'ignore' },
        'made-up-gate': { enabled: false },
      },
      exceptions: [
        {
          operation: 'items',
          gate: 'response-extraction',
          reason: 'x',
          approvedBy: 'y',
          references: [],
        },
      ],
    },
  });
  assert.deepEqual(issues.map((issue) => issue.path).sort(), [
    'readiness.exceptions.0.operation',
    'readiness.exceptions.0.references',
    'readiness.gates.made-up-gate',
    'readiness.gates.runtime-validation.unmet',
  ]);
});

test('missing runtime proof cannot be disabled or waived by an exception', () => {
  const untested = inventory(operation({ validationResult: 'not-run' }));
  const disabled = buildReleaseReadiness(untested, [resolved()], [], {
    configuration: { gates: { 'runtime-validation': { enabled: false } } },
  });
  assert.equal(
    disabled.operations[0].gates.find(
      (gate) => gate.id === 'runtime-validation',
    )?.outcome,
    'review-required',
  );
  assert.equal(disabled.outcome, 'review-required');
  assert.equal(
    disabled.configuration.gates.find(
      (gate) => gate.id === 'runtime-validation',
    )?.enabled,
    true,
  );

  const exception = {
    operation: 'GET /items',
    gate: 'runtime-validation' as const,
    reason: 'No staging API.',
    approvedBy: 'release-manager',
    references: ['decision:9'],
  };
  const excepted = buildReleaseReadiness(untested, [resolved()], [], {
    configuration: { exceptions: [exception] },
  });
  assert.equal(
    excepted.operations[0].gates.find(
      (gate) => gate.id === 'runtime-validation',
    )?.outcome,
    'review-required',
  );
  assert.equal(excepted.outcome, 'review-required');
  assert.deepEqual(excepted.unusedExceptions, [exception]);

  // A known failure may still be waived explicitly.
  const failed = buildReleaseReadiness(
    inventory(operation({ validationResult: 'fail' })),
    [resolved()],
    [],
    { configuration: { exceptions: [exception] } },
  );
  assert.equal(
    failed.operations[0].gates.find((gate) => gate.id === 'runtime-validation')
      ?.outcome,
    'excepted',
  );
});

test('disabling runtime validation is rejected during configuration validation', () => {
  const issues = validateReadinessConfiguration({
    gates: { 'runtime-validation': { enabled: false } },
  });
  assert.equal(issues[0].path, 'readiness.gates.runtime-validation.enabled');
  assert.deepEqual(
    validateReadinessConfiguration({
      gates: { 'response-extraction': { enabled: false } },
    }),
    [],
  );
});
