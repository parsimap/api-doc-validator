import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildClaimGroups,
  findSourceConflicts,
  type ClaimGroup,
} from '../src/evidence/claim-groups.js';
import {
  EVIDENCE_ITEM_SCHEMA_VERSION,
  SOURCE_DESCRIPTOR_SCHEMA_VERSION,
  type EvidenceItem,
  type OperationCandidate,
  type SourceDescriptor,
} from '../src/evidence/model.js';
import {
  configuredPolicyResolver,
  validateReconciliationConfiguration,
  type ReconciliationConfiguration,
} from '../src/reconciliation/configured.js';
import {
  configuredOverridePolicy,
  executionContract,
  projectPlanningContract,
} from '../src/reconciliation/planning.js';
import { mergeDuplicateCandidates } from '../src/evidence/manual-contracts.js';
import { projectResolvedContract } from '../src/reconciliation/resolved.js';
import { validateConfigurationShape } from '../src/configuration/schema.js';

const capturedAt = '2026-01-01T00:00:00.000Z';
const operation = 'operation:get:/items';

function descriptor(
  id: string,
  kind: string,
  member?: string,
): SourceDescriptor {
  return {
    schemaVersion: SOURCE_DESCRIPTOR_SCHEMA_VERSION,
    id,
    kind,
    locator: `memory://${id}`,
    revision: { kind: 'version', value: '1' },
    capturedAt,
    provider: { name: 'test-provider', version: '1.0.0' },
    ...(member
      ? { lineage: [{ relation: 'member-of', sourceId: member }] }
      : {}),
  };
}

const sources = [
  descriptor('docs', 'documentation/html'),
  descriptor('source:docs-page', 'documentation/html', 'docs'),
  descriptor('manual', 'manual/contract'),
  descriptor('source:manual-file', 'manual/contract', 'manual'),
  descriptor('source:runtime', 'runtime/http'),
  descriptor('source:review', 'manual/decision'),
];

function item(
  id: string,
  sourceId: string,
  subjectId: string,
  property: string,
  value: EvidenceItem['value'],
  modality: EvidenceItem['modality'] = 'declared',
  kind = 'operation-parameter',
): EvidenceItem {
  return {
    schemaVersion: EVIDENCE_ITEM_SCHEMA_VERSION,
    id,
    subject: {
      id: `${operation}#${subjectId}`,
      kind,
      operationId: operation,
      property,
    },
    modality,
    state: 'supports',
    value,
    source: { sourceId },
    provenance: { provider: 'test-provider', capturedAt },
  };
}

const evidence: EvidenceItem[] = [
  item(
    'e:description:docs',
    'source:docs-page',
    'parameter:query:limit:description',
    'description',
    'Maximum rows.',
  ),
  item(
    'e:description:manual',
    'source:manual-file',
    'parameter:query:limit:description',
    'description',
    'Row limit.',
  ),
  item(
    'e:required:docs',
    'source:docs-page',
    'parameter:query:limit:required',
    'required',
    false,
  ),
  item(
    'e:required:runtime',
    'source:runtime',
    'parameter:query:limit:required',
    'required',
    true,
    'observed',
  ),
  item('e:enum:docs', 'source:docs-page', 'parameter:query:sort:enum', 'enum', [
    'name',
    'created',
  ]),
  item(
    'e:enum:manual',
    'source:manual-file',
    'parameter:query:sort:enum',
    'enum',
    ['name', 'created', 'updated'],
  ),
  item(
    'e:field:docs',
    'source:docs-page',
    'response-field:items[].id:type',
    'type',
    'integer',
    'declared',
    'operation-response-field',
  ),
  item(
    'e:field:runtime',
    'source:runtime',
    'response-field:items[].id:type',
    'type',
    'string',
    'observed',
    'operation-response-field',
  ),
  item(
    'e:deprecated:manual',
    'source:manual-file',
    'deprecated',
    'deprecated',
    true,
    'declared',
    'operation',
  ),
  item(
    'e:deprecated:review',
    'source:review',
    'deprecated',
    'deprecated',
    false,
    'decided',
    'operation',
  ),
];

