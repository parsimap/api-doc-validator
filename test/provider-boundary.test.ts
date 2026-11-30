import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createDefaultProviderRegistry,
  htmlDocumentationSource,
  postmanCollectionSource,
} from '../src/sources/default-registry.js';
import { requestMatchesEndpoint } from '../src/documented-requests.js';
import { DeterministicHandlerRegistry } from '../src/sources/registry.js';
import { EvidenceLedger } from '../src/evidence/ledger.js';
import { buildClaimGroups } from '../src/evidence/claim-groups.js';
import {
  exactAgreementPolicy,
  executionContract,
  projectPlanningContract,
} from '../src/reconciliation/planning.js';
import { uncoveredIdentityCandidates } from '../src/run/uncovered-identities.js';

interface TestHandler {
  name: string;
  canHandle(input: string): boolean | { score: number; reason: string };
}

test('selects an explicitly named handler and records the reason', () => {
  const registry = new DeterministicHandlerRegistry<string, TestHandler>()
    .register({ name: 'fallback', canHandle: () => true }, 'fallback')
    .register({ name: 'custom', canHandle: () => true }, 'registered');
  const selected = registry.select('input', 'fallback', 'adapter');
  assert.equal(selected.handler?.name, 'fallback');
  assert.equal(selected.diagnostic.code, 'HANDLER_SELECTED');
  assert.equal(selected.diagnostic.details?.reason, 'explicit user selection');
});

test('reports equal-precedence handlers as ambiguous instead of selecting by registration order', () => {
  const registry = new DeterministicHandlerRegistry<string, TestHandler>()
    .register(
      { name: 'first', canHandle: () => ({ score: 1, reason: 'same' }) },
      'registered',
    )
    .register(
      { name: 'second', canHandle: () => ({ score: 1, reason: 'same' }) },
      'registered',
    );
  const selected = registry.select('input', undefined, 'adapter');
  assert.equal(selected.handler, undefined);
  assert.equal(selected.diagnostic.code, 'AMBIGUOUS_HANDLER');
});

test('documentation content cannot select or load a provider', async () => {
  const result = await createDefaultProviderRegistry().extract(
    htmlDocumentationSource({
      url: 'https://docs.example.test/items',
      contentType: 'text/html',
      html: `<main data-provider="remote/plugin"><h1>Items</h1>
      <script type="application/json">{"selectedProvider":"remote/plugin"}</script>
      <pre>GET https://api.example.test/items</pre>
      <h2>Response Structure</h2><ul><li><code>items</code><code>array</code></li></ul>
    </main>`,
    }),
    '2026-10-24T10:00:00.000Z',
  );

  const selected = result.diagnostics.find(
    (entry) =>
      entry.code === 'HANDLER_SELECTED' &&
      entry.details?.handlerKind === 'evidence provider',
  );
  assert.equal(selected?.details?.handler, 'html-documentation');
  assert.equal(result.source.provider.name, 'html-documentation');
  assert.ok(!JSON.stringify(result).includes('remote/plugin'));
});

test('wraps the legacy semantic extractor in a versioned provider result', async () => {
  const registry = createDefaultProviderRegistry();
  const page = {
    url: 'https://docs.example.test/items',
    contentType: 'text/html',
    html: `<main><h1>Items</h1><h2>Request</h2>
      <code>GET https://api.example.test/items?limit=2</code>
      <h3>Optional Parameters</h3><ul><li><code>limit</code><code>integer</code></li></ul>
      <h2>Response Structure</h2><ul><li><code>items</code><code>array</code></li></ul>
      <p>This documentation describes the item listing endpoint and its bounded response.</p></main>`,
  };
  const first = await registry.extract(
    htmlDocumentationSource(page),
    '2026-10-24T10:00:00.000Z',
  );
  const second = await registry.extract(
    htmlDocumentationSource(page),
    '2026-10-24T11:00:00.000Z',
  );

  assert.equal(first.source.schemaVersion, '1.2.0');
  assert.equal(first.source.kind, 'documentation/html');
  assert.equal(first.operationCandidates.length, 1);
  assert.equal(first.operationCandidates[0].contract.endpoint?.path, '/items');
  assert.ok(
    first.evidence.some(
      (entry) => entry.subject.property === 'method' && entry.value === 'GET',
    ),
  );
  assert.ok(
    first.diagnostics.filter((entry) => entry.code === 'HANDLER_SELECTED')
      .length === 2,
  );
  assert.equal(first.source.id, second.source.id);
  assert.deepEqual(
    first.evidence.map((entry) => entry.id),
    second.evidence.map((entry) => entry.id),
  );
});

