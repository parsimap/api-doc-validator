import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../src/config.js';
import { ConfigurationError } from '../src/configuration/model.js';
import { manualContractProvider } from '../src/sources/providers/manual-contract.js';
import { semanticHtmlAdapter } from '../src/sources/documentation-adapters/semantic-html.js';
import { associateManualContracts } from '../src/evidence/manual-contracts.js';
import { EvidenceLedger } from '../src/evidence/ledger.js';
import {
  buildClaimGroups,
  findSourceConflicts,
} from '../src/evidence/claim-groups.js';
import type { ManualContractDocument } from '../src/contracts/manual-contract.js';

const capturedAt = '2026-01-01T00:00:00.000Z';

const document: ManualContractDocument = {
  schemaVersion: '1.0.0',
  operations: [
    {
      documentationUrl: 'https://docs.example.test/item',
      endpoint: { method: 'GET', path: '/item' },
      parameters: [
        { name: 'limit', location: 'query', type: 'string', required: true },
        {
          name: 'verbose',
          location: 'query',
          type: 'boolean',
          enum: [true, false],
        },
      ],
      responseFields: [{ path: 'items[].id', type: 'integer', required: true }],
      completeness: { responses: 'complete' },
    },
    {
      documentationUrl: 'https://docs.example.test/mystery',
      service: 'Mystery',
      endpoint: { method: 'POST', path: '/mystery' },
      parameters: [
        { name: 'q', location: 'query', type: 'string', minimum: 1 },
      ],
    },
    { endpoint: { method: 'GET', path: '/standalone' } },
    {
      documentationUrl: 'https://docs.example.test/elsewhere',
      endpoint: { method: 'GET', path: '/elsewhere' },
    },
    { endpoint: { method: 'GET', path: '/standalone' } },
  ],
};

async function manualResult(source = { id: 'manual-fragment' }) {
  return manualContractProvider.extract(
    {
      kind: 'manual/contract',
      manualContract: {
        locator: './contracts/fragment.json',
        revision: 'a'.repeat(64),
        document,
      },
      configuredSource: source,
    },
    { capturedAt },
  );
}

test('explicit contract files contribute declared evidence under their own source identity', async () => {
  const result = await manualResult();
  assert.equal(result.source.kind, 'manual/contract');
  assert.equal(result.source.provider.name, 'manual-contract');
  assert.deepEqual(result.source.lineage, [
    { relation: 'member-of', sourceId: 'manual-fragment' },
  ]);
  assert.deepEqual(
    result.operationCandidates.map((candidate) => candidate.id),
    [
      'operation:get:/item',
      'operation:post:/mystery',
      'operation:get:/standalone',
      'operation:get:/elsewhere',
    ],
  );
  assert.ok(
    result.diagnostics.some(
      (diagnostic) => diagnostic.code === 'DUPLICATE_MANUAL_CONTRACT_OPERATION',
    ),
  );
  assert.ok(
    result.evidence.every(
      (item) =>
        item.modality === 'declared' &&
        item.provenance.provider === 'manual-contract' &&
        item.source.sourceId === result.source.id,
    ),
  );

  const verbose = result.evidence.find(
    (item) =>
      item.subject.id === 'operation:get:/item#parameter:query:verbose:enum',
  );
  assert.deepEqual(verbose?.value, [true, false]);
  assert.equal(verbose?.source.pointer, 'operations/0/parameters/1/enum');
  const minimum = result.evidence.find(
    (item) =>
      item.subject.id === 'operation:post:/mystery#parameter:query:q:minimum',
  );
  assert.equal(minimum?.source.pointer, 'operations/1/parameters/0/minimum');
  const field = result.evidence.find(
    (item) =>
      item.subject.id === 'operation:get:/item#response-field:items[].id:type',
  );
  assert.equal(field?.source.pointer, 'operations/0/responseFields/0/type');

  const item = result.operationCandidates[0].contract;
  assert.equal(
    (item.sourceCompleteness as Record<string, { status: string }>).responses
      .status,
    'complete',
  );
  assert.equal(
    (item.sourceCompleteness as Record<string, { status: string }>).parameters
      .status,
    'partial',
  );
});