const policies: ReconciliationConfiguration = {
  policies: [
    {
      id: 'descriptions-from-docs',
      match: { property: 'description' },
      prefer: { sources: ['docs'] },
    },
    {
      id: 'requiredness-from-runtime',
      match: { kind: 'operation-parameter', property: 'required' },
      prefer: { modalities: ['observed'] },
      stages: ['resolved'],
    },
    {
      id: 'enums-from-contract',
      match: { subject: '*#parameter:*:enum' },
      prefer: { sources: ['manual'] },
    },
    {
      id: 'response-types-observed',
      match: { kind: 'operation-response-field', property: 'type' },
      prefer: { modalities: ['observed'] },
    },
    {
      id: 'deprecation-needs-decision',
      match: { property: 'deprecated' },
      prefer: { modalities: ['decided'] },
    },
  ],
};

function bySubject(groups: ClaimGroup[], suffix: string): ClaimGroup {
  const group = groups.find(
    (candidate) => candidate.subject.id === `${operation}#${suffix}`,
  );
  assert.ok(group, suffix);
  return group;
}

test('legacy Express-style operation references match canonical subjects', () => {
  const canonicalOperation = 'operation:get:/users/{id}';
  const canonicalEvidence = structuredClone(evidence[0]);
  canonicalEvidence.id = 'e:legacy-operation-reference';
  canonicalEvidence.subject = {
    ...canonicalEvidence.subject,
    id: `${canonicalOperation}#parameter:query:limit:description`,
    operationId: canonicalOperation,
  };
  const [group] = buildClaimGroups([canonicalEvidence]);

  for (const match of [
    { operation: 'operation:get:/users/:id' },
    {
      subject: 'operation:get:/users/:id#parameter:query:limit:description',
    },
  ]) {
    const resolve = configuredPolicyResolver(
      {
        policies: [
          {
            id: 'legacy-operation-reference',
            match,
            prefer: { sources: ['docs'] },
          },
        ],
      },
      'planning',
      [canonicalEvidence],
      sources,
    );
    assert.equal(resolve(group)?.status, 'selected');
  }
});

test('subject-sensitive policies resolve different subjects differently and keep every conflict visible', () => {
  const groups = buildClaimGroups(evidence);
  const resolve = configuredPolicyResolver(
    policies,
    'resolved',
    evidence,
    sources,
  );
  const expectations: Array<[string, string, unknown]> = [
    [
      'parameter:query:limit:description',
      'config:descriptions-from-docs',
      'Maximum rows.',
    ],
    [
      'parameter:query:limit:required',
      'config:requiredness-from-runtime',
      true,
    ],
    [
      'parameter:query:sort:enum',
      'config:enums-from-contract',
      ['name', 'created', 'updated'],
    ],
    [
      'response-field:items[].id:type',
      'config:response-types-observed',
      'string',
    ],
    ['deprecated', 'config:deprecation-needs-decision', false],
  ];
  for (const [subject, ruleId, value] of expectations) {
    const group = bySubject(groups, subject);
    const resolution = resolve(group);
    assert.equal(resolution?.ruleId, ruleId, subject);
    assert.equal(resolution?.status, 'selected', subject);
    assert.deepEqual(resolution?.selectedValue, value, subject);
    assert.deepEqual(
      resolution?.evidenceIds,
      group.evidenceIds,
      `${subject} must keep every contributing claim`,
    );
    assert.match(resolution?.reason ?? '', /competing value/);
  }
  // Policies select values; they do not erase the conflicts they resolve.
  assert.equal(findSourceConflicts(groups).length, expectations.length);
});

test('stage-scoped policies do not apply to other projections, and planning falls back to core rules', () => {
  const groups = buildClaimGroups(evidence);
  const planning = configuredOverridePolicy(
    evidence,
    configuredPolicyResolver(policies, 'planning', evidence, sources),
  );
  const required = planning.resolve(
    bySubject(groups, 'parameter:query:limit:required'),
  );
  assert.equal(required.ruleId, 'core:exact-agreement');
  assert.equal(required.status, 'unresolved');
  assert.equal(
    planning.resolve(bySubject(groups, 'parameter:query:limit:description'))
      .ruleId,
    'config:descriptions-from-docs',
  );
});

test('without a policy no source order acts as authority', () => {
  const forward = buildClaimGroups(evidence);
  const reversed = buildClaimGroups([...evidence].reverse());
  const forwardResolver = configuredOverridePolicy(
    evidence,
    configuredPolicyResolver({ policies: [] }, 'planning', evidence, sources),
  );
  const reversedResolver = configuredOverridePolicy(
    [...evidence].reverse(),
    configuredPolicyResolver(
      { policies: [] },
      'planning',
      [...evidence].reverse(),
      [...sources].reverse(),
    ),
  );
  for (const group of forward) {
    const left = forwardResolver.resolve(group);
    const right = reversedResolver.resolve(
      reversed.find((candidate) => candidate.id === group.id),
    );
    assert.deepEqual(left, right);
    assert.equal(
      left.status,
      'unresolved',
      `${group.subject.id} has conflicting evidence and no policy`,
    );
  }
});

