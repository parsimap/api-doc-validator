import test from 'node:test';
import assert from 'node:assert/strict';
import { buildClaimGroups } from '../src/evidence/claim-groups.js';
import { EvidenceLedger } from '../src/evidence/ledger.js';
import {
  applyManualOverrideEvidence,
  rescueOperationWithManualOverride,
} from '../src/evidence/manual-overrides.js';
import { aggregateDocumentedResponseShape } from '../src/observe.js';
import {
  EVIDENCE_ITEM_SCHEMA_VERSION,
  type EvidenceItem,
  type OperationCandidate,
} from '../src/evidence/model.js';
import {
  configuredOverridePolicy,
  projectPlanningContract,
} from '../src/reconciliation/planning.js';
import { projectResolvedContract } from '../src/reconciliation/resolved.js';
import {
  createDefaultProviderRegistry,
  htmlDocumentationSource,
} from '../src/sources/default-registry.js';

const capturedAt = '2026-10-24T12:00:00.000Z';

function candidate(): OperationCandidate {
  return {
    id: 'operation:get:/items',
    confidence: 'high',
    sourceEvidenceIds: ['evidence:docs-enum'],
    contract: {
      documentationUrl: 'https://docs.example.test/items',
      endpoint: { method: 'GET', path: '/items' },
      parameters: [
        {
          name: 'limit',
          location: 'query',
          type: 'integer',
          allowedValues: [0],
        },
      ],
      documentedResponseFields: [],
    },
  };
}

test('records the matching configured override as normalized declared evidence', () => {
  const original = candidate();
  const applied = applyManualOverrideEvidence(
    original,
    {
      'GET /items': {
        parameters: [
          {
            name: 'limit',
            location: 'query',
            type: 'integer',
            allowedValues: ['3'],
          },
        ],
      },
      'https://docs.example.test/items': {
        parameters: [
          {
            name: 'limit',
            location: 'query',
            type: 'integer',
            allowedValues: ['1', '2'],
          },
        ],
      },
    },
    capturedAt,
  );

  assert.equal(applied.matchedKey, 'https://docs.example.test/items');
  assert.deepEqual(original.contract.parameters?.[0].allowedValues, [0]);
  assert.deepEqual(
    applied.candidate.contract.parameters?.[0].allowedValues,
    [1, 2],
  );
  assert.equal(applied.result?.source.kind, 'manual/override');
  assert.equal(applied.result?.source.provider.name, 'configured-override');
  const enumEvidence = applied.result?.evidence.find(
    (item) => item.subject.property === 'enum',
  );
  assert.deepEqual(enumEvidence?.value, [1, 2]);
  assert.equal(enumEvidence?.modality, 'declared');
  assert.ok(
    applied.candidate.sourceEvidenceIds.includes(enumEvidence?.id ?? 'missing'),
  );
  const ledger = new EvidenceLedger();
  ledger.addProviderResult(applied.result);
  assert.equal(ledger.snapshot().sources[0].revision.kind, 'sha256');
});

test('uses an explicit configured-override rule in planning and resolved projections', () => {
  const applied = applyManualOverrideEvidence(
    candidate(),
    {
      '/items': {
        parameters: [
          {
            name: 'limit',
            location: 'query',
            type: 'integer',
            allowedValues: ['1', '2'],
          },
        ],
      },
    },
    capturedAt,
  );
  const manual = applied.result?.evidence.find(
    (item) => item.subject.property === 'enum',
  );
  assert.ok(manual);
  const docs: EvidenceItem = {
    schemaVersion: EVIDENCE_ITEM_SCHEMA_VERSION,
    id: 'evidence:docs-enum',
    subject: structuredClone(manual.subject),
    modality: 'declared',
    state: 'supports',
    value: [0],
    source: { sourceId: 'source:docs' },
    provenance: { provider: 'documentation-html', capturedAt },
  };
  const evidence = [docs, ...(applied.result?.evidence ?? [])];
  const groups = buildClaimGroups(evidence);
  const planning = projectPlanningContract(
    applied.candidate,
    groups,
    [configuredOverridePolicy(evidence)],
    evidence,
  );
  const resolved = projectResolvedContract(applied.candidate, groups, evidence);

  assert.deepEqual(planning.contract.parameters[0].enum, [1, 2]);
  assert.ok(
    planning.reconciliationBasis.some(
      (basis) => basis.ruleId === 'core:configured-override',
    ),
  );
  assert.deepEqual(resolved.contract.parameters[0].enum, [1, 2]);
  assert.ok(
    resolved.reconciliationBasis.some(
      (basis) => basis.ruleId === 'core:configured-override',
    ),
  );
});

