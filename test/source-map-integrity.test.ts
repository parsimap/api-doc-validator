import test from 'node:test';
import assert from 'node:assert/strict';
import { ENDPOINT_CONTRACT_SCHEMA_VERSION, type EndpointContractProjection } from '../src/contracts/model.js';
import { EVIDENCE_ITEM_SCHEMA_VERSION, SOURCE_DESCRIPTOR_SCHEMA_VERSION, type EvidenceItem, type SourceDescriptor } from '../src/evidence/model.js';
import { PLANNING_CONTRACT_SCHEMA_VERSION, type PlanningContractProjection } from '../src/reconciliation/planning.js';
import { RESOLVED_CONTRACT_SCHEMA_VERSION, type ResolvedContractProjection } from '../src/reconciliation/resolved.js';
import { buildSourceMap } from '../src/output/source-map.js';

const capturedAt = '2026-01-01T00:00:00.000Z';
const operationId = 'operation:get:/widgets';

const sources: SourceDescriptor[] = [
  {
    schemaVersion: SOURCE_DESCRIPTOR_SCHEMA_VERSION,
    id: 'docs',
    kind: 'documentation/html',
    locator: 'https://docs.example.test/',
    label: 'Public docs',
    revision: { kind: 'version', value: '2026.1' },
    capturedAt,
    provider: { name: 'html-documentation', version: '1.0.0' },
  },
  {
    schemaVersion: SOURCE_DESCRIPTOR_SCHEMA_VERSION,
    id: 'snapshot:widgets',
    kind: 'documentation/html',
    locator: 'https://docs.example.test/widgets',
    revision: { kind: 'sha256', value: 'fixture' },
    capturedAt,
    provider: { name: 'html-documentation', version: '1.0.0' },
    lineage: [{ relation: 'member-of', sourceId: 'docs' }],
  },
];

function evidence(id: string, subject: string, property: string, pointer: string): EvidenceItem {
  return {
    schemaVersion: EVIDENCE_ITEM_SCHEMA_VERSION,
    id,
    subject: { id: `${operationId}#${subject}`, kind: 'operation', operationId, property },
    modality: 'declared',
    state: 'supports',
    value: property,
    source: { sourceId: 'snapshot:widgets', pointer },
    provenance: { provider: 'html-documentation', adapter: 'builtin/html-semantic', capturedAt },
  };
}

const ledgerEvidence = [
  evidence('e:operation', 'identity', 'identity', '/endpoint'),
  evidence('e:parameter', 'parameter:query:limit', 'required', '/parameters/0'),
  evidence('e:response', 'response-field:items', 'type', '/responses/items'),
  evidence('e:metadata', 'metadata', 'summary', '/title'),
  evidence('e:body', 'request-body', 'content', '/requestBody'),
  evidence('e:semantic', 'semantic:items-present', 'assertion', '/semantics/0'),
  evidence('e:completeness', 'completeness', 'responses', '/completeness/responses'),
  evidence('e:behavior', 'behavior', 'statement', '/behavior/0'),
  evidence('e:url', 'reference', 'url', '/links/0'),
];

function contract(stage: 'planning' | 'resolved'): EndpointContractProjection {
  return {
    schemaVersion: ENDPOINT_CONTRACT_SCHEMA_VERSION,
    stage,
    operation: { id: operationId, method: 'GET', path: '/widgets', evidenceIds: ['e:operation'] },
    parameters: [{ name: 'limit', location: 'query', type: 'integer', required: false, evidenceIds: ['e:parameter'] }],
    requestExamples: [],
    response: {
      examples: [],
      fields: [{ name: 'items', path: 'items', pathConfidence: 'explicit', type: 'array', evidenceIds: ['e:response'] }],
    },
    metadata: { summary: 'List widgets', evidenceIds: ['e:metadata'] },
    requestBody: { required: false, content: [], evidenceIds: ['e:body'] },
    semanticAssertions: [{ id: 'items-present', assert: { operation: 'fieldPresent', path: 'items' }, evidenceIds: ['e:semantic'] }],
    completeness: {
      parameters: { status: 'complete', evidenceIds: ['e:completeness'] },
      responses: { status: 'complete', evidenceIds: ['e:completeness'] },
      semantics: { status: 'partial', evidenceIds: ['e:completeness'] },
    },
    behavioralStatements: [{ text: 'Items are returned in stable order.', evidenceIds: ['e:behavior'] }],
    referencedUrls: [{ url: 'https://docs.example.test/widgets', evidenceIds: ['e:url'] }],
    sourceEvidenceIds: ledgerEvidence.map((item) => item.id),
    reconciliationBasis: [],
    unresolvedClaimGroupIds: [],
    resolutionStatus: 'resolved',
  };
}