test('explicit contracts attach to, rescue, or stand beside documentation pages without silent overwrites', async () => {
  const itemPage = await semanticHtmlAdapter.extract(
    {
      url: 'https://docs.example.test/item',
      html: `<main><h1>Item</h1><pre>GET https://api.example.test/item?limit=1</pre>
      <table><tr><th>Parameter</th><th>Type</th></tr><tr><td>limit</td><td>integer</td></tr></table></main>`,
    },
    { capturedAt, provider: { name: 'html-documentation', version: '1.0.0' } },
  );
  const mysteryPage = await semanticHtmlAdapter.extract(
    {
      url: 'https://docs.example.test/mystery',
      html: '<main><h1>Mystery</h1><p>Call it.</p></main>',
    },
    { capturedAt, provider: { name: 'html-documentation', version: '1.0.0' } },
  );
  const manual = await manualResult();

  const association = associateManualContracts(
    itemPage.operationCandidates,
    [itemPage, mysteryPage],
    [manual],
  );
  const codes = Object.fromEntries(
    association.diagnostics.map((diagnostic) => [
      diagnostic.operationId,
      diagnostic.code,
    ]),
  );
  assert.deepEqual(codes, {
    'operation:get:/item': 'MANUAL_CONTRACT_ATTACHED',
    'operation:post:/mystery': 'MANUAL_CONTRACT_RESCUED_PAGE',
    'operation:get:/standalone': 'MANUAL_CONTRACT_STANDALONE',
    'operation:get:/elsewhere': 'MANUAL_CONTRACT_PAGE_NOT_FETCHED',
  });
  assert.deepEqual(
    [...association.rescuedLocators],
    ['https://docs.example.test/mystery'],
  );

  const item = association.candidates.find(
    (candidate) => candidate.id === 'operation:get:/item',
  );
  // The page's own limit claim stays; the contract adds what the page lacks.
  assert.equal(
    item?.contract.parameters.find((parameter) => parameter.name === 'limit')
      ?.type,
    'integer',
  );
  assert.ok(
    item?.contract.parameters.some((parameter) => parameter.name === 'verbose'),
  );
  assert.equal(
    item?.contract.documentationUrl,
    'https://docs.example.test/item',
  );
  for (const id of manual.operationCandidates[0].sourceEvidenceIds)
    assert.ok(item?.sourceEvidenceIds.includes(id));

  const ledger = new EvidenceLedger();
  ledger.addProviderResult(itemPage);
  ledger.addProviderResult(manual);
  const conflicts = findSourceConflicts(
    buildClaimGroups(ledger.snapshot().evidence),
  );
  const limitType = conflicts.find(
    (conflict) =>
      conflict.subjectId === 'operation:get:/item#parameter:query:limit:type',
  );
  assert.deepEqual(
    limitType?.values.map((value) => value.value),
    ['integer', 'string'],
  );
});

test('schema-incompatible contract files are rejected with configuration, before acquisition', async (t) => {
  const dir = await fs.mkdtemp(
    path.join(os.tmpdir(), 'doc-validator-contract-'),
  );
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const contract = path.join(dir, 'contract.json');
  await fs.writeFile(
    contract,
    JSON.stringify({
      schemaVersion: '1.0.0',
      operations: [
        {
          endpoint: { method: 'FETCH', path: 'relative' },
          parameters: [{ name: 'x' }],
        },
      ],
    }),
  );
  const config = path.join(dir, 'config.json');
  await fs.writeFile(
    config,
    JSON.stringify({
      dryRun: true,
      sources: [
        { id: 'fragment', kind: 'manual/contract', location: contract },
      ],
    }),
  );
  await assert.rejects(
    loadConfig(config, { envFile: path.join(dir, 'none.env') }),
    (error: unknown) => {
      assert.ok(error instanceof ConfigurationError);
      assert.ok(
        error.issues.every((issue) => issue.path === 'sources.0.location'),
      );
      const text = error.issues.map((issue) => issue.message).join('\n');
      assert.match(text, /operations\/0\/endpoint\/method/);
      assert.match(text, /operations\/0\/endpoint\/path/);
      assert.match(
        text,
        /operations\/0\/parameters\/0 must have required property 'location'/,
      );
      return true;
    },
  );

  await fs.writeFile(contract, JSON.stringify(document));
  const loaded = await loadConfig(config, {
    envFile: path.join(dir, 'none.env'),
  });
  assert.deepEqual(
    loaded.sources.map((source) => [source.id, source.kind, source.provider]),
    [['fragment', 'manual/contract', 'manual-contract']],
  );
  assert.equal(loaded.docsRoot, null);
});