test('returns a structured unavailable result when no endpoint can be identified', async () => {
  const result = await createDefaultProviderRegistry().extract(
    htmlDocumentationSource({
      url: 'https://docs.example.test/about',
      html: '<main><h1>About this API</h1><p>General documentation without an operation.</p></main>',
    }),
    '2026-10-24T10:00:00.000Z',
  );

  assert.equal(result.completeness, 'unavailable');
  assert.deepEqual(result.operationCandidates, []);
  assert.ok(
    result.diagnostics.some((entry) => entry.code === 'NO_ENDPOINT_IDENTITY'),
  );
});

test('reports unsupported extraction structures without retaining their payloads', async () => {
  const result = await createDefaultProviderRegistry().extract(
    htmlDocumentationSource({
      url: 'https://docs.example.test/items',
      contentType: 'text/html',
      html: `<main><h1>Items</h1><p><code>GET /items</code></p>
      <h2>Request example</h2><pre><code>curl --request GET</code></pre>
      <h2>Request parameters</h2><table><tr><th>Argument label</th><th>Data type</th></tr><tr><td>limit</td><td>integer</td></tr></table>
      <h2>Response Structure</h2><p>Fields are described in an unsupported visual diagram.</p>
      <p>This endpoint returns an item collection with optional pagination and filtering controls.</p></main>`,
    }),
    '2026-10-24T10:00:00.000Z',
  );

  assert.ok(
    result.diagnostics.some(
      (entry) => entry.code === 'REQUEST_EXAMPLE_UNPARSED',
    ),
  );
  assert.ok(
    result.diagnostics.some(
      (entry) => entry.code === 'UNSUPPORTED_PARAMETER_TABLE_HEADERS',
    ),
  );
  assert.ok(
    result.diagnostics.some(
      (entry) => entry.code === 'RESPONSE_HIERARCHY_UNAVAILABLE',
    ),
  );
  assert.ok(!JSON.stringify(result.diagnostics).includes('curl --request GET'));
  assert.ok(!JSON.stringify(result.diagnostics).includes('Argument label'));
});

test('reports multiple endpoint identities instead of silently hiding selection', async () => {
  const result = await createDefaultProviderRegistry().extract(
    htmlDocumentationSource({
      url: 'https://docs.example.test/operations',
      contentType: 'text/html',
      html: `<main><h1>Operations</h1><p><code>GET /items</code></p>
      <h2>Request examples</h2>
      <pre><code>GET https://api.example.test/items</code></pre>
      <pre><code>GET https://api.example.test/teams</code></pre>
      <h2>Response Structure</h2><ul><li><code>items</code><code>array</code></li></ul></main>`,
    }),
    '2026-10-24T10:00:00.000Z',
  );

  const diagnostic = result.diagnostics.find(
    (entry) => entry.code === 'MULTIPLE_ENDPOINT_CANDIDATES',
  );
  assert.equal(diagnostic?.details?.candidateCount, 2);
  assert.equal(diagnostic?.operationId, 'operation:get:/items');
});

