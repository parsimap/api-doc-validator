import test from 'node:test';
import assert from 'node:assert/strict';
import { buildClaimGroups } from '../src/evidence/claim-groups.js';
import { EvidenceLedger } from '../src/evidence/ledger.js';
import {
  normalizeDecisionEvidence,
  normalizeRuntimeEvidence,
} from '../src/evidence/run-evidence.js';
import { projectResolvedContract } from '../src/reconciliation/resolved.js';
import {
  createDefaultProviderRegistry,
  htmlDocumentationSource,
} from '../src/sources/default-registry.js';
import type { DocumentationContract } from '../src/types.js';

const context = {
  runId: 'run-123',
  capturedAt: '2026-10-24T12:00:00.000Z',
  environment: 'https://api.example.test/',
};

const contract: DocumentationContract = {
  endpoint: { method: 'GET', path: '/items' },
  parameters: [
    {
      name: 'format',
      location: 'query',
      type: 'string',
      allowedValues: ['json'],
    },
  ],
};

test('normalizes compact runtime observations without retaining response payloads', () => {
  const normalized = normalizeRuntimeEvidence(context, [
    {
      contract,
      executions: [
        {
          id: 'baseline',
          response: { status: 200, json: { count: 2, secret: 'do-not-copy' } },
        },
      ],
      observedShape: {
        successfulJsonExecutions: 1,
        fields: [
          {
            path: 'count',
            types: ['integer'],
            observedIn: 1,
            totalExecutions: 1,
          },
        ],
      },
      decisions: [],
    },
  ]);

  assert.equal(normalized.source.kind, 'runtime/http');
  assert.equal(normalized.source.scope?.environment, context.environment);
  assert.equal(normalized.evidence[0].modality, 'observed');
  assert.equal(
    normalized.evidence[0].subject.id,
    'operation:get:/items#response-field:count:type',
  );
  assert.equal(normalized.evidence[0].value, 'integer');
  assert.ok(!JSON.stringify(normalized).includes('do-not-copy'));
});

test('normalizes only explicit resolved decisions and uses them in resolved projection', async () => {
  const extraction = await createDefaultProviderRegistry().extract(
    htmlDocumentationSource({
      url: 'https://docs.example.test/items',
      contentType: 'text/html',
      html: '<main><h1>Items</h1><pre>GET https://api.example.test/items?format=json</pre><h2>Parameters</h2><ul><li><code>format</code><code>string</code><code>json</code></li></ul></main>',
    }),
    '2026-10-24T10:00:00.000Z',
  );
  const candidate = extraction.operationCandidates[0];
  assert.ok(candidate);
  candidate.contract.parameters = [
    {
      name: 'format',
      location: 'query',
      type: 'string',
      allowedValues: ['json'],
    },
  ];

  const decision = normalizeDecisionEvidence(context, [
    {
      contract: candidate.contract,
      executions: [],
      observedShape: { fields: [] },
      decisions: [
        {
          id: 'resolve-postman-enum-format',
          status: 'pending',
          resolution: null,
        },
        {
          id: 'format-choice',
          parameter: 'format',
          status: 'resolved',
          resolution: { publicValues: ['json', 'xml'] },
        },
      ],
    },
  ]);
  assert.equal(decision.evidence.length, 1);
  assert.equal(decision.evidence[0].modality, 'decided');

  const ledger = new EvidenceLedger();
  ledger.addProviderResult(extraction);
  ledger.addProviderResult(decision);
  const snapshot = ledger.snapshot();
  const groups = buildClaimGroups(snapshot.evidence);
  const resolved = projectResolvedContract(
    candidate,
    groups,
    snapshot.evidence,
  );
  assert.deepEqual(resolved.contract.parameters[0].enum, ['json', 'xml']);
  assert.ok(
    resolved.reconciliationBasis.some(
      (basis) => basis.ruleId === 'core:human-decision',
    ),
  );
});
