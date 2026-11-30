import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evidenceItemSchema,
  evidenceLedgerSchema,
  foundationalArtifactSchemas,
  sourceDescriptorSchema,
  sourceRegistrySchema,
  claimGroupSchema,
  sourceConflictSchema,
  sourceConflictsSchema,
  endpointContractSchema,
  planningContractSchema,
  resolvedContractSchema,
  manifestSchema,
  inventorySchema,
  findingsCatalogSchema,
  decisionsCatalogSchema,
  releaseReadinessSchema,
  evidenceIndexSchema,
  endpointReportSchema,
  executionEvidenceSchema,
} from '../src/output/artifact-schemas.js';
import {
  assertValidArtifact,
  validateArtifact,
} from '../src/output/artifact-validation.js';

test('publishes independently versioned source and evidence schemas', () => {
  // Source descriptor 1.2.0 adds the optional core-stamped plugin identity.
  assert.equal(
    (sourceDescriptorSchema.properties as Record<string, { const?: string }>)
      .schemaVersion.const,
    '1.2.0',
  );
  assert.equal(
    (evidenceItemSchema.properties as Record<string, { const?: string }>)
      .schemaVersion.const,
    '1.0.0',
  );
  assert.equal(
    (sourceRegistrySchema.properties as Record<string, { const?: string }>)
      .schemaVersion.const,
    '1.0.0',
  );
  assert.equal(
    (evidenceLedgerSchema.properties as Record<string, { const?: string }>)
      .schemaVersion.const,
    '1.0.0',
  );
  assert.deepEqual(
    Object.values(foundationalArtifactSchemas).map((entry) => entry.path),
    [
      'schemas/source-descriptor.schema.json',
      'schemas/evidence-item.schema.json',
      'schemas/source-registry.schema.json',
      'schemas/evidence-ledger.schema.json',
      'schemas/claim-group.schema.json',
      'schemas/claim-groups.schema.json',
      'schemas/source-conflict.schema.json',
      'schemas/source-conflicts.schema.json',
      'schemas/endpoint-contract.schema.json',
      'schemas/planning-contract.schema.json',
      'schemas/resolved-contract.schema.json',
      'schemas/manifest.schema.json',
      'schemas/inventory.schema.json',
      'schemas/findings.schema.json',
      'schemas/decisions.schema.json',
      'schemas/release-readiness.schema.json',
      'schemas/evidence-index.schema.json',
      'schemas/endpoint-report.schema.json',
      'schemas/execution-evidence.schema.json',
      'schemas/manual-contract.schema.json',
      'schemas/probe-plan.schema.json',
      'schemas/extraction-coverage.schema.json',
      'schemas/source-map.schema.json',
      'schemas/inspection-report.schema.json',
      'schemas/response-catalog.schema.json',
      'schemas/openapi-provenance.schema.json',
      'schemas/openapi-unresolved.schema.json',
      'schemas/plugins.schema.json',
      'schemas/discovery.schema.json',
    ],
  );
});

test('publishes endpoint report and execution evidence schemas', () => {
  assert.equal(
    (endpointReportSchema.properties as Record<string, { const?: number }>)
      .schemaVersion.const,
    6,
  );
  assert.equal(
    (executionEvidenceSchema.properties as Record<string, { const?: string }>)
      .schemaVersion.const,
    '1.0.0',
  );
  assert.ok(
    (endpointReportSchema.required as string[]).includes('generatedAt'),
  );
  assert.ok(
    (executionEvidenceSchema.required as string[]).includes('response'),
  );
});