test('excludes parsed examples that belong to another operation', async () => {
  const result = await createDefaultProviderRegistry().extract(
    htmlDocumentationSource({
      url: 'https://docs.example.test/users',
      contentType: 'text/html',
      html: `<main><h1>Users</h1><p><code>GET https://api.example.test/users/{id}</code></p>
      <h2>Request examples</h2>
      <pre><code>GET https://api.example.test/users/123</code></pre>
      <pre><code>POST https://api.example.test/users/123</code></pre>
      <pre><code>GET https://api.example.test/teams/123</code></pre>
      <h2>Response Structure</h2><ul><li><code>id</code><code>integer</code></li></ul></main>`,
    }),
    '2026-10-24T10:00:00.000Z',
  );

  const candidate = result.operationCandidates[0];
  assert.equal(candidate.id, 'operation:get:/users/{id}');
  assert.deepEqual(
    candidate.contract.sampleRequests?.map((request) => [
      request.method,
      request.url,
    ]),
    [['GET', 'https://api.example.test/users/123']],
  );
  const diagnostic = result.diagnostics.find(
    (entry) => entry.code === 'REQUEST_EXAMPLE_OPERATION_MISMATCH',
  );
  assert.equal(diagnostic?.details?.count, 1);
  // The POST example documents the same endpoint with another method, so it is an operation of this
  // page. The teams example may only refer to an operation documented elsewhere: it still identifies
  // that operation, as evidence without a candidate.
  assert.deepEqual(
    result.operationCandidates.map((entry) => entry.id),
    ['operation:get:/users/{id}', 'operation:post:/users/{id}'],
  );
  assert.deepEqual(
    result.operationCandidates[1].contract.sampleRequests?.map((request) => [
      request.method,
      request.url,
    ]),
    [['POST', 'https://api.example.test/users/123']],
  );
  const identities = result.evidence
    .filter(
      (item) =>
        item.subject.kind === 'operation' &&
        item.subject.property === 'path' &&
        !item.subject.operationId?.includes('/users/'),
    )
    .map((item) => [item.subject.operationId, item.value, item.source.pointer]);
  assert.deepEqual(identities, [
    ['operation:get:/teams/123', '/teams/123', 'code:2'],
  ]);
});

function sharedContractPage(getExample: string): string {
  return `<main><h1>Items</h1>
      <section class="op"><h2>GET</h2><pre>${getExample}</pre></section>
      <section class="op"><h2>POST</h2><pre>curl -X POST https://api.example.test/items -H 'Content-Type: application/json' -d '{"id":"a"}'</pre></section>
      <h2>Required parameters</h2>
      <table><tr><th>Name</th><th>Type</th><th>Required</th></tr><tr><td>id</td><td>string</td><td>yes</td></tr></table>
      <h2>Response fields</h2>
      <table><tr><th>Name</th><th>Type</th></tr><tr><td>ok</td><td>boolean</td></tr></table></main>`;
}

async function extractItemsPage(
  html: string,
  htmlSettings?: { endpointSelector: string },
) {
  return createDefaultProviderRegistry().extract(
    {
      ...htmlDocumentationSource({
        url: 'https://docs.example.test/items',
        contentType: 'text/html',
        html,
      }),
      ...(htmlSettings ? { htmlSettings } : {}),
    },
    '2026-10-24T10:00:00.000Z',
  );
}

function locationEvidence(
  result: Awaited<ReturnType<typeof extractItemsPage>>,
  operation: string,
) {
  return result.evidence
    .filter(
      (item) =>
        item.subject.operationId === operation &&
        item.subject.kind === 'operation-parameter' &&
        item.subject.property === 'location',
    )
    .map((item) => [item.subject.id, item.state, item.value]);
}

test('a page that documents one endpoint with two methods yields both operations, sharing its sections', async () => {
  const result = await extractItemsPage(
    sharedContractPage('GET https://api.example.test/items'),
  );

  assert.deepEqual(
    result.operationCandidates.map((entry) => [
      entry.id,
      entry.contract.sampleRequests?.map((request) => request.method),
      entry.contract.parameters?.map((parameter) => parameter.name),
      entry.contract.documentedResponseFields?.map((field) => field.name),
    ]),
    [
      ['operation:get:/items', ['GET'], ['id'], ['ok']],
      ['operation:post:/items', ['POST'], ['id'], ['ok']],
    ],
  );
  // Every parameter and response-field fact is marked as coming from a shared section.
  const sectionFacts = result.evidence.filter((item) =>
    ['operation-parameter', 'operation-response-field'].includes(
      item.subject.kind,
    ),
  );
  assert.ok(sectionFacts.length > 0);
  assert.ok(
    sectionFacts.every(
      (item) => item.metadata?.['html:section-scope'] === 'shared',
    ),
  );
  // Neither example nor table says where id goes, so neither method gets the query default.
  for (const operation of ['operation:get:/items', 'operation:post:/items'])
    assert.deepEqual(locationEvidence(result, operation), [
      [`${operation}#parameter:unknown:id:location`, 'unresolved', undefined],
    ]);
  const codes = result.diagnostics.map((entry) => entry.code);
  assert.equal(codes.includes('MULTIPLE_ENDPOINT_CANDIDATES'), false);
  assert.equal(codes.includes('REQUEST_EXAMPLE_OPERATION_MISMATCH'), false);
  const shared = result.diagnostics.find(
    (entry) => entry.code === 'SHARED_PAGE_SECTIONS',
  );
  assert.deepEqual(shared?.details, {
    operationCount: 2,
    operationIds: ['operation:get:/items', 'operation:post:/items'],
    sharedParameterCount: 2,
    sharedResponseFieldCount: 2,
    unresolvedLocationCount: 2,
  });
});

