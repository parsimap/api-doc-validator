import test from 'node:test';
import assert from 'node:assert/strict';
import { buildClaimGroups } from '../src/evidence/claim-groups.js';
import { EVIDENCE_ITEM_SCHEMA_VERSION, type EvidenceItem } from '../src/evidence/model.js';
import { createDefaultProviderRegistry, htmlDocumentationSource } from '../src/sources/default-registry.js';
import { projectPlanningContract } from '../src/reconciliation/planning.js';
import { projectResolvedContract } from '../src/reconciliation/resolved.js';
import { validateEndpointContract } from '../src/contracts/validate.js';
import type { EndpointContractProjection, ParameterLocation, PathConfidence } from '../src/contracts/model.js';

async function extractedContract() {
  return createDefaultProviderRegistry().extract(htmlDocumentationSource({
    url: 'https://docs.example.test/items',
    contentType: 'text/html',
    html: `<main><h1>Items</h1><h2>Request</h2>
      <code>GET https://api.example.test/items?limit=2</code>
      <h3>Optional Parameters</h3><ul><li><code>limit</code><code>integer</code></li></ul>
      <h2>Response Structure</h2><ul><li><code>items</code><code>array</code></li></ul>
      <p>Returns the available items for the supplied limit.</p></main>`,
  }), '2026-10-24T10:00:00.000Z');
}

test('projects a versioned evidence-backed endpoint contract', async () => {
  const result = await extractedContract();
  const groups = buildClaimGroups(result.evidence);
  const projection = projectPlanningContract(result.operationCandidates[0], groups, undefined, result.evidence);
  const contract = projection.contract;

  assert.equal(projection.schemaVersion, '2.0.0');
  assert.equal(contract.schemaVersion, '1.0.0');
  assert.equal(contract.stage, 'planning');
  assert.deepEqual(contract.operation, {
    id: 'operation:get:/items',
    method: 'GET',
    path: '/items',
    evidenceIds: contract.operation.evidenceIds,
  });
  assert.ok(contract.operation.evidenceIds.length > 0);
  assert.ok(contract.parameters[0].evidenceIds.length > 0);
  assert.deepEqual(validateEndpointContract(contract, new Set(result.evidence.map((item) => item.id))), []);
});

test('rejects invalid methods, locations, response paths, and schema versions', async () => {
  const result = await extractedContract();
  const projection = projectPlanningContract(result.operationCandidates[0], buildClaimGroups(result.evidence), undefined, result.evidence);
  const invalid = structuredClone(projection.contract) as EndpointContractProjection;
  invalid.schemaVersion = '9.0.0' as EndpointContractProjection['schemaVersion'];
  invalid.operation.method = 'FETCH';
  invalid.parameters[0].location = 'matrix' as ParameterLocation;
  invalid.response.fields[0].path = null;
  invalid.response.fields[0].pathConfidence = 'explicit' as PathConfidence;

  const paths = validateEndpointContract(invalid).map((issue) => issue.path);
  assert.ok(paths.includes('schemaVersion'));
  assert.ok(paths.includes('operation.method'));
  assert.ok(paths.includes('parameters.0.location'));
  assert.ok(paths.includes('response.fields.0.path'));
});

test('accepts unknown optional additions for compatible readers', async () => {
  const result = await extractedContract();
  const projection = projectPlanningContract(result.operationCandidates[0], buildClaimGroups(result.evidence), undefined, result.evidence);
  const extended = projection.contract as EndpointContractProjection & { futureAnnotation?: { enabled: boolean } };
  extended.futureAnnotation = { enabled: true };
  assert.deepEqual(validateEndpointContract(extended), []);
});

test('keeps planning conflicts unresolved and applies one explicit human decision only in the resolved candidate', async () => {
  const result = await extractedContract();
  const candidate = result.operationCandidates[0];
  const typeEvidence = result.evidence.find((item) => item.subject.kind === 'operation-parameter' && item.subject.property === 'type');
  assert.ok(typeEvidence);
  const additional: EvidenceItem[] = [
    {
      ...structuredClone(typeEvidence),
      id: 'evidence:postman-type',
      value: 'string',
      source: { sourceId: 'source:postman' },
      provenance: { provider: 'postman', capturedAt: '2026-10-24T10:00:00.000Z' },
    },
    {
      ...structuredClone(typeEvidence),
      schemaVersion: EVIDENCE_ITEM_SCHEMA_VERSION,
      id: 'evidence:human-type-decision',
      modality: 'decided',
      value: 'number',
      source: { sourceId: 'source:manual-decision' },
      provenance: { provider: 'manual-decision', capturedAt: '2026-10-24T10:05:00.000Z' },
    },
  ];
  const evidence = [...result.evidence, ...additional];
  const groups = buildClaimGroups(evidence);
  const planning = projectPlanningContract(candidate, groups, undefined, evidence);
  const resolved = projectResolvedContract(candidate, groups, evidence);

  assert.equal(planning.executable, false);
  assert.equal(planning.contract.parameters[0].type, undefined);
  assert.equal(resolved.publicationCandidate, true);
  assert.equal(resolved.contract.stage, 'resolved');
  assert.equal(resolved.contract.resolutionStatus, 'resolved');
  assert.equal(resolved.contract.parameters[0].type, 'number');
  assert.equal(resolved.reconciliationBasis.find((resolution) => resolution.ruleId === 'core:human-decision')?.selectedValue, 'number');
  assert.ok(resolved.sourceEvidenceIds.includes('evidence:postman-type'));
  assert.ok(resolved.sourceEvidenceIds.includes('evidence:human-type-decision'));
});
