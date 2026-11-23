import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createDefaultProviderRegistry,
  htmlDocumentationSource,
  postmanCollectionSource,
} from '../src/sources/default-registry.js';
import { manualContractProvider } from '../src/sources/providers/manual-contract.js';
import { EvidenceLedger } from '../src/evidence/ledger.js';
import {
  buildClaimGroups,
  type ClaimGroup,
} from '../src/evidence/claim-groups.js';
import type { ExtractionResult } from '../src/evidence/model.js';
import {
  exactAgreementPolicy,
  executionContract,
  projectPlanningContract,
  type ReconciliationResolution,
} from '../src/reconciliation/planning.js';
import {
  LOCATED_CLAIM_SETTLES_UNKNOWN_LOCATION,
  settleUnknownLocation,
} from '../src/contracts/located-settlement.js';

const capturedAt = '2026-10-24T10:00:00.000Z';

// One table shared by GET and POST; only GET's example shows where id goes.
const sharedPage = `<main><h1>Items</h1>
  <section class="op"><h2>GET</h2><pre>GET https://api.example.test/items?id=1</pre></section>
  <section class="op"><h2>POST</h2><pre>curl -X POST https://api.example.test/items -H 'Content-Type: application/json' -d '{"id":"a"}'</pre></section>
  <h2>Required parameters</h2>
  <table><tr><th>Name</th><th>Type</th><th>Required</th></tr><tr><td>id</td><td>string</td><td>yes</td></tr></table>
  <h2>Response fields</h2>
  <table><tr><th>Name</th><th>Type</th></tr><tr><td>ok</td><td>boolean</td></tr></table></main>`;

async function page() {
  return createDefaultProviderRegistry().extract(
    htmlDocumentationSource({
      url: 'https://docs.example.test/items',
      contentType: 'text/html',
      html: sharedPage,
    }),
    capturedAt,
  );
}

async function collection(location: 'query' | 'header', example = 'a') {
  return createDefaultProviderRegistry().extract(
    postmanCollectionSource(
      {
        name: 'Items',
        requests: [
          {
            method: 'POST',
            path: '/items',
            rawUrl: 'https://api.example.test/items',
            parameters: [{ name: 'id', location, example }],
          },
        ],
      },
      [{ method: 'POST', path: '/items' }],
    ),
    capturedAt,
  );
}

async function contractFile(location: 'query' | 'body') {
  return manualContractProvider.extract(
    {
      kind: 'manual/contract',
      manualContract: {
        locator: './contracts/items.json',
        revision: 'b'.repeat(64),
        document: {
          schemaVersion: '1.0.0',
          operations: [
            {
              endpoint: { method: 'POST', path: '/items' },
              parameters: [{ name: 'id', location, type: 'string' }],
            },
          ],
        },
      },
      configuredSource: { id: 'contracts' },
    },
    { capturedAt },
  );
}

/** Plans the page's POST /items with every given result in one ledger. */
async function planPost(...others: ExtractionResult[]) {
  const documentation = await page();
  const ledger = new EvidenceLedger();
  for (const result of [documentation, ...others])
    ledger.addProviderResult(result);
  const evidence = ledger.snapshot().evidence;
  const post = documentation.operationCandidates.find(
    (entry) => entry.id === 'operation:post:/items',
  );
  assert.ok(post);
  const groups = buildClaimGroups(evidence);
  const planning = projectPlanningContract(
    post,
    groups,
    [exactAgreementPolicy],
    evidence,
  );
  const unknownGroup = groups.find(
    (group) =>
      group.subject.id ===
      'operation:post:/items#parameter:unknown:id:location',
  );
  assert.ok(unknownGroup);
  return {
    planning,
    location: executionContract(post.contract, planning).parameters?.[0]
      ?.location,
    unknownBasis: planning.reconciliationBasis.find(
      (entry) => entry.claimGroupId === unknownGroup.id,
    ),
    evidence,
  };
}

