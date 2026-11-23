import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  buildClaimGroups,
  findSourceConflicts,
} from '../src/evidence/claim-groups.js';
import { EvidenceLedger } from '../src/evidence/ledger.js';
import {
  writeCoreArtifacts,
  validateCoreArtifactReferences,
} from '../src/output/core-artifacts.js';
import { projectPlanningContract } from '../src/reconciliation/planning.js';
import { projectResolvedContract } from '../src/reconciliation/resolved.js';
import {
  createDefaultProviderRegistry,
  htmlDocumentationSource,
} from '../src/sources/default-registry.js';
import type { ValidatorConfig } from '../src/types.js';

async function extraction(
  html: string,
  url = 'https://docs.example.test/items',
) {
  return createDefaultProviderRegistry().extract(
    htmlDocumentationSource({ url, contentType: 'text/html', html }),
    '2026-10-24T10:00:00.000Z',
  );
}

function config(outputDir: string): ValidatorConfig & { outputDir: string } {
  return {
    outputDir,
    docsRoot: 'https://docs.example.test/',
    apiBaseUrl: 'https://api.example.test/',
    auth: { query: { key: 'runtime-secret' }, headers: {} },
  };
}

test('writes versioned core artifacts through the shared redaction boundary', async (t) => {
  const outputDir = await fs.mkdtemp(
    path.join(os.tmpdir(), 'doc-validator-core-artifacts-'),
  );
  t.after(() => fs.rm(outputDir, { recursive: true, force: true }));
  const result = await extraction(`<main><h1>Items</h1><h2>Request</h2>
    <code>GET https://api.example.test/items?key=runtime-secret&amp;limit=2</code>
    <h3>Required Parameters</h3><ul><li><code>key</code><code>string</code></li></ul>
    <h3>Optional Parameters</h3><ul><li><code>limit</code><code>integer</code></li></ul>
    <h2>Response Structure</h2><ul><li><code>items</code><code>array</code></li></ul></main>`);
  const ledger = new EvidenceLedger();
  ledger.addProviderResult(result);
  const snapshot = ledger.snapshot();
  const claimGroups = buildClaimGroups(snapshot.evidence);
  const sourceConflicts = findSourceConflicts(claimGroups);
  const planningContracts = result.operationCandidates.map((candidate) =>
    projectPlanningContract(candidate, claimGroups),
  );
  const resolvedContracts = result.operationCandidates.map((candidate) =>
    projectResolvedContract(candidate, claimGroups, snapshot.evidence),
  );
  const references = await writeCoreArtifacts({
    config: config(outputDir),
    ledger: snapshot,
    claimGroups,
    sourceConflicts,
    operationSetConflicts: [],
    planningContracts,
    resolvedContracts,
  });

  assert.deepEqual(references.planningContracts, [
    {
      operationId: 'operation:get:/items',
      artifact: 'endpoints/get-items/planning-contract.json',
      canonical: true,
    },
  ]);
  assert.deepEqual(references.resolvedContracts, [
    {
      operationId: 'operation:get:/items',
      artifact: 'endpoints/get-items/resolved-contract.json',
      canonical: true,
    },
  ]);
  assert.equal(
    references.schemas.sourceRegistry,
    'schemas/source-registry.schema.json',
  );
  for (const [file, version] of [
    ['sources.json', '1.0.0'],
    ['evidence-ledger.json', '1.0.0'],
    ['claim-groups.json', '1.0.0'],
    ['source-conflicts.json', '1.1.0'],
  ]) {
    const contents = await fs.readFile(
      path.join(outputDir, ...file.split('/')),
      'utf8',
    );
    assert.ok(!contents.includes('runtime-secret'));
    assert.equal(JSON.parse(contents).schemaVersion, version);
  }
  const planningText = await fs.readFile(
    path.join(outputDir, 'endpoints/get-items/planning-contract.json'),
    'utf8',
  );
  assert.ok(!planningText.includes('runtime-secret'));
  const planning = JSON.parse(planningText);
  assert.equal(planning.schemaVersion, '2.0.0');
  assert.equal(planning.contract.schemaVersion, '1.1.0');
  const resolved = JSON.parse(
    await fs.readFile(
      path.join(outputDir, 'endpoints/get-items/resolved-contract.json'),
      'utf8',
    ),
  );
  assert.equal(resolved.schemaVersion, '1.0.0');
  assert.equal(resolved.stage, 'resolved');
  const ledgerArtifact = JSON.parse(
    await fs.readFile(path.join(outputDir, 'evidence-ledger.json'), 'utf8'),
  );
  assert.ok(ledgerArtifact.evidence.length > 0);
  assert.ok(!('sources' in ledgerArtifact));
  for (const schemaPath of Object.values(references.schemas)) {
    const schema = JSON.parse(
      await fs.readFile(path.join(outputDir, ...schemaPath.split('/')), 'utf8'),
    );
    assert.equal(
      schema.$schema,
      'https://json-schema.org/draft/2020-12/schema',
    );
    assert.equal(schema.$id, schemaPath);
  }
});

test('preserves competing planning candidates instead of overwriting by source order', async (t) => {
  const outputDir = await fs.mkdtemp(
    path.join(os.tmpdir(), 'doc-validator-planning-candidates-'),
  );
  t.after(() => fs.rm(outputDir, { recursive: true, force: true }));
  const first = await extraction(
    '<main><h1>Items A</h1><pre>GET https://api.example.test/items?limit=1</pre></main>',
    'https://docs.example.test/items-a',
  );
  const second = await extraction(
    '<main><h1>Items B</h1><pre>GET https://api.example.test/items?limit=2</pre></main>',
    'https://docs.example.test/items-b',
  );
  const ledger = new EvidenceLedger();
  ledger.addProviderResult(first);
  ledger.addProviderResult(second);
  const snapshot = ledger.snapshot();
  const claimGroups = buildClaimGroups(snapshot.evidence);
  const planningContracts = [
    ...first.operationCandidates,
    ...second.operationCandidates,
  ].map((candidate) => projectPlanningContract(candidate, claimGroups));
  const references = await writeCoreArtifacts({
    config: config(outputDir),
    ledger: snapshot,
    claimGroups,
    sourceConflicts: findSourceConflicts(claimGroups),
    operationSetConflicts: [],
    planningContracts,
  });

  assert.equal(references.planningContracts.length, 2);
  assert.ok(
    references.planningContracts.every((reference) => !reference.canonical),
  );
  assert.equal(
    new Set(references.planningContracts.map((reference) => reference.artifact))
      .size,
    2,
  );
  for (const reference of references.planningContracts)
    await fs.access(path.join(outputDir, ...reference.artifact.split('/')));
});

test('rejects broken cross-artifact references before writing', async () => {
  const result = await extraction(
    '<main><h1>Items</h1><pre>GET https://api.example.test/items?limit=1</pre></main>',
  );
  const ledger = new EvidenceLedger();
  ledger.addProviderResult(result);
  const snapshot = ledger.snapshot();
  const claimGroups = buildClaimGroups(snapshot.evidence);
  const brokenGroups = structuredClone(claimGroups);
  brokenGroups[0].evidenceIds.push('evidence:missing');

  const issues = validateCoreArtifactReferences({
    ledger: snapshot,
    claimGroups: brokenGroups,
    sourceConflicts: [],
    operationSetConflicts: [],
    planningContracts: result.operationCandidates.map((candidate) =>
      projectPlanningContract(candidate, claimGroups),
    ),
  });
  assert.ok(issues.some((issue) => issue.reference === 'evidence:missing'));
});