test('a shared parameter table settles a location only for the method whose own example shows it', async () => {
  const result = await extractItemsPage(
    sharedContractPage('GET https://api.example.test/items?id=1'),
  );

  assert.deepEqual(locationEvidence(result, 'operation:get:/items'), [
    ['operation:get:/items#parameter:query:id:location', 'supports', 'query'],
  ]);
  // GET's query example says nothing about POST, which shows id in its body.
  assert.deepEqual(locationEvidence(result, 'operation:post:/items'), [
    [
      'operation:post:/items#parameter:unknown:id:location',
      'unresolved',
      undefined,
    ],
  ]);

  // Planning withholds the unresolved location, so no probe can send id in an assumed place.
  const ledger = new EvidenceLedger();
  ledger.addProviderResult(result);
  const groups = buildClaimGroups(ledger.snapshot().evidence);
  const post = result.operationCandidates.find(
    (entry) => entry.id === 'operation:post:/items',
  );
  assert.ok(post);
  const planning = projectPlanningContract(
    post,
    groups,
    [exactAgreementPolicy],
    ledger.snapshot().evidence,
  );
  assert.equal(planning.executable, false);
  assert.equal(
    executionContract(post.contract, planning).parameters?.[0]?.location,
    'unknown',
  );
});

test('endpoint blocks inherit the page sections outside every block, and block facts win', async () => {
  const result = await extractItemsPage(
    sharedContractPage('GET https://api.example.test/items?id=1'),
    { endpointSelector: '.op' },
  );

  const byId = new Map(
    result.operationCandidates.map((entry) => [entry.id, entry.contract]),
  );
  assert.deepEqual(
    [...byId.keys()],
    ['operation:get:/items', 'operation:post:/items'],
  );
  for (const contract of byId.values())
    assert.deepEqual(
      contract.documentedResponseFields?.map((field) => [
        field.name,
        field.evidence?.scope,
      ]),
      [['ok', 'shared']],
    );
  // GET's own block shows id only in its request example, so the shared table documents it and the
  // example settles its location, as a table parameter on a single page absorbs its example.
  assert.deepEqual(
    byId
      .get('operation:get:/items')
      ?.parameters?.map((parameter) => [
        parameter.name,
        parameter.location,
        parameter.required,
        parameter.example,
        parameter.evidence?.scope,
      ]),
    [['id', 'query', true, '1', 'shared']],
  );
  assert.deepEqual(
    byId
      .get('operation:post:/items')
      ?.parameters?.map((parameter) => [
        parameter.name,
        parameter.location,
        parameter.evidence?.scope,
      ]),
    [['id', undefined, 'shared']],
  );
});

test('a single endpoint block inherits the page sections with its usual location default', async () => {
  const result = await extractItemsPage(
    `<main><h1>Items</h1>
      <section class="op"><pre>GET https://api.example.test/items</pre></section>
      <h2>Required parameters</h2>
      <table><tr><th>Name</th><th>Type</th><th>Required</th></tr><tr><td>id</td><td>string</td><td>yes</td></tr></table></main>`,
    { endpointSelector: '.op' },
  );

  assert.deepEqual(
    result.operationCandidates.map((entry) =>
      entry.contract.parameters?.map((parameter) => [
        parameter.name,
        parameter.location,
        parameter.evidence?.scope,
      ]),
    ),
    [[['id', 'query', 'shared']]],
  );
});

test('a page that documents one operation keeps its sections as the operation own', async () => {
  const result = await extractItemsPage(`<main><h1>Items</h1>
      <pre>GET https://api.example.test/items</pre>
      <h2>Required parameters</h2>
      <table><tr><th>Name</th><th>Type</th><th>Required</th></tr><tr><td>id</td><td>string</td><td>yes</td></tr></table></main>`);

  assert.deepEqual(locationEvidence(result, 'operation:get:/items'), [
    ['operation:get:/items#parameter:query:id:location', 'supports', 'query'],
  ]);
  assert.equal(
    result.evidence.some((item) => item.metadata?.['html:section-scope']),
    false,
  );
  assert.equal(
    result.diagnostics.some((entry) => entry.code === 'SHARED_PAGE_SECTIONS'),
    false,
  );
});