test('overlapping policies and disagreeing preferred evidence stay unresolved', () => {
  const groups = buildClaimGroups(evidence);
  const overlapping = configuredPolicyResolver(
    {
      policies: [
        {
          id: 'a',
          match: { property: 'description' },
          prefer: { sources: ['docs'] },
        },
        {
          id: 'b',
          match: { subject: '*:description' },
          prefer: { sources: ['manual'] },
        },
      ],
    },
    'resolved',
    evidence,
    sources,
  );
  const ambiguous = overlapping(
    bySubject(groups, 'parameter:query:limit:description'),
  );
  assert.equal(ambiguous?.ruleId, 'config:ambiguous-policy');
  assert.equal(ambiguous?.status, 'unresolved');

  const disagreeing = configuredPolicyResolver(
    {
      policies: [
        {
          id: 'both',
          match: { property: 'description' },
          prefer: { sources: ['docs', 'manual'] },
        },
      ],
    },
    'resolved',
    evidence,
    sources,
  );
  const resolution = disagreeing(
    bySubject(groups, 'parameter:query:limit:description'),
  );
  assert.equal(resolution?.ruleId, 'config:both');
  assert.equal(resolution?.status, 'unresolved');

  const absent = configuredPolicyResolver(
    {
      policies: [
        {
          id: 'none',
          match: { property: 'description' },
          prefer: { modalities: ['derived'] },
        },
      ],
    },
    'resolved',
    evidence,
    sources,
  );
  assert.equal(
    absent(bySubject(groups, 'parameter:query:limit:description')),
    undefined,
  );
});

test('applied policies are visible in the resolved contract projection', () => {
  const contractEvidence = evidence.filter((entry) =>
    entry.subject.id.includes('limit'),
  );
  const groups = buildClaimGroups(contractEvidence);
  const projection = projectResolvedContract(
    {
      id: operation,
      contract: {
        endpoint: { method: 'GET', path: '/items' },
        parameters: [
          {
            name: 'limit',
            location: 'query',
            required: false,
            description: 'Maximum rows.',
          },
        ],
      },
      sourceEvidenceIds: contractEvidence.map((entry) => entry.id),
      confidence: 'high',
    },
    groups,
    contractEvidence,
    configuredPolicyResolver(policies, 'resolved', contractEvidence, sources),
  );
  assert.deepEqual(
    projection.reconciliationBasis
      .map((resolution) => resolution.ruleId)
      .sort(),
    ['config:descriptions-from-docs', 'config:requiredness-from-runtime'],
  );
  assert.equal(projection.contract.parameters[0].required, true);
  assert.equal(projection.publicationCandidate, true);
});

test('reconciliation policies are validated separately from source acquisition', () => {
  assert.deepEqual(
    validateReconciliationConfiguration(policies, ['docs', 'manual']),
    [],
  );
  const issues = validateReconciliationConfiguration(
    {
      policies: [
        {
          id: 'dup',
          match: { property: 'type' },
          prefer: { sources: ['ghost', 'docs', 'docs'] },
        },
        {
          id: 'dup',
          match: { property: 'type' },
          prefer: { modalities: ['observed'] },
        },
      ],
    },
    ['docs'],
  );
  assert.deepEqual(issues.map((issue) => issue.path).sort(), [
    'reconciliation.policies.0.prefer.sources',
    'reconciliation.policies.0.prefer.sources.0',
    'reconciliation.policies.1.id',
  ]);
  const shape = validateConfigurationShape({
    reconciliation: {
      policies: [
        { id: 'x', match: {}, prefer: { modalities: ['guessed'] }, order: 1 },
      ],
    },
  });
  assert.deepEqual(shape.map((issue) => issue.path).sort(), [
    'reconciliation.policies.0.match',
    'reconciliation.policies.0.order',
    'reconciliation.policies.0.prefer.modalities.0',
  ]);
});