test('leaves unmatched candidates unchanged and emits no source', () => {
  const original = candidate();
  const applied = applyManualOverrideEvidence(
    original,
    { '/other': { service: 'Other' } },
    capturedAt,
  );
  assert.equal(applied.candidate, original);
  assert.equal(applied.result, undefined);
});

test('rescues an unrecognized page only from an exact URL override with endpoint identity', async () => {
  const url = 'https://docs.example.test/custom-page';
  const extraction = await createDefaultProviderRegistry().extract(
    htmlDocumentationSource({
      url,
      contentType: 'text/html',
      html: '<main><h1>Custom integration notes</h1><p>No machine-readable endpoint is present.</p></main>',
    }),
    capturedAt,
  );
  assert.equal(extraction.operationCandidates.length, 0);

  const rescued = rescueOperationWithManualOverride(
    extraction,
    {
      '/rescued': { endpoint: { method: 'POST', path: '/ignored' } },
      [url]: {
        service: 'Rescued items',
        endpoint: { method: 'GET', path: '/rescued' },
        parameters: [
          {
            name: 'limit',
            location: 'query',
            type: 'integer',
            required: false,
          },
        ],
      },
    },
    capturedAt,
  );
  assert.ok(rescued?.result);
  assert.equal(rescued.candidate.id, 'operation:get:/rescued');
  assert.equal(rescued.candidate.contract.documentationUrl, url);
  assert.equal(rescued.result.operationCandidates.length, 1);
  assert.equal(
    rescued.result.diagnostics[0].code,
    'MANUAL_OVERRIDE_RESCUED_OPERATION',
  );
  assert.ok(
    rescued.result.evidence.some(
      (item) => item.subject.property === 'method' && item.value === 'GET',
    ),
  );
  assert.ok(
    rescued.result.evidence.some(
      (item) => item.subject.property === 'path' && item.value === '/rescued',
    ),
  );
  const rescuedContract = rescued.candidate.contract;
  assert.doesNotThrow(() =>
    aggregateDocumentedResponseShape(
      rescuedContract.sampleResponses,
      rescuedContract.documentedResponseFields,
      rescuedContract.sourceCompleteness,
    ),
  );
  assert.deepEqual(rescuedContract.sampleRequests, []);

  const ledger = new EvidenceLedger();
  ledger.addProviderResult(extraction);
  ledger.addProviderResult(rescued.result);
  const snapshot = ledger.snapshot();
  const groups = buildClaimGroups(snapshot.evidence);
  const planning = projectPlanningContract(
    rescued.candidate,
    groups,
    [configuredOverridePolicy(snapshot.evidence)],
    snapshot.evidence,
  );
  assert.equal(planning.executable, true);

  assert.equal(
    rescueOperationWithManualOverride(
      extraction,
      {
        [url]: { service: 'Still missing identity' },
      },
      capturedAt,
    ),
    undefined,
  );
  assert.equal(
    rescueOperationWithManualOverride(
      extraction,
      {
        [url]: {
          endpoint: { method: 'INVALID', path: 'missing-leading-slash' },
        },
      },
      capturedAt,
    ),
    undefined,
  );
});