test('excludes an absolute request whose extra path prefix is not declared', async () => {
  const result = await createDefaultProviderRegistry().extract(
    {
      ...htmlDocumentationSource({
        url: 'https://docs.example.test/users',
        contentType: 'text/html',
        html: `<main><h1>Users</h1><p><code>GET https://api.example.test/users/{id}</code></p>
        <h2>Request examples</h2>
        <pre><code>GET https://api.example.test/v1/orgs/acme/users/123</code></pre>
        <h2>Response Structure</h2><ul><li><code>id</code><code>integer</code></li></ul></main>`,
      }),
      apiBaseUrl: 'https://api.example.test/v1/',
    },
    '2026-10-24T10:00:00.000Z',
  );

  assert.deepEqual(result.operationCandidates[0]?.contract.sampleRequests, []);
  assert.equal(
    result.diagnostics.some(
      (entry) => entry.code === 'REQUEST_EXAMPLE_OPERATION_MISMATCH',
    ),
    true,
  );
});

test('keeps an HTML request example through the configured API base path on any runtime origin', async () => {
  for (const apiBaseUrl of [
    'https://api.example.test/v1/',
    'https://staging.example.test/v1/',
    'http://localhost:8080/v1/',
  ]) {
    const result = await createDefaultProviderRegistry().extract(
      {
        ...htmlDocumentationSource({
          url: 'https://docs.example.test/users',
          contentType: 'text/html',
          html: `<main><h1>Users</h1><p><code>GET https://api.example.test/users/{id}</code></p>
          <h2>Request examples</h2>
          <pre><code>GET https://api.example.test/v1/users/123</code></pre>
          <h2>Response Structure</h2><ul><li><code>id</code><code>integer</code></li></ul></main>`,
        }),
        apiBaseUrl,
      },
      '2026-10-24T10:00:00.000Z',
    );

    assert.deepEqual(
      result.operationCandidates[0]?.contract.sampleRequests?.map(
        (request) => request.url,
      ),
      ['https://api.example.test/v1/users/123'],
      apiBaseUrl,
    );
    assert.equal(
      result.diagnostics.some(
        (entry) => entry.code === 'REQUEST_EXAMPLE_OPERATION_MISMATCH',
      ),
      false,
      apiBaseUrl,
    );
  }
});

test('matches an absolute request through a declared same-origin server base path', () => {
  const endpoint = { method: 'GET', path: '/users/{id}' };

  assert.equal(
    requestMatchesEndpoint(
      { method: 'GET', url: 'https://api.example.test/v1/users/123' },
      endpoint,
      ['https://api.example.test/v1'],
    ),
    true,
  );
  assert.equal(
    requestMatchesEndpoint(
      { method: 'GET', url: 'https://other.example.test/v1/users/123' },
      endpoint,
      ['https://api.example.test/v1'],
    ),
    false,
  );
});

test('normalizes Express path parameters to the canonical operation identity', async () => {
  const result = await createDefaultProviderRegistry().extract(
    htmlDocumentationSource({
      url: 'https://docs.example.test/postcodes',
      contentType: 'text/html',
      html: `<main><h1>Postcode</h1><pre><code>GET https://api.example.test/postcodes/:postcode</code></pre>
      <h2>Response Structure</h2><ul><li><code>result</code><code>object</code></li></ul></main>`,
    }),
    '2026-10-24T10:00:00.000Z',
  );

  assert.equal(
    result.operationCandidates[0]?.id,
    'operation:get:/postcodes/{postcode}',
  );
});