test('selected descriptions are materialized in the projected contract', () => {
  const contractEvidence = evidence.filter((entry) =>
    entry.subject.id.endsWith('limit:description'),
  );
  const groups = buildClaimGroups(contractEvidence);
  const projection = projectResolvedContract(
    {
      id: operation,
      contract: {
        endpoint: { method: 'GET', path: '/items' },
        parameters: [
          { name: 'limit', location: 'query', description: 'Row limit.' },
        ],
      },
      sourceEvidenceIds: contractEvidence.map((entry) => entry.id),
      confidence: 'high',
    },
    groups,
    contractEvidence,
    configuredPolicyResolver(policies, 'resolved', contractEvidence, sources),
  );
  assert.equal(
    projection.reconciliationBasis[0].selectedValue,
    'Maximum rows.',
  );
  assert.equal(projection.contract.parameters[0].description, 'Maximum rows.');
});

test('a decided deprecation intent is materialized in the operation metadata', () => {
  const deprecation = evidence.filter(
    (entry) => entry.subject.property === 'deprecated',
  );
  const projection = projectResolvedContract(
    {
      id: operation,
      contract: { endpoint: { method: 'GET', path: '/items' }, parameters: [] },
      sourceEvidenceIds: deprecation.map((entry) => entry.id),
      confidence: 'high',
    },
    buildClaimGroups(deprecation),
    deprecation,
    configuredPolicyResolver(policies, 'resolved', deprecation, sources),
  );
  const [resolution] = projection.reconciliationBasis;
  assert.equal(resolution.ruleId, 'core:human-decision');
  assert.equal(resolution.status, 'selected');
  assert.equal(projection.contract.metadata?.deprecated, false);
  assert.equal(projection.publicationCandidate, true);
});

test('a selection the contract cannot express stays unresolved instead of passing as resolved', () => {
  const rateLimit = [
    item(
      'e:rate:manual',
      'source:manual-file',
      'rate-limit',
      'rateLimit',
      100,
      'declared',
      'operation',
    ),
    item(
      'e:rate:review',
      'source:review',
      'rate-limit',
      'rateLimit',
      50,
      'decided',
      'operation',
    ),
  ];
  const groups = buildClaimGroups(rateLimit);
  const projection = projectResolvedContract(
    {
      id: operation,
      contract: { endpoint: { method: 'GET', path: '/items' }, parameters: [] },
      sourceEvidenceIds: rateLimit.map((entry) => entry.id),
      confidence: 'high',
    },
    groups,
    rateLimit,
    configuredPolicyResolver(policies, 'resolved', rateLimit, sources),
  );
  const [resolution] = projection.reconciliationBasis;
  assert.equal(resolution.ruleId, 'core:human-decision');
  assert.equal(resolution.status, 'unresolved');
  assert.equal(resolution.selectedValue, undefined);
  assert.match(resolution.reason, /no place in this contract projection/);
  assert.deepEqual(projection.unresolvedClaimGroupIds, [
    resolution.claimGroupId,
  ]);
  assert.equal(projection.publicationCandidate, false);
});

test('execution uses reconciled planning values and withholds unresolved facts', () => {
  const planningEvidence = evidence.filter(
    (entry) =>
      entry.subject.id.includes('sort:enum') ||
      entry.subject.id.includes('limit:required'),
  );
  const groups = buildClaimGroups(planningEvidence);
  const candidate: OperationCandidate = {
    id: operation,
    contract: {
      endpoint: { method: 'GET', path: '/items' },
      parameters: [
        { name: 'limit', location: 'query', required: false, example: 10 },
        { name: 'sort', location: 'query', allowedValues: ['name', 'created'] },
      ],
    },
    sourceEvidenceIds: planningEvidence.map((entry) => entry.id),
    confidence: 'high' as const,
  };
  const planning = projectPlanningContract(
    candidate,
    groups,
    [
      configuredOverridePolicy(
        planningEvidence,
        configuredPolicyResolver(
          policies,
          'planning',
          planningEvidence,
          sources,
        ),
      ),
    ],
    planningEvidence,
  );
  const executed = executionContract(candidate.contract, planning);
  // The enum policy applies at planning time; requiredness is resolved-only, so it stays unresolved here.
  assert.deepEqual(executed.parameters[1].allowedValues, [
    'name',
    'created',
    'updated',
  ]);
  assert.equal(executed.parameters[0].required, undefined);
  assert.equal(executed.parameters[0].example, 10);
  assert.deepEqual(
    candidate.contract.parameters?.[1].allowedValues,
    ['name', 'created'],
    'the candidate itself is not mutated',
  );
});

