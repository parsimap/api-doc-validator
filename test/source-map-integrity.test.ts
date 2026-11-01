import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ENDPOINT_CONTRACT_SCHEMA_VERSION,
  type EndpointContractProjection,
} from '../src/contracts/model.js';
import {
  EVIDENCE_ITEM_SCHEMA_VERSION,
  SOURCE_DESCRIPTOR_SCHEMA_VERSION,
  type EvidenceItem,
  type SourceDescriptor,
} from '../src/evidence/model.js';
import {
  PLANNING_CONTRACT_SCHEMA_VERSION,
  type PlanningContractProjection,
} from '../src/reconciliation/planning.js';
import {
  RESOLVED_CONTRACT_SCHEMA_VERSION,
  type ResolvedContractProjection,
} from '../src/reconciliation/resolved.js';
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

function evidence(
  id: string,
  subject: string,
  property: string,
  pointer: string,
): EvidenceItem {
  return {
    schemaVersion: EVIDENCE_ITEM_SCHEMA_VERSION,
    id,
    subject: {
      id: `${operationId}#${subject}`,
      kind: 'operation',
      operationId,
      property,
    },
    modality: 'declared',
    state: 'supports',
    value: property,
    source: { sourceId: 'snapshot:widgets', pointer },
    provenance: {
      provider: 'html-documentation',
      adapter: 'builtin/html-semantic',
      capturedAt,
    },
  };
}

const ledgerEvidence = [
  evidence('e:operation', 'identity', 'identity', '/endpoint'),
  evidence('e:parameter', 'parameter:query:limit', 'required', '/parameters/0'),
  evidence('e:response', 'response-field:items', 'type', '/responses/items'),
  evidence('e:metadata', 'metadata', 'summary', '/title'),
  evidence('e:body', 'request-body', 'content', '/requestBody'),
  evidence('e:semantic', 'semantic:items-present', 'assertion', '/semantics/0'),
  evidence(
    'e:completeness',
    'completeness',
    'responses',
    '/completeness/responses',
  ),
  evidence('e:behavior', 'behavior', 'statement', '/behavior/0'),
  evidence('e:url', 'reference', 'url', '/links/0'),
  evidence('e:auth', 'authentication', 'statement', '/auth'),
  evidence(
    'e:request-example',
    'request-example',
    'example',
    '/examples/request/0',
  ),
  evidence(
    'e:response-example',
    'response-example',
    'example',
    '/examples/response/0',
  ),
  evidence('e:binary', 'response-binary', 'kind', '/responses/binary'),
  evidence('e:variant', 'response:200', 'status', '/responses/200'),
  evidence('e:status', 'application-status', 'path', '/status'),
  evidence('e:security', 'security', 'alternatives', '/security'),
  evidence('e:servers', 'servers', 'urls', '/servers'),
];