test('extracts explicit operation containers as independent candidates from one source', async () => {
  const result = await createDefaultProviderRegistry().extract(
    htmlDocumentationSource({
      url: 'https://docs.example.test/items',
      contentType: 'text/html',
      html: `<main><h1>Items API</h1>
      <section data-method="GET" data-path="/items"><h2>List items</h2><h3>Response Structure</h3><ul><li><code>items</code><code>array</code></li></ul></section>
      <section data-method="POST" data-path="/items"><h2>Create item</h2><h3>Required Parameters</h3><ul><li><code>name</code><code>string</code></li></ul></section>
    </main>`,
    }),
    '2026-10-24T10:00:00.000Z',
  );

  assert.deepEqual(
    result.operationCandidates.map((candidate) => candidate.id),
    ['operation:get:/items', 'operation:post:/items'],
  );
  assert.equal(
    result.diagnostics.find(
      (entry) => entry.code === 'MULTIPLE_ENDPOINT_BLOCKS',
    )?.details?.operationCount,
    2,
  );
  assert.equal(
    new Set(
      result.operationCandidates.flatMap(
        (candidate) => candidate.sourceEvidenceIds,
      ),
    ).size,
    result.evidence.length,
  );
  for (const candidate of result.operationCandidates) {
    assert.ok(candidate.sourceEvidenceIds.length > 0);
    assert.ok(
      candidate.sourceEvidenceIds.every((id) =>
        result.evidence.some(
          (item) => item.id === id && item.subject.operationId === candidate.id,
        ),
      ),
    );
  }
});

test('keeps method-and-URL card identities when a shared shell script is not parseable', async () => {
  const result = await createDefaultProviderRegistry().extract(
    htmlDocumentationSource({
      url: 'https://api.example.test/docs/jobs',
      contentType: 'text/html',
      html: `<main><h1>Jobs</h1>
      <h2>Code samples</h2>
      <pre class="language-bash"><code>API_URL='https://api.example.test/jobs'
API_KEY='YOUR_API_KEY'
submit_job() {
  curl --request POST --data-binary "$1" "$API_URL?key=$API_KEY"
}
check_job() {
  curl --get --data-urlencode "key=$API_KEY" --data-urlencode "job_id=$1" "$API_URL"
}</code></pre>
      <section><header><div><span>POST</span><code>https://api.example.test/jobs?key={token}</code></div></header></section>
      <section><header><div><span>GET</span><code>https://api.example.test/jobs?key={token}&amp;job_id={job_id}</code></div></header></section>
      </main>`,
    }),
    '2026-11-23T08:00:00.000Z',
  );

  assert.deepEqual(result.operationCandidates, []);
  const listed = uncoveredIdentityCandidates(
    result.evidence,
    [result.source],
    result.operationCandidates,
  );
  assert.deepEqual(
    listed.map((candidate) => candidate.id),
    ['operation:get:/jobs', 'operation:post:/jobs'],
  );
  assert.ok(
    listed.every(
      (candidate) =>
        candidate.contract.planningBlock?.code ===
        'OPERATION_CONTRACT_UNAVAILABLE',
    ),
  );
  assert.deepEqual(
    result.diagnostics.find(
      (diagnostic) => diagnostic.code === 'METHOD_URL_CARDS',
    )?.details,
    { operationCount: 2 },
  );
  assert.deepEqual(
    result.diagnostics.find(
      (diagnostic) => diagnostic.code === 'REQUEST_EXAMPLE_UNPARSED',
    )?.details?.commandHints,
    [
      { codeBlockIndex: 0, command: 'submit_job' },
      { codeBlockIndex: 0, command: 'check_job' },
    ],
  );
});

test('normalizes Postman collections through the provider boundary without creating operations', async () => {
  const result = await createDefaultProviderRegistry().extract(
    postmanCollectionSource({
      name: 'Supporting examples',
      source: {
        locator: 'fixtures/supporting.postman.json',
        revision: { kind: 'sha256', value: 'a'.repeat(64) },
      },
      requests: [
        {
          method: 'GET',
          path: '/items',
          rawUrl: 'https://api.example.test/items?limit=2&key=secret',
          parameters: [
            {
              name: 'limit',
              location: 'query',
              example: '2',
              allowedValues: ['1', '2'],
            },
            { name: 'key', location: 'query', example: 'secret' },
          ],
        },
      ],
    }),
    '2026-10-24T10:00:00.000Z',
  );

  assert.equal(result.source.kind, 'collection/postman');
  assert.equal(result.source.revision.value, 'a'.repeat(64));
  assert.deepEqual(result.operationCandidates, []);
  assert.ok(
    result.evidence.some(
      (item) =>
        item.subject.id === 'operation:get:/items#parameter:query:limit:enum',
    ),
  );
  assert.ok(
    result.evidence.some(
      (item) =>
        item.subject.id ===
          'operation:get:/items#parameter:query:key:example' &&
        item.value === '{{credential}}',
    ),
  );
  assert.ok(
    result.diagnostics.some(
      (diagnostic) => diagnostic.code === 'POSTMAN_COLLECTION_NORMALIZED',
    ),
  );
});