test('duplicate operation candidates merge into one canonical candidate without picking values by order', () => {
  const merged = mergeDuplicateCandidates([
    {
      id: operation,
      contract: {
        documentationUrl: 'https://docs.example.test/v1/items',
        endpoint: { method: 'GET', path: '/items' },
        parameters: [{ name: 'limit', location: 'query', type: 'integer' }],
      },
      sourceEvidenceIds: ['e:1'],
      confidence: 'high',
    },
    {
      id: operation,
      contract: {
        documentationUrl: 'https://docs.example.test/v2/items',
        endpoint: { method: 'GET', path: '/items' },
        parameters: [
          { name: 'limit', location: 'query', type: 'string' },
          { name: 'page', location: 'query' },
        ],
      },
      sourceEvidenceIds: ['e:2'],
      confidence: 'high',
    },
  ]);
  assert.equal(merged.candidates.length, 1);
  assert.deepEqual(merged.candidates[0].sourceEvidenceIds, ['e:1', 'e:2']);
  assert.deepEqual(
    merged.candidates[0].contract.parameters.map((parameter) => parameter.name),
    ['limit', 'page'],
  );
  assert.deepEqual(merged.duplicates, [
    {
      key: operation,
      kept: 'https://docs.example.test/v1/items',
      duplicate: 'https://docs.example.test/v2/items',
    },
  ]);
});

test('merging two snapshots is independent of their order and never lets order pick conflicting facts', () => {
  const snapshot = (
    url: string,
    example: string,
    response: number,
    mediaType: string,
    successValue: string,
    responses: string,
  ) => ({
    id: operation,
    contract: {
      documentationUrl: url,
      endpoint: { method: 'GET', path: '/items' },
      parameters: [{ name: 'limit', location: 'query' }],
      sampleRequests: [{ method: 'GET', url: example }],
      sampleResponses: [{ value: { total: response } }],
      documentedResponse: { kind: 'binary', mediaTypes: [mediaType] },
      successCriteria: {
        http: '2xx-3xx',
        applicationStatus: { name: 'status', successValues: [successValue] },
      },
      semanticAssertions: [{ id: `assertion-${response}` }],
      behavioralStatements: [{ text: `Returns ${response} rows by default.` }],
      sourceCompleteness: {
        parameters: { status: 'complete' },
        responses: { status: responses },
      },
    },
    sourceEvidenceIds: [`e:${response}`],
    confidence: 'high' as const,
  });
  const releaseA = snapshot(
    'https://docs.example.test/v1/items',
    'https://api.example.test/items?limit=1',
    1,
    'image/png',
    'OK',
    'complete',
  );
  const releaseB = snapshot(
    'https://docs.example.test/v2/items',
    'https://api.example.test/items?limit=2',
    2,
    'image/webp',
    'SUCCESS',
    'partial',
  );

  const forward = mergeDuplicateCandidates([releaseA, releaseB]);
  const reverse = mergeDuplicateCandidates([releaseB, releaseA]);
  assert.deepEqual(forward, reverse);

  const [merged] = forward.candidates;
  // Every documented example is kept, so each is executed; none is chosen by arrival order.
  assert.deepEqual(
    merged.contract.sampleRequests.map((request) => request.url),
    [
      'https://api.example.test/items?limit=1',
      'https://api.example.test/items?limit=2',
    ],
  );
  assert.deepEqual(
    merged.contract.sampleResponses.map((response) => response.value),
    [{ total: 1 }, { total: 2 }],
  );
  assert.equal(merged.contract.semanticAssertions.length, 2);
  assert.equal((merged.contract.behavioralStatements as unknown[]).length, 2);
  // Disagreeing single-valued facts are left unset and reported instead of taken from either release.
  assert.equal(merged.contract.documentedResponse, undefined);
  assert.equal(merged.contract.successCriteria?.applicationStatus, undefined);
  assert.deepEqual(
    forward.conflicts.map((conflict) => conflict.fact),
    ['documentedResponse', 'successCriteria.applicationStatus'],
  );
  assert.deepEqual(forward.conflicts[0].documentationUrls, [
    'https://docs.example.test/v1/items',
    'https://docs.example.test/v2/items',
  ]);
  const completeness = merged.contract.sourceCompleteness as Record<
    string,
    { status: string }
  >;
  assert.equal(completeness.parameters.status, 'complete');
  assert.equal(completeness.responses.status, 'partial');
});

