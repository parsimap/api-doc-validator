import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evidenceItemSchema,
  evidenceLedgerSchema,
  foundationalArtifactSchemas,
  sourceDescriptorSchema,
  sourceRegistrySchema,
} from '../src/output/artifact-schemas.js';

test('publishes independently versioned source and evidence schemas', () => {
  assert.equal((sourceDescriptorSchema.properties as Record<string, { const?: string }>).schemaVersion.const, '1.0.0');
  assert.equal((evidenceItemSchema.properties as Record<string, { const?: string }>).schemaVersion.const, '1.0.0');
  assert.equal((sourceRegistrySchema.properties as Record<string, { const?: string }>).schemaVersion.const, '1.0.0');
  assert.equal((evidenceLedgerSchema.properties as Record<string, { const?: string }>).schemaVersion.const, '1.0.0');
  assert.deepEqual(Object.values(foundationalArtifactSchemas).map((entry) => entry.path), [
    'schemas/source-descriptor.schema.json',
    'schemas/evidence-item.schema.json',
    'schemas/source-registry.schema.json',
    'schemas/evidence-ledger.schema.json',
  ]);
});

test('keeps extensible source kinds and namespaced evidence metadata in the public schemas', () => {
  const sourceProperties = sourceDescriptorSchema.properties as Record<string, Record<string, unknown>>;
  assert.equal(sourceProperties.kind.type, 'string');
  assert.equal('enum' in sourceProperties.kind, false);

  const evidenceProperties = evidenceItemSchema.properties as Record<string, Record<string, unknown>>;
  assert.deepEqual(evidenceProperties.metadata.propertyNames, { pattern: '^[^:]+:.+$' });
  assert.ok(Array.isArray(evidenceItemSchema.allOf));
});