test('publishes run-level schemas from their independent artifact versions', () => {
  // Manifest 1.1.0 adds the plugin registry.
  assert.equal(
    (manifestSchema.properties as Record<string, { const?: string }>)
      .schemaVersion.const,
    '1.1.0',
  );
  // Inventory 1.4.0 adds opt-in operation-existence policy state; policy-free runs retain 1.3.0.
  assert.deepEqual(
    (inventorySchema.properties as Record<string, { enum?: readonly string[] }>)
      .schemaVersion.enum,
    ['1.3.0', '1.4.0'],
  );
  assert.equal(
    (evidenceIndexSchema.properties as Record<string, { const?: string }>)
      .schemaVersion.const,
    '1.0.0',
  );
  // Catalogs 2.0.0 make `id` unique across the run and keep the endpoint report's ID as `reportId`.
  for (const schema of [findingsCatalogSchema, decisionsCatalogSchema]) {
    assert.equal(
      (schema.properties as Record<string, { const?: string }>).schemaVersion
        .const,
      '2.0.0',
    );
  }
  // Release readiness 1.2.0 adds structured security-unsatisfied coverage gaps.
  for (const schema of [releaseReadinessSchema]) {
    assert.equal(
      (schema.properties as Record<string, { const?: string }>).schemaVersion
        .const,
      '1.2.0',
    );
  }
  const inventoryProperties = inventorySchema.properties as Record<
    string,
    Record<string, unknown>
  >;
  assert.equal(inventoryProperties.operations.type, 'array');
  const readinessProperties = releaseReadinessSchema.properties as Record<
    string,
    Record<string, unknown>
  >;
  assert.deepEqual(readinessProperties.outcome.enum, [
    'candidate-ready',
    'review-required',
    'blocked',
  ]);
});

test('publishes reconciliation and contract projections with independent versions', () => {
  assert.equal(
    (claimGroupSchema.properties as Record<string, { const?: string }>)
      .schemaVersion.const,
    '1.0.0',
  );
  assert.equal(
    (sourceConflictSchema.properties as Record<string, { const?: string }>)
      .schemaVersion.const,
    '1.0.0',
  );
  assert.equal(
    (sourceConflictsSchema.properties as Record<string, { const?: string }>)
      .schemaVersion.const,
    // 1.2.0 classifies operation-set conflicts by kind (#188).
    '1.2.0',
  );
  assert.equal(
    (endpointContractSchema.properties as Record<string, { const?: string }>)
      .schemaVersion.const,
    '1.1.0',
  );
  assert.equal(
    (planningContractSchema.properties as Record<string, { const?: string }>)
      .schemaVersion.const,
    '2.0.0',
  );
  assert.equal(
    (resolvedContractSchema.properties as Record<string, { const?: string }>)
      .schemaVersion.const,
    '1.0.0',
  );
  assert.notEqual(
    (planningContractSchema.properties as Record<string, { const?: string }>)
      .schemaVersion.const,
    (resolvedContractSchema.properties as Record<string, { const?: string }>)
      .schemaVersion.const,
  );
});

test('keeps extensible source kinds and namespaced evidence metadata in the public schemas', () => {
  const sourceProperties = sourceDescriptorSchema.properties as Record<
    string,
    Record<string, unknown>
  >;
  assert.equal(sourceProperties.kind.type, 'string');
  assert.equal('enum' in sourceProperties.kind, false);

  const evidenceProperties = evidenceItemSchema.properties as Record<
    string,
    Record<string, unknown>
  >;
  assert.deepEqual(evidenceProperties.metadata.propertyNames, {
    pattern: '^[^:]+:.+$',
  });
  assert.ok(Array.isArray(evidenceItemSchema.allOf));
});

test('executes published schemas against representative valid and invalid artifacts', () => {
  assert.deepEqual(
    validateArtifact('schemas/inventory.schema.json', {
      schemaVersion: '1.3.0',
      operations: [],
    }),
    [],
  );
  assert.ok(
    validateArtifact('schemas/inventory.schema.json', {
      schemaVersion: 'wrong',
      operations: [],
    }).some((issue) => issue.includes('schemaVersion')),
  );
  assert.ok(
    validateArtifact('schemas/manifest.schema.json', { schemaVersion: '1.0.0' })
      .length > 0,
  );
});

test('an artifact that breaks its published schema is refused with the failing path, before it is written', () => {
  const registry = 'schemas/source-registry.schema.json';
  assert.throws(
    () =>
      assertValidArtifact(
        registry,
        { schemaVersion: '1.0.0', sources: 'not a list' },
        'sources.json',
      ),
    /^Error: Artifact validation failed for sources\.json: \/sources must be array$/,
  );
  assert.throws(
    () =>
      assertValidArtifact('schemas/unknown.schema.json', {}, 'unknown.json'),
    /no published schema is registered for schemas\/unknown\.schema\.json/,
  );
  assert.deepEqual(validateArtifact('schemas/unknown.schema.json', {}), [
    'No published artifact schema is registered for schemas/unknown.schema.json',
  ]);
  assert.doesNotThrow(() =>
    assertValidArtifact(registry, { schemaVersion: '1.0.0', sources: [] }),
  );
});