test('source and modality preferences intersect and retain competing evidence', () => {
  const items = [
    item(
      'docs-declared',
      'source:docs-page',
      'parameter:query:limit:required',
      'required',
      false,
    ),
    item(
      'docs-observed',
      'source:docs-page',
      'parameter:query:limit:required',
      'required',
      true,
      'observed',
    ),
    item(
      'runtime-observed',
      'source:runtime',
      'parameter:query:limit:required',
      'required',
      false,
      'observed',
    ),
  ];
  const [group] = buildClaimGroups(items);
  const resolve = configuredPolicyResolver(
    {
      policies: [
        {
          id: 'intersection',
          match: { property: 'required' },
          prefer: { sources: ['docs'], modalities: ['observed'] },
        },
      ],
    },
    'planning',
    items,
    sources,
  );
  const result = resolve(group);
  assert.equal(result?.status, 'selected');
  assert.equal(result?.selectedValue, true);
  assert.equal(result?.ruleId, 'config:intersection');
  assert.deepEqual(result?.evidenceIds, group.evidenceIds);
  assert.equal(findSourceConflicts([group]).length, 1);
});

test('conflicting preferred evidence remains unresolved with all source references', () => {
  const group = bySubject(
    buildClaimGroups(evidence),
    'parameter:query:limit:description',
  );
  const resolve = configuredPolicyResolver(
    {
      policies: [
        {
          id: 'both',
          match: { property: 'description' },
          prefer: { sources: ['docs', 'manual'] },
        },
      ],
    },
    'planning',
    evidence,
    sources,
  );
  const result = resolve(group);
  assert.equal(result?.status, 'unresolved');
  assert.equal(result?.selectedValue, undefined);
  assert.deepEqual(result?.evidenceIds, group.evidenceIds);
  assert.match(result?.reason ?? '', /disagrees/);
});

test('configuration problems name the policy, the source, and the configured alternatives', () => {
  assert.deepEqual(validateReconciliationConfiguration(undefined, []), []);
  assert.deepEqual(
    validateReconciliationConfiguration(
      {
        policies: [
          { id: 'a', match: {}, prefer: { sources: ['docs', 'docs'] } },
          { id: 'a', match: {}, prefer: { sources: ['gone'] } },
        ],
      },
      ['docs', 'spec'],
    ),
    [
      {
        path: 'reconciliation.policies.0.prefer.sources',
        message: 'Preferred sources must not repeat',
      },
      {
        path: 'reconciliation.policies.1.id',
        message: 'Duplicate reconciliation policy ID "a"',
      },
      {
        path: 'reconciliation.policies.1.prefer.sources.0',
        message: 'Policy prefers unknown source "gone"',
        suggestion: 'Configured sources: docs, spec',
      },
    ],
  );
  assert.equal(
    validateReconciliationConfiguration(
      { policies: [{ id: 'a', match: {}, prefer: { sources: ['gone'] } }] },
      [],
    )[0].suggestion,
    'Configured sources: none',
  );
});

test('operation-existence policies reject unknown, repeated, and competing references', () => {
  const policy = (id: string, referenceSources: string[]) => ({
    id,
    referenceSources,
    outsideReferenceSources: 'list' as const,
  });
  const issues = (...operationExistence: ReturnType<typeof policy>[]) =>
    validateReconciliationConfiguration({ operationExistence }, [
      'docs',
      'spec',
    ]);
  assert.deepEqual(issues(policy('one', ['docs', 'spec'])), []);
  assert.deepEqual(issues(policy('one', ['docs', 'gone', 'docs'])), [
    {
      path: 'reconciliation.operationExistence.0.referenceSources.1',
      message: 'Operation-existence policy references unknown source "gone"',
      suggestion: 'Configured sources: docs, spec',
    },
    {
      path: 'reconciliation.operationExistence.0.referenceSources.2',
      message: 'Reference source "docs" must not repeat',
    },
  ]);
  assert.deepEqual(issues(policy('one', ['docs']), policy('two', ['spec'])), [
    {
      path: 'reconciliation.operationExistence',
      message: 'At most one operation-existence policy may be configured',
    },
  ]);
  assert.equal(
    validateReconciliationConfiguration(
      { operationExistence: [policy('one', ['gone'])] },
      [],
    )[0].suggestion,
    'Configured sources: none',
  );
});