const resolution = {
  ruleId: 'config:prefer-docs',
  claimGroupId: 'claim:limit-required',
  status: 'selected' as const,
  selectedValue: false,
  evidenceIds: ['e:parameter'],
  reason: 'Configured documentation source selected.',
};

const planning: PlanningContractProjection = {
  schemaVersion: PLANNING_CONTRACT_SCHEMA_VERSION,
  stage: 'planning',
  operationId,
  executable: true,
  contract: contract('planning'),
  sourceEvidenceIds: ledgerEvidence.map((item) => item.id),
  reconciliationBasis: [resolution],
  unresolvedClaimGroupIds: [],
};

const resolved: ResolvedContractProjection = {
  schemaVersion: RESOLVED_CONTRACT_SCHEMA_VERSION,
  stage: 'resolved',
  operationId,
  publicationCandidate: true,
  contract: contract('resolved'),
  sourceEvidenceIds: ledgerEvidence.map((item) => item.id),
  reconciliationBasis: [resolution],
  unresolvedClaimGroupIds: [],
};

const references = {
  planningContracts: [{ operationId, artifact: 'endpoints/get-widgets/planning-contract.json', canonical: true }],
  resolvedContracts: [{ operationId, artifact: 'endpoints/get-widgets/resolved-contract.json', canonical: true }],
};

function pointer(document: unknown, value: string): unknown {
  return value.split('/').slice(1).reduce<unknown>((current, segment) =>
    (current as Record<string, unknown> | undefined)?.[segment.replaceAll('~1', '/').replaceAll('~0', '~')], document);
}

test('source maps preserve fact, source, location, modality, provider, adapter, and policy links', () => {
  const artifact = buildSourceMap(operationId, [planning], [resolved], {
    schemaVersion: '1.0.0',
    sources,
    evidence: ledgerEvidence,
  }, references);

  assert.deepEqual(artifact.sources, [{
    sourceId: 'snapshot:widgets',
    configuredSourceId: 'docs',
    kind: 'documentation/html',
    locator: 'https://docs.example.test/widgets',
    provider: 'html-documentation',
    label: undefined,
  }]);
  const byId = new Map(ledgerEvidence.map((item) => [item.id, item]));
  for (const fact of artifact.facts) {
    const projection = fact.stage === 'planning' ? planning : resolved;
    const mappedFact = pointer(projection, fact.pointer) as { evidenceIds: string[] } | undefined;
    assert.ok(mappedFact, `${fact.stage}${fact.pointer}`);
    assert.deepEqual(fact.evidenceIds, mappedFact.evidenceIds);
    for (const evidenceId of fact.evidenceIds) {
      const item = byId.get(evidenceId);
      const mapped = artifact.evidence.find((entry) => entry.evidenceId === evidenceId);
      assert.ok(item && mapped, evidenceId);
      assert.equal(mapped.sourceId, item.source.sourceId);
      assert.equal(mapped.subjectId, item.subject.id);
      assert.equal(mapped.pointer, item.source.pointer);
      assert.equal(mapped.modality, item.modality);
      assert.equal(mapped.provider, item.provenance.provider);
      assert.equal(mapped.adapter, item.provenance.adapter);
    }
  }
  const parameterFacts = artifact.facts.filter((fact) => fact.pointer === '/contract/parameters/0');
  assert.equal(parameterFacts.length, 2);
  assert.ok(parameterFacts.every((fact) => fact.resolutions.some((entry) => entry.ruleId === 'config:prefer-docs')));
});

test.skip('source maps include every evidence-backed planning and resolved contract fact', () => {
  const artifact = buildSourceMap(operationId, [planning], [resolved], {
    schemaVersion: '1.0.0',
    sources,
    evidence: ledgerEvidence,
  }, references);
  const expected = [
    '/contract/semanticAssertions/0',
    '/contract/completeness/parameters',
    '/contract/completeness/responses',
    '/contract/completeness/semantics',
    '/contract/behavioralStatements/0',
    '/contract/referencedUrls/0',
  ];
  for (const stage of ['planning', 'resolved']) {
    const pointers = artifact.facts.filter((fact) => fact.stage === stage).map((fact) => fact.pointer);
    for (const value of expected) assert.ok(pointers.includes(value), `${stage} source map omits ${value}`);
  }
});
