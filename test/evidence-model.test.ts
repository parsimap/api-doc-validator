import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EVIDENCE_ITEM_SCHEMA_VERSION,
  SOURCE_DESCRIPTOR_SCHEMA_VERSION,
  type EvidenceItem,
  type SourceDescriptor,
} from '../src/evidence/model.js';
import {
  validateEvidenceItem,
  validateSourceDescriptor,
} from '../src/evidence/validate.js';

const source: SourceDescriptor = {
  schemaVersion: SOURCE_DESCRIPTOR_SCHEMA_VERSION,
  id: 'source:example',
  kind: 'acme/proprietary-contract',
  locator: 'file:///contract.acme',
  revision: { kind: 'sha256', value: 'a'.repeat(64) },
  capturedAt: '2026-10-24T10:00:00.000Z',
  provider: { name: 'acme-provider', version: '2.1.0' },
};

function item(overrides: Partial<EvidenceItem> = {}): EvidenceItem {
  return {
    schemaVersion: EVIDENCE_ITEM_SCHEMA_VERSION,
    id: 'evidence:method',
    subject: {
      id: 'operation:get:/items#method',
      kind: 'operation',
      operationId: 'operation:get:/items',
      property: 'method',
    },
    modality: 'declared',
    state: 'supports',
    value: 'GET',
    source: { sourceId: source.id },
    provenance: {
      provider: source.provider.name,
      capturedAt: source.capturedAt,
    },
    ...overrides,
  };
}

test('accepts namespaced custom source kinds without a core enum change', () => {
  assert.deepEqual(validateSourceDescriptor(source), []);
});

test('rejects malformed source revisions with a useful field path', () => {
  const issues = validateSourceDescriptor({
    ...source,
    revision: { kind: 'sha256', value: 'not-a-hash' },
  });
  assert.ok(
    issues.some(
      (issue) =>
        issue.path === 'revision.value' && issue.message.includes('64'),
    ),
  );
});

test('requires named, evidence-referencing derivations', () => {
  const issues = validateEvidenceItem(
    item({ modality: 'derived' }),
    new Set(['evidence:input']),
  );
  assert.ok(issues.some((issue) => issue.path === 'derivation.ruleId'));
  assert.ok(
    issues.some((issue) => issue.path === 'derivation.inputEvidenceIds'),
  );
});

test('validates derived input references and namespaced metadata', () => {
  const issues = validateEvidenceItem(
    item({
      modality: 'derived',
      derivation: {
        ruleId: 'rule:normalize-method',
        inputEvidenceIds: ['evidence:missing'],
      },
      metadata: { unscoped: true },
    }),
    new Set(['evidence:input']),
  );
  assert.ok(
    issues.some((issue) =>
      issue.message.includes('Unknown evidence reference'),
    ),
  );
  assert.ok(issues.some((issue) => issue.path === 'metadata.unscoped'));
});

test('malformed descriptors and evidence produce issues instead of throwing', () => {
  const paths = (issues: Array<{ path: string }>) =>
    issues.map((issue) => issue.path);
  // Provider output is untrusted; every required string may be missing or of the wrong type.
  const malformedSource = {
    revision: {},
    provider: {},
    lineage: [{}],
  } as unknown as Parameters<typeof validateSourceDescriptor>[0];
  assert.deepEqual(paths(validateSourceDescriptor(malformedSource)), [
    'schemaVersion',
    'id',
    'kind',
    'locator',
    'revision.kind',
    'revision.value',
    'capturedAt',
    'provider.name',
    'provider.version',
    'lineage.0.sourceId',
    'lineage.0.relation',
  ]);
  assert.deepEqual(
    paths(
      validateSourceDescriptor({ lineage: 'x' } as unknown as Parameters<
        typeof validateSourceDescriptor
      >[0]),
    ).at(-1),
    'lineage',
  );

  const malformedItem = {
    id: 7,
    subject: {},
    modality: 'derived',
    derivation: {},
    metadata: [],
  } as unknown as Parameters<typeof validateEvidenceItem>[0];
  assert.deepEqual(paths(validateEvidenceItem(malformedItem, new Set())), [
    'schemaVersion',
    'id',
    'subject.id',
    'subject.kind',
    'subject.property',
    'state',
    'source.sourceId',
    'provenance.provider',
    'provenance.capturedAt',
    'derivation.ruleId',
    'derivation.inputEvidenceIds',
  ]);
});