function contract(stage: 'planning' | 'resolved'): EndpointContractProjection {
  return {
    schemaVersion: ENDPOINT_CONTRACT_SCHEMA_VERSION,
    stage,
    operation: {
      id: operationId,
      method: 'GET',
      path: '/widgets',
      evidenceIds: ['e:operation'],
    },
    authentication: {
      statements: ['Send an API key.'],
      evidenceIds: ['e:auth'],
    },
    parameters: [
      {
        name: 'limit',
        location: 'query',
        type: 'integer',
        required: false,
        evidenceIds: ['e:parameter'],
      },
    ],
    requestExamples: [
      {
        method: 'GET',
        url: 'https://api.example.test/widgets',
        evidenceIds: ['e:request-example'],
      },
    ],
    response: {
      examples: [{ value: { items: [] }, evidenceIds: ['e:response-example'] }],
      fields: [
        {
          name: 'items',
          path: 'items',
          pathConfidence: 'explicit',
          type: 'array',
          evidenceIds: ['e:response'],
        },
      ],
      binary: {
        kind: 'binary',
        mediaTypes: ['image/png'],
        evidenceIds: ['e:binary'],
      },
      variants: [
        {
          status: '200',
          content: [{ mediaType: 'application/json' }],
          evidenceIds: ['e:variant'],
        },
      ],
    },
    metadata: { summary: 'List widgets', evidenceIds: ['e:metadata'] },
    // A schema payload that happens to name a property `evidenceIds` is data, not a fact.
    requestBody: {
      required: false,
      content: [
        {
          mediaType: 'application/json',
          schema: { properties: { evidenceIds: { type: 'array' } } },
        },
      ],
      evidenceIds: ['e:body'],
    },
    security: {
      alternatives: [[{ scheme: 'apiKey', scopes: [] }]],
      evidenceIds: ['e:security'],
    },
    servers: { urls: ['https://api.example.test'], evidenceIds: ['e:servers'] },
    applicationStatus: {
      path: 'status',
      pathConfidence: 'explicit',
      successValues: ['OK'],
      evidenceIds: ['e:status'],
    },
    semanticAssertions: [
      {
        id: 'items-present',
        assert: { operation: 'fieldPresent', path: 'items' },
        evidenceIds: ['e:semantic'],
      },
    ],
    completeness: {
      parameters: { status: 'complete', evidenceIds: ['e:completeness'] },
      responses: { status: 'complete', evidenceIds: ['e:completeness'] },
      semantics: { status: 'partial', evidenceIds: ['e:completeness'] },
    },
    behavioralStatements: [
      {
        text: 'Items are returned in stable order.',
        evidenceIds: ['e:behavior'],
      },
    ],
    referencedUrls: [
      { url: 'https://docs.example.test/widgets', evidenceIds: ['e:url'] },
    ],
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
  planningContracts: [
    {
      operationId,
      artifact: 'endpoints/get-widgets/planning-contract.json',
      canonical: true,
    },
  ],
  resolvedContracts: [
    {
      operationId,
      artifact: 'endpoints/get-widgets/resolved-contract.json',
      canonical: true,
    },
  ],
};

function pointer(document: unknown, value: string): unknown {
  return value
    .split('/')
    .slice(1)
    .reduce<unknown>(
      (current, segment) =>
        (current as Record<string, unknown> | undefined)?.[
          segment.replaceAll('~1', '/').replaceAll('~0', '~')
        ],
      document,
    );
}

test('source maps preserve fact, source, location, modality, provider, adapter, and policy links', () => {
  const artifact = buildSourceMap(
    operationId,
    [planning],
    [resolved],
    {
      schemaVersion: '1.0.0',
      sources,
      evidence: ledgerEvidence,
    },
    references,
  );

  assert.deepEqual(artifact.sources, [
    {
      sourceId: 'snapshot:widgets',
      configuredSourceId: 'docs',
      kind: 'documentation/html',
      locator: 'https://docs.example.test/widgets',
      provider: 'html-documentation',
      label: undefined,
    },
  ]);
  const byId = new Map(ledgerEvidence.map((item) => [item.id, item]));
  for (const fact of artifact.facts) {
    const projection = fact.stage === 'planning' ? planning : resolved;
    const mappedFact = pointer(projection, fact.pointer) as
      { evidenceIds: string[] } | undefined;
    assert.ok(mappedFact, `${fact.stage}${fact.pointer}`);
    assert.deepEqual(fact.evidenceIds, mappedFact.evidenceIds);
    for (const evidenceId of fact.evidenceIds) {
      const item = byId.get(evidenceId);
      const mapped = artifact.evidence.find(
        (entry) => entry.evidenceId === evidenceId,
      );
      assert.ok(item && mapped, evidenceId);
      assert.equal(mapped.sourceId, item.source.sourceId);
      assert.equal(mapped.subjectId, item.subject.id);
      assert.equal(mapped.pointer, item.source.pointer);
      assert.equal(mapped.modality, item.modality);
      assert.equal(mapped.provider, item.provenance.provider);
      assert.equal(mapped.adapter, item.provenance.adapter);
    }
  }
  const parameterFacts = artifact.facts.filter(
    (fact) => fact.pointer === '/contract/parameters/0',
  );
  assert.equal(parameterFacts.length, 2);
  assert.ok(
    parameterFacts.every((fact) =>
      fact.resolutions.some((entry) => entry.ruleId === 'config:prefer-docs'),
    ),
  );
});

/**
 * Collects the JSON pointer of every evidence-backed node in a contract. Evidence-backed nodes do
 * not nest, so the walk stops at each one and never reads payloads (schemas, examples) beneath it.
 */
function evidenceBackedPointers(value: unknown, at: string): string[] {
  if (!value || typeof value !== 'object') return [];
  if (
    !Array.isArray(value) &&
    Array.isArray((value as { evidenceIds?: unknown }).evidenceIds)
  )
    return [at];
  return Object.entries(value).flatMap(([key, child]) =>
    evidenceBackedPointers(
      child,
      `${at}/${key.replaceAll('~', '~0').replaceAll('/', '~1')}`,
    ),
  );
}

test('source maps include every evidence-backed planning and resolved contract fact', () => {
  const artifact = buildSourceMap(
    operationId,
    [planning],
    [resolved],
    {
      schemaVersion: '1.0.0',
      sources,
      evidence: ledgerEvidence,
    },
    references,
  );

  for (const projection of [planning, resolved]) {
    const expected = evidenceBackedPointers(
      projection.contract,
      '/contract',
    ).sort();
    // Guards the walk itself: the fixture populates every evidence-backed section of the model.
    assert.equal(expected.length, 19);
    const mapped = artifact.facts
      .filter((fact) => fact.stage === projection.stage)
      .map((fact) => fact.pointer)
      .sort();
    assert.deepEqual(mapped, expected, `${projection.stage} source map facts`);
  }
});

test('source maps never emit references to evidence missing from the ledger', () => {
  const withDangling = structuredClone(planning);
  withDangling.contract.parameters[0].evidenceIds = [
    'e:parameter',
    'e:missing',
  ];
  withDangling.contract.referencedUrls[0].evidenceIds = ['e:missing'];
  withDangling.reconciliationBasis = [
    resolution,
    { ...resolution, claimGroupId: 'claim:ghost', evidenceIds: ['e:missing'] },
  ];

  const artifact = buildSourceMap(
    operationId,
    [withDangling],
    [],
    {
      schemaVersion: '1.0.0',
      sources,
      evidence: ledgerEvidence,
    },
    references,
  );

  const known = new Set(ledgerEvidence.map((item) => item.id));
  assert.ok(artifact.evidence.every((entry) => known.has(entry.evidenceId)));
  assert.ok(
    artifact.facts.every((fact) =>
      fact.evidenceIds.every((id) => known.has(id)),
    ),
  );
  assert.ok(
    artifact.facts.every((fact) =>
      fact.resolutions.every((entry) => entry.claimGroupId !== 'claim:ghost'),
    ),
  );

  const parameter = artifact.facts.find(
    (fact) => fact.pointer === '/contract/parameters/0',
  );
  assert.deepEqual(parameter?.evidenceIds, ['e:parameter']);
  // A fact whose only evidence is missing stays visible, with no provenance rather than invented provenance.
  const url = artifact.facts.find(
    (fact) => fact.pointer === '/contract/referencedUrls/0',
  );
  assert.deepEqual(
    [url?.evidenceIds, url?.subjectIds, url?.resolutions],
    [[], [], []],
  );
});