test('aligns concrete Postman paths with discovered template operation identities', async () => {
  const result = await createDefaultProviderRegistry().extract(
    postmanCollectionSource(
      {
        name: 'Concrete examples',
        requests: [
          {
            method: 'GET',
            path: '/assets/image/2/logo/dark',
            parameters: [{ name: 'kind', location: 'query', example: 'image' }],
          },
        ],
      },
      [{ method: 'GET', path: '/assets/{kind}/{version}/{name}/{variant}' }],
    ),
    '2026-10-24T10:00:00.000Z',
  );

  assert.ok(result.evidence.length > 0);
  assert.ok(
    result.evidence.every(
      (item) =>
        item.subject.operationId ===
        'operation:get:/assets/{kind}/{version}/{name}/{variant}',
    ),
  );
});

test('documentation and Postman credential placeholders agree without recording secrets, while other examples still conflict', async () => {
  const { buildClaimGroups, findSourceConflicts } =
    await import('../src/evidence/claim-groups.js');
  const registry = createDefaultProviderRegistry();
  const docs = await registry.extract(
    htmlDocumentationSource({
      url: 'https://docs.example.test/widgets',
      contentType: 'text/html',
      html: `<main><h1>Widgets</h1><pre>GET https://api.example.test/api/widgets?key=YOUR_API_KEY&amp;color=red</pre>
      <table><tr><th>Parameter</th><th>Type</th><th>Required</th></tr>
      <tr><td>key</td><td>string</td><td>yes</td></tr><tr><td>color</td><td>string</td><td>yes</td></tr></table></main>`,
    }),
    '2026-10-24T10:00:00.000Z',
  );
  for (const key of ['{{apiKey}}', 'real-secret-value-123']) {
    const postman = await registry.extract(
      postmanCollectionSource({
        name: 'Widgets',
        requests: [
          {
            method: 'GET',
            path: '/api/widgets',
            rawUrl: `https://api.example.test/api/widgets?key=${key}&color=blue`,
            parameters: [
              { name: 'key', location: 'query', example: key },
              { name: 'color', location: 'query', example: 'blue' },
            ],
          },
        ],
      }),
      '2026-10-24T10:00:00.000Z',
    );
    const evidence = [...docs.evidence, ...postman.evidence];
    assert.ok(!JSON.stringify(evidence).includes('real-secret-value-123'));
    const conflicts = findSourceConflicts(buildClaimGroups(evidence)).map(
      (conflict) => conflict.subjectId,
    );
    assert.ok(
      !conflicts.includes(
        'operation:get:/api/widgets#parameter:query:key:example',
      ),
      key,
    );
    assert.ok(
      conflicts.includes(
        'operation:get:/api/widgets#parameter:query:color:example',
      ),
      key,
    );
  }
});

// A layout structurally unlike the GET/POST sections above: one tab per method, each with its own
// request and response example, and the parameter table outside every tab (#149).
function tabbedPage(getTabTable = ''): string {
  return `<main><h1>Widgets</h1>
    <div role="tablist"><button role="tab">GET</button><button role="tab">DELETE</button></div>
    <div role="tabpanel">
      <pre>GET https://api.example.test/widgets?color=red</pre>${getTabTable}
      <h3>Response</h3><pre>{"items":[{"id":1}]}</pre>
    </div>
    <div role="tabpanel">
      <pre>DELETE https://api.example.test/widgets?color=red</pre>
      <h3>Response</h3><pre>{"deleted":1}</pre>
    </div>
    <h2>Parameters</h2>
    <table><tr><th>Name</th><th>Type</th><th>Required</th><th>Description</th></tr>
      <tr><td>color</td><td>string</td><td>yes</td><td>Widget color</td></tr></table></main>`;
}