/** Two statements about one subject, so the claim group itself is in conflict. */
function disagreement(
  modality: EvidenceItem['modality'],
  provider: string,
  values: [EvidenceItem['value'], EvidenceItem['value']] = [true, false],
) {
  const facts = values.map((value, index) => ({
    ...item(
      `e:${modality}:${index}`,
      index ? 'source:review' : 'manual',
      'parameter:query:limit:required',
      'required',
      value,
      modality,
    ),
    provenance: { provider, capturedAt },
  }));
  const groups = buildClaimGroups(facts);
  const candidate: OperationCandidate = {
    id: operation,
    sourceEvidenceIds: facts.map((fact) => fact.id),
    confidence: 'high',
    contract: {
      endpoint: { method: 'GET', path: '/items' },
      parameters: [{ name: 'limit', location: 'query' }],
      sampleRequests: [],
      sampleResponses: [],
      documentedResponseFields: [],
      source: {},
    },
  };
  return { facts, groups, candidate };
}

test('configured overrides that disagree are left unresolved, and agreeing ones are selected', () => {
  const conflict = disagreement('declared', 'configured-override');
  const [unresolved] = conflict.groups.map((group) =>
    configuredOverridePolicy(conflict.facts).resolve(group),
  );
  assert.deepEqual(unresolved, {
    ruleId: 'core:conflicting-configured-overrides',
    claimGroupId: conflict.groups[0].id,
    status: 'unresolved',
    evidenceIds: conflict.groups[0].evidenceIds,
    reason:
      'Configured overrides selected incompatible values for this subject.',
  });
  assert.equal(unresolved.evidenceIds.length, 2);

  const agreement = disagreement('declared', 'configured-override', [
    true,
    true,
  ]);
  assert.deepEqual(
    configuredOverridePolicy(agreement.facts).resolve(agreement.groups[0]),
    {
      ruleId: 'core:configured-override',
      claimGroupId: agreement.groups[0].id,
      status: 'selected',
      selectedValue: true,
      evidenceIds: agreement.groups[0].evidenceIds,
      reason:
        'An explicit configured override selected the value for this subject.',
    },
  );
});

test('human decisions that disagree are left unresolved instead of falling back to another rule', () => {
  const { facts, groups, candidate } = disagreement('decided', 'human');
  const resolved = projectResolvedContract(candidate, groups, facts);
  assert.deepEqual(resolved.reconciliationBasis, [
    {
      ruleId: 'core:conflicting-human-decisions',
      claimGroupId: groups[0].id,
      status: 'unresolved',
      evidenceIds: groups[0].evidenceIds,
      reason: 'Multiple human decisions selected incompatible values.',
    },
  ]);
  assert.equal(resolved.publicationCandidate, false);
  assert.deepEqual(resolved.unresolvedClaimGroupIds, [groups[0].id]);
});

test('overlapping configured policies are named and keep every evidence reference', () => {
  const { facts, groups } = disagreement('declared', 'test-provider');
  const resolve = configuredPolicyResolver(
    {
      policies: ['first', 'second'].map((id) => ({
        id,
        match: { property: 'required' },
        prefer: { sources: ['manual'] },
      })),
    },
    'planning',
    facts,
    sources,
  );
  assert.deepEqual(resolve(groups[0]), {
    ruleId: 'config:ambiguous-policy',
    claimGroupId: groups[0].id,
    status: 'unresolved',
    evidenceIds: groups[0].evidenceIds,
    reason:
      'Reconciliation policies first, second all match this subject; none was applied.',
  });
});

test('an operation is executable only with resolved evidence of its own', () => {
  const { facts, groups, candidate } = disagreement(
    'declared',
    'test-provider',
    [true, true],
  );
  const own = projectPlanningContract(candidate, groups, undefined, facts);
  assert.equal(own.executable, true);
  const foreign = groups.map((group) => ({
    ...group,
    subject: { ...group.subject, operationId: 'operation:get:/other' },
  }));
  const none = projectPlanningContract(candidate, foreign, undefined, facts);
  assert.equal(none.executable, false);
  assert.deepEqual(none.reconciliationBasis, []);
  assert.deepEqual(
    projectPlanningContract(
      candidate,
      groups,
      [],
      facts,
    ).reconciliationBasis.map(({ ruleId, reason }) => [ruleId, reason]),
    [['core:no-policy', 'No reconciliation policy matched this subject.']],
  );
});