test('a single located claim from a collection settles a location the page leaves unknown', async () => {
  const postman = await collection('query');
  const { planning, location, unknownBasis } = await planPost(postman);

  assert.equal(planning.executable, true);
  assert.equal(location, 'query');
  assert.deepEqual(
    planning.contract.parameters.map((parameter) => [
      parameter.name,
      parameter.location,
      parameter.type,
      parameter.required,
      parameter.example,
    ]),
    // The page's type and requirement stay; the collection adds its example.
    [['id', 'query', 'string', true, 'a']],
  );
  assert.equal(unknownBasis?.ruleId, LOCATED_CLAIM_SETTLES_UNKNOWN_LOCATION);
  assert.equal(unknownBasis?.status, 'selected');
  assert.equal(unknownBasis?.selectedValue, 'query');
  // The basis names the collection evidence that settled the location.
  const settling = postman.evidence.find(
    (item) =>
      item.subject.id === 'operation:post:/items#parameter:query:id:location',
  );
  assert.ok(settling && unknownBasis?.evidenceIds.includes(settling.id));
  assert.match(unknownBasis?.reason ?? '', /no source states another location/);
});

test('an explicit contract file settles the location the same way', async () => {
  const { planning, location, unknownBasis } = await planPost(
    await contractFile('body'),
  );
  assert.equal(planning.executable, true);
  assert.equal(location, 'body');
  assert.equal(unknownBasis?.ruleId, LOCATED_CLAIM_SETTLES_UNKNOWN_LOCATION);
});

test('located claims that disagree leave the location unknown and planning withholds it', async () => {
  const { planning, location, unknownBasis } = await planPost(
    await collection('query'),
    await contractFile('body'),
  );
  assert.equal(planning.executable, false);
  assert.equal(location, 'unknown');
  assert.equal(unknownBasis?.status, 'unresolved');
  assert.match(
    unknownBasis?.reason ?? '',
    /do not agree on where id goes \(body, query\)/,
  );
});

test('a located fact that contradicts the page keeps its own group unresolved', async () => {
  const contract = await contractFile('query');
  // The contract file says id is an integer; the page says string.
  const integer = {
    ...contract,
    evidence: contract.evidence.map((item) =>
      item.subject.property === 'type' ? { ...item, value: 'integer' } : item,
    ),
  };
  const { planning, location } = await planPost(integer);
  assert.equal(location, 'query');
  assert.equal(planning.contract.parameters[0].type, 'string');
  assert.equal(planning.executable, false);
});

test('an unresolved located group settles nothing', () => {
  const group = (id: string, location: string): ClaimGroup =>
    ({
      schemaVersion: '1.0.0',
      id,
      subject: {
        id: `operation:post:/items#parameter:${location}:id:location`,
        kind: 'operation-parameter',
        operationId: 'operation:post:/items',
        path: [location, 'id'],
        property: 'location',
      },
      status: 'conflict',
      evidenceIds: [],
      values: [],
      modalities: [],
    }) as unknown as ClaimGroup;
  const groups = new Map([['g-query', group('g-query', 'query')]]);
  const unresolved: ReconciliationResolution = {
    ruleId: 'core:exact-agreement',
    claimGroupId: 'g-query',
    status: 'unresolved',
    evidenceIds: [],
    reason: 'Evidence is conflicting.',
  };
  assert.equal(
    settleUnknownLocation(
      'operation:post:/items',
      'id',
      groups,
      [unresolved],
      undefined,
    ).kind,
    'disputed',
  );
  // Another operation's or another name's claims are never consulted.
  assert.equal(
    settleUnknownLocation(
      'operation:get:/items',
      'id',
      groups,
      [unresolved],
      undefined,
    ).kind,
    'none',
  );
  assert.equal(
    settleUnknownLocation(
      'operation:post:/items',
      'other',
      groups,
      [unresolved],
      undefined,
    ).kind,
    'none',
  );
});

test('a parameter whose location the page states is never re-settled', async () => {
  const documentation = await page();
  const postman = await collection('header');
  const ledger = new EvidenceLedger();
  ledger.addProviderResult(documentation);
  ledger.addProviderResult(postman);
  const evidence = ledger.snapshot().evidence;
  const get = documentation.operationCandidates.find(
    (entry) => entry.id === 'operation:get:/items',
  );
  assert.ok(get);
  const planning = projectPlanningContract(
    get,
    buildClaimGroups(evidence),
    [exactAgreementPolicy],
    evidence,
  );
  assert.equal(planning.contract.parameters[0].location, 'query');
  assert.ok(
    planning.reconciliationBasis.every(
      (entry) => entry.ruleId !== LOCATED_CLAIM_SETTLES_UNKNOWN_LOCATION,
    ),
  );
});
