import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractSpecification } from '../src/openapi/acquire.js';
import type { TextFetcher } from '../src/openapi/references.js';
import {
  createDefaultProviderRegistry,
  htmlDocumentationSource,
} from '../src/sources/default-registry.js';
import {
  buildClaimGroups,
  findSourceConflicts,
} from '../src/evidence/claim-groups.js';
import { mergeDuplicateCandidates } from '../src/evidence/manual-contracts.js';
import { projectPlanningContract } from '../src/reconciliation/planning.js';

const fixtures = fileURLToPath(
  new URL('../../test/fixtures/openapi/', import.meta.url),
);
const capturedAt = '2026-10-25T10:00:00.000Z';
const noNetwork: TextFetcher = async (url) => ({
  ok: false,
  status: 0,
  finalUrl: url,
  error: 'network disabled in tests',
});

// The same operation as documented prose; it disagrees with the specification on the sort values.
const page = {
  url: 'https://docs.example.test/items',
  contentType: 'text/html',
  html: `<main><h1>List items</h1><h2>Request</h2>
    <pre>GET https://eu.api.example.test/v1/items?limit=10&amp;sort=name</pre>
    <table><tr><th>Parameter</th><th>Type</th><th>Allowed values</th></tr>
      <tr><td>limit</td><td>integer</td><td></td></tr>
      <tr><td>sort</td><td>string</td><td><code>name</code>, <code>created</code>, <code>updated</code></td></tr></table>
    <h2>Response</h2><ul><li><code>items</code><code>array</code></li><li><code>next</code><code>string</code></li></ul></main>`,
};

async function sources() {
  const registry = createDefaultProviderRegistry();
  const html = await registry.extract(
    htmlDocumentationSource(page),
    capturedAt,
  );
  const spec = await extractSpecification(
    {
      location: path.join(fixtures, 'catalog-3.0.yaml'),
      locator: 'catalog-3.0.yaml',
    },
    registry,
    noNetwork,
    capturedAt,
  );
  return { html, spec };
}

test('HTML and OpenAPI describe the same operation identity and parameter types', async () => {
  const { html, spec } = await sources();
  const htmlOperation = html.operationCandidates[0];
  const specOperation = spec.operationCandidates.find(
    (candidate) => candidate.id === htmlOperation.id,
  );
  assert.equal(htmlOperation.id, 'operation:get:/v1/items');
  assert.ok(
    specOperation,
    'the specification yields the same normalized identity',
  );
  const type = (contract: typeof htmlOperation.contract, name: string) =>
    contract.parameters?.find((parameter) => parameter.name === name)?.type;
  assert.equal(
    type(htmlOperation.contract, 'limit'),
    type(specOperation.contract, 'limit'),
  );
  assert.equal(
    type(htmlOperation.contract, 'sort'),
    type(specOperation.contract, 'sort'),
  );
});

test('source-specific evidence stays distinguishable and disagreements are conflicts, not merges', async () => {
  const { html, spec } = await sources();
  const evidence = [...html.evidence, ...spec.evidence];
  const groups = buildClaimGroups(evidence);
  const typeGroup = groups.find(
    (group) =>
      group.subject.id === 'operation:get:/v1/items#parameter:query:limit:type',
  );
  assert.equal(typeGroup?.status, 'agreement');
  assert.deepEqual(
    new Set(
      typeGroup?.evidenceIds.map(
        (id) => evidence.find((item) => item.id === id)?.source.sourceId,
      ),
    ),
    new Set([html.source.id, spec.source.id]),
  );

  const conflicts = findSourceConflicts(groups);
  const sortConflict = conflicts.find(
    (conflict) =>
      conflict.subjectId ===
      'operation:get:/v1/items#parameter:query:sort:enum',
  );
  assert.ok(sortConflict, 'differing enum values are a reported conflict');
  assert.equal(sortConflict.values.length, 2);

  // Merging candidates keeps one operation; the conflicting enum is withheld from the planning contract.
  const merged = mergeDuplicateCandidates([
    ...html.operationCandidates,
    ...spec.operationCandidates.filter(
      (candidate) => candidate.id === 'operation:get:/v1/items',
    ),
  ]);
  assert.equal(merged.candidates.length, 1);
  const planning = projectPlanningContract(
    merged.candidates[0],
    groups,
    undefined,
    evidence,
  );
  assert.equal(
    planning.contract.parameters.find((parameter) => parameter.name === 'sort')
      ?.enum,
    undefined,
  );
  assert.ok(
    planning.unresolvedClaimGroupIds.includes(
      groups.find((group) => group.subject.id === sortConflict.subjectId)?.id ??
        '',
    ),
  );
  assert.equal(
    planning.contract.parameters.find((parameter) => parameter.name === 'limit')
      ?.type,
    'integer',
  );
});