for (const [layout, htmlSettings] of [
  ['without a selector', undefined],
  [
    'with tab panels as endpoint blocks',
    { endpointSelector: '[role=tabpanel]' },
  ],
] as const)
  test(`a tabbed page keeps each tab's examples with its operation and shares the table, ${layout}`, async () => {
    const result = await extractItemsPage(tabbedPage(), htmlSettings);
    const byId = new Map(
      result.operationCandidates.map((entry) => [entry.id, entry.contract]),
    );
    assert.deepEqual([...byId.keys()].sort(), [
      'operation:delete:/widgets',
      'operation:get:/widgets',
    ]);
    for (const [id, response] of [
      ['operation:get:/widgets', { items: [{ id: 1 }] }],
      ['operation:delete:/widgets', { deleted: 1 }],
    ] as const) {
      const contract = byId.get(id);
      // Only the tab's own request example, never the other tab's.
      assert.deepEqual(
        contract?.sampleRequests?.map((request) => [
          request.method,
          request.url,
        ]),
        [
          [
            id.split(':')[1].toUpperCase(),
            'https://api.example.test/widgets?color=red',
          ],
        ],
        id,
      );
      // Only the tab's own response example, never the other tab's.
      assert.deepEqual(
        contract?.sampleResponses?.map((sample) => sample.value),
        [response],
        id,
      );
      // The shared table documents the parameter; the tab's example settles where it goes.
      assert.deepEqual(
        contract?.parameters?.map((parameter) => [
          parameter.name,
          parameter.location,
          parameter.type,
          parameter.required,
          parameter.example,
          parameter.evidence?.scope,
        ]),
        [['color', 'query', 'string', true, 'red', 'shared']],
        id,
      );
      const required = result.evidence.find(
        (item) =>
          item.subject.operationId === id &&
          item.subject.id.endsWith('parameter:query:color:required'),
      );
      assert.equal(required?.value, true, id);
      assert.equal(required?.metadata?.['html:section-scope'], 'shared', id);
    }
    assert.ok(
      result.diagnostics.some(
        (diagnostic) => diagnostic.code === 'SHARED_PAGE_SECTIONS',
      ),
    );
  });

test("a tab's own parameter table still wins over the shared table", async () => {
  const result = await extractItemsPage(
    tabbedPage(
      '<h3>Parameters</h3><table><tr><th>Name</th><th>Type</th></tr><tr><td>color</td><td>integer</td></tr></table>',
    ),
    { endpointSelector: '[role=tabpanel]' },
  );
  const get = result.operationCandidates.find(
    (entry) => entry.id === 'operation:get:/widgets',
  );
  assert.deepEqual(
    get?.contract.parameters?.map((parameter) => [
      parameter.name,
      parameter.type,
      parameter.evidence?.scope,
    ]),
    [['color', 'integer', undefined]],
  );
});

test('a shared header and a tab query parameter with the same name stay separate', async () => {
  const html = tabbedPage()
    .replace(
      '<th>Type</th><th>Required</th>',
      '<th>Location</th><th>Type</th><th>Required</th>',
    )
    .replace(
      '<td>color</td><td>string</td>',
      '<td>color</td><td>header</td><td>string</td>',
    );
  for (const settings of [undefined, { endpointSelector: '[role=tabpanel]' }]) {
    const result = await extractItemsPage(html, settings);
    assert.equal(result.operationCandidates.length, 2);
    for (const { id, contract } of result.operationCandidates) {
      assert.deepEqual(
        contract.parameters
          ?.map(({ name, location, required, example }) => [
            name,
            location,
            required,
            example,
          ])
          .sort((left, right) =>
            String(left[1]).localeCompare(String(right[1])),
          ),
        [
          ['color', 'header', true, undefined],
          ['color', 'query', undefined, 'red'],
        ],
        id,
      );
    }
  }
});

test('request examples that are plain siblings keep the whole page shared', async () => {
  const result = await extractItemsPage(`<main><h1>Widgets</h1>
    <pre>GET https://api.example.test/widgets?color=red</pre>
    <pre>DELETE https://api.example.test/widgets?color=red</pre>
    <h3>Response</h3><pre>{"ok":true}</pre></main>`);
  for (const entry of result.operationCandidates)
    assert.deepEqual(
      entry.contract.sampleResponses?.map((sample) => sample.value),
      [{ ok: true }],
      entry.id,
    );
  assert.equal(result.operationCandidates.length, 2);
});
