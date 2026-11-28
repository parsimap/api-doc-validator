import test from 'node:test';
import assert from 'node:assert/strict';
import { extractDocumentationPage } from '../src/extract.js';
import { semanticHtmlAdapter } from '../src/sources/documentation-adapters/semantic-html.js';
import type { HtmlExtractionSettings } from '../src/configuration/model.js';

const context = (htmlSettings?: HtmlExtractionSettings) => ({
  capturedAt: '2026-01-01T00:00:00.000Z',
  provider: { name: 'html-documentation', version: '1.0.0' },
  htmlSettings,
});

const layoutPage = `<html><head><title>Docs</title></head><body>
  <nav class="sidebar"><table><tr><th>Name</th><th>Type</th></tr><tr><td>nav_param</td><td>string</td></tr></table>
    <a href="https://nav.example.test/elsewhere">Elsewhere</a>
    <p>The status is NAVSTATUS when the sidebar loads.</p>
    <pre>GET https://api.example.test/sidebar?x=1</pre></nav>
  <div class="content"><article>
    <h1>Widgets</h1>
    <pre>GET https://api.example.test/widgets?limit=2</pre>
    <h2>Query</h2>
    <table><tr><th>Field</th><th>Data kind</th><th>Mandatory</th></tr>
      <tr><td>limit</td><td>integer</td><td>yes</td></tr></table>
    <h2>Response fields</h2>
    <table><tr><th>Field</th><th>Type</th><th>Description</th></tr>
      <tr><td>items[].id</td><td>integer</td><td>Identifier</td></tr>
      <tr><td>total</td><td>integer</td><td>Count</td></tr></table>
  </article></div>
</body></html>`;

test('a custom content root and ignored regions keep navigation out of extraction', () => {
  const contract = extractDocumentationPage(
    { url: 'https://docs.example.test/widgets', html: layoutPage },
    {
      contentSelector: 'div.content',
      ignoreSelectors: ['nav'],
    },
  );
  assert.equal(contract.service, 'Widgets');
  assert.deepEqual(
    contract.parameters.map((parameter) => parameter.name),
    ['limit'],
  );
  assert.equal(
    (contract.referencedUrls as string[]).some((url) =>
      url.includes('nav.example.test'),
    ),
    false,
  );
  assert.equal(
    contract.sampleRequests.some((request) => request.url.includes('sidebar')),
    false,
  );
  assert.equal(
    (contract.applicationStatusLiterals as string[]).includes('NAVSTATUS'),
    false,
  );
});

test('without settings, navigation regions still contaminate extraction (baseline)', () => {
  const contract = extractDocumentationPage({
    url: 'https://docs.example.test/widgets',
    html: layoutPage,
  });
  assert.ok(
    contract.parameters.some((parameter) => parameter.name === 'nav_param'),
  );
});

test('response tables are not misclassified as request parameters', () => {
  const contract = extractDocumentationPage(
    { url: 'https://docs.example.test/widgets', html: layoutPage },
    { contentSelector: 'div.content' },
  );
  assert.equal(
    contract.parameters.some((parameter) =>
      ['items[].id', 'total', 'id'].includes(parameter.name),
    ),
    false,
  );
  const fields = contract.documentedResponseFields;
  const id = fields.find((field) => field.name === 'id');
  assert.equal(id?.path, 'items[].id');
  assert.equal(id?.pathConfidence, 'explicit');
  // A bare table row name is not promoted to a root path by table order alone.
  const total = fields.find((field) => field.name === 'total');
  assert.equal(total?.path, null);
  assert.equal(total?.pathConfidence, 'unresolved');
  assert.equal(contract.sourceCompleteness.responses.status, 'partial');
});

test('custom parameter column aliases recognize unfamiliar headers', () => {
  const page = { url: 'https://docs.example.test/widgets', html: layoutPage };
  const withoutAlias = extractDocumentationPage(page, {
    contentSelector: 'div.content',
  });
  assert.equal(
    withoutAlias.parameters.find((parameter) => parameter.name === 'limit')
      ?.type,
    undefined,
  );
  const withAlias = extractDocumentationPage(page, {
    contentSelector: 'div.content',
    tableColumns: { name: ['Field'], type: ['Data kind'] },
  });
  const limit = withAlias.parameters.find(
    (parameter) => parameter.name === 'limit',
  );
  assert.equal(limit?.type, 'integer');
  assert.equal(limit?.required, true);
});

test('heading aliases select request and response-structure sections', () => {
  const html = `<main><h1>Lookup</h1>
    <h2>Inputs</h2><ul><li><code>q</code><code>string</code></li></ul>
    <h2>Output shape</h2><ul><li><code>result</code><code>string</code></li></ul>
    <pre>GET https://api.example.test/lookup?q=a</pre></main>`;
  const page = { url: 'https://docs.example.test/lookup', html };
  const plain = extractDocumentationPage(page);
  assert.equal(
    (plain.sourceCompleteness.parameters as { status: string }).status,
    'partial',
  );
  assert.equal(plain.documentedResponseFields.length, 0);
  const aliased = extractDocumentationPage(page, {
    headings: { request: ['Inputs'], responseSchema: ['Output shape'] },
  });
  assert.equal(
    (aliased.sourceCompleteness.parameters as { status: string }).status,
    'complete',
  );
  assert.equal(
    aliased.parameters.find((parameter) => parameter.name === 'q')?.type,
    'string',
  );
  assert.deepEqual(
    aliased.documentedResponseFields.map((field) => [field.name, field.path]),
    [['result', 'result']],
  );
});

test('role selectors extract localized sections, tables, and columns before text fallbacks', () => {
  const html = `<main><h1>جستجو</h1><pre>GET https://api.example.test/search?q=tea</pre>
    <section data-role="inputs"><h2>ورودی‌ها</h2><ul><li><code>q</code><code>string</code></li></ul></section>
    <section data-role="result"><h2>خروجی</h2>
      <table data-kind="fields"><tr><th data-col="field">ویژگی</th><th data-col="kind">گونه</th></tr>
      <tr><td>items[].id</td><td>integer</td></tr></table></section></main>`;
  const contract = extractDocumentationPage(
    { url: 'https://docs.example.test/search', html },
    {
      selectors: {
        sections: { request: '[data-role="inputs"]' },
        tables: { responseFields: '[data-kind="fields"]' },
        columns: {
          responseFields: {
            path: 'th[data-col="field"]',
            type: 'th[data-col="kind"]',
          },
        },
      },
    },
  );
  assert.equal(
    contract.parameters!.find((parameter) => parameter.name === 'q')?.type,
    'string',
  );
  assert.deepEqual(
    contract.documentedResponseFields!.map((field) => [
      field.name,
      field.path,
      field.type,
    ]),
    [['id', 'items[].id', 'integer']],
  );
});

test('unmatched and overlapping role selectors fall back or emit conservative diagnostics', async () => {
  const html = `<main><h1>Thing</h1><pre>GET https://api.example.test/thing?a=1</pre>
    <h2>Request</h2><ul><li><code>a</code><code>integer</code></li></ul>
    <h2>Response schema</h2><table class="both"><tr><th>Name</th><th>Type</th></tr><tr><td>id</td><td>integer</td></tr></table></main>`;
  const result = await semanticHtmlAdapter.extract(
    { url: 'https://docs.example.test/thing', html },
    context({
      selectors: {
        sections: { request: '.missing' },
        tables: { parameters: '.both', responseFields: '.both' },
      },
    }),
  );
  const codes = result.diagnostics.map((diagnostic) => diagnostic.code);
  assert.ok(codes.includes('SECTION_SELECTOR_NOT_MATCHED'));
  assert.ok(codes.includes('HTML_ROLE_SELECTOR_OVERLAP'));
  assert.equal(
    result.operationCandidates[0]!.contract.parameters!.some(
      (parameter) => parameter.name === 'a',
    ),
    true,
  );
  assert.equal(
    result.operationCandidates[0]!.contract.documentedResponseFields!.length,
    0,
  );
});

test('request and response example selectors restrict which code blocks are interpreted', () => {
  const html = `<main><h1>Echo</h1>
    <div class="request-sample"><pre>GET https://api.example.test/echo?v=1</pre></div>
    <pre>GET https://api.example.test/not-a-request</pre>
    <div class="response-sample"><pre>{"echo": 1}</pre></div>
    <pre>{"unrelated": true}</pre></main>`;
  const contract = extractDocumentationPage(
    { url: 'https://docs.example.test/echo', html },
    {
      requestExampleSelector: '.request-sample',
      responseExampleSelector: '.response-sample',
    },
  );
  assert.deepEqual(
    contract.sampleRequests.map((request) => request.url),
    ['https://api.example.test/echo?v=1'],
  );
  assert.deepEqual(
    contract.sampleResponses.map((response) => response.value),
    [{ echo: 1 }],
  );
});

test('the HTML adapter admits bare URLs only on the configured API origin and parses HTTPie', async () => {
  const html = `<main><h1>Examples</h1>
    <section data-method="GET" data-path="/v1/items"><pre>https://api.example.test/v1/items</pre></section>
    <section data-method="GET" data-path="/v1/search"><pre>http GET api.example.test/v1/search q==tea</pre></section>
    <section data-method="GET" data-path="/foreign"><pre>https://other.example.test/foreign</pre></section></main>`;
  const result = await semanticHtmlAdapter.extract(
    { url: 'https://docs.example.test/examples', html },
    {
      ...context({ endpointSelector: 'section' }),
      apiBaseUrl: 'https://api.example.test/v1/',
    },
  );
  assert.deepEqual(
    result.operationCandidates.map((candidate) => [
      candidate.id,
      candidate.contract.sampleRequests?.[0]?.source,
    ]),
    [
      ['operation:get:/v1/items', 'inferred-get'],
      ['operation:get:/v1/search', 'httpie'],
    ],
  );
  assert.ok(
    result.diagnostics.some(
      (diagnostic) => diagnostic.code === 'REQUEST_EXAMPLE_UNPARSED',
    ),
  );
});

test('configured endpoint containers and attributes yield multiple operations', async () => {
  const html = `<main><h1>Ops</h1>
    <div class="op" data-http-method="get" data-route="/one"><pre>GET https://api.example.test/one?a=1</pre></div>
    <div class="op" data-http-method="delete" data-route="/two"><pre>DELETE https://api.example.test/two?b=2</pre></div></main>`;
  const result = await semanticHtmlAdapter.extract(
    { url: 'https://docs.example.test/ops', html },
    context({
      endpointSelector: '.op',
      attributes: { method: 'data-http-method', path: 'data-route' },
    }),
  );
  assert.deepEqual(
    result.operationCandidates.map((candidate) => candidate.id).sort(),
    ['operation:delete:/two', 'operation:get:/one'],
  );
  assert.ok(
    result.diagnostics.some(
      (diagnostic) => diagnostic.code === 'MULTIPLE_ENDPOINT_BLOCKS',
    ),
  );
});

test('method-and-URL cards stay identity-only when their API origin is configured', async () => {
  const result = await semanticHtmlAdapter.extract(
    {
      url: 'https://docs.example.test/jobs',
      html: `<main><h1>Jobs</h1>
        <pre><code>submit_job() { curl "$API_URL?key=$API_KEY"; }</code></pre>
        <div><span>POST</span><code>https://api.example.test/jobs?key={token}</code></div>
        <div><span>GET</span><code>https://api.example.test/jobs?key={token}&amp;job_id={job_id}</code></div>
      </main>`,
    },
    {
      ...context(),
      apiBaseUrl: 'https://api.example.test/',
    },
  );

  assert.deepEqual(result.operationCandidates, []);
  assert.deepEqual(
    [
      ...new Set(
        result.evidence.flatMap((item) =>
          item.subject.kind === 'operation' && item.subject.operationId
            ? [item.subject.operationId]
            : [],
        ),
      ),
    ].sort(),
    ['operation:get:/jobs', 'operation:post:/jobs'],
  );
  assert.equal(
    result.diagnostics.filter(
      (diagnostic) => diagnostic.code === 'INSUFFICIENT_ENDPOINT_EVIDENCE',
    ).length,
    2,
  );
});

test('method-and-URL cards ignore prose, lowercase labels, and foreign origins', async () => {
  const result = await semanticHtmlAdapter.extract(
    {
      url: 'https://docs.example.test/items',
      html: `<main><h1>Items</h1>
        <p>See <code>https://github.com/acme/sdk</code> to get the SDK.</p>
        <p><span>get</span><code>https://api.example.test/wrong-case</code></p>
        <p><span>GET</span><code>https://github.com/acme/wrong-origin</code></p>
        <pre>GET https://api.example.test/items?q=a</pre>
        <h2>Parameters</h2><table><tr><th>Name</th><th>Type</th><th>Required</th></tr>
          <tr><td>q</td><td>string</td><td>yes</td></tr></table>
      </main>`,
    },
    {
      ...context(),
      apiBaseUrl: 'https://api.example.test/',
    },
  );

  assert.deepEqual(
    result.operationCandidates.map((candidate) => candidate.id),
    ['operation:get:/items'],
  );
  assert.equal(
    result.operationCandidates[0]?.contract.parameters?.find(
      (parameter) => parameter.name === 'q',
    )?.location,
    'query',
  );
  assert.equal(
    result.diagnostics.some(
      (diagnostic) => diagnostic.code === 'METHOD_URL_CARDS',
    ),
    false,
  );
});

test('parsed request examples take precedence over method-and-URL cards', async () => {
  const result = await semanticHtmlAdapter.extract(
    {
      url: 'https://docs.example.test/items',
      html: `<main><h1>Items</h1>
        <pre>GET https://api.example.test/items?q=a</pre>
        <div><span>POST</span><code>https://api.example.test/jobs</code></div>
      </main>`,
    },
    {
      ...context(),
      apiBaseUrl: 'https://api.example.test/',
    },
  );

  assert.deepEqual(
    result.operationCandidates.map((candidate) => candidate.id),
    ['operation:get:/items'],
  );
  assert.equal(
    result.diagnostics.some(
      (diagnostic) => diagnostic.code === 'METHOD_URL_CARDS',
    ),
    false,
  );
});

test('a single configured endpoint container is extracted as its own block', async () => {
  const html = `<main><h1>Single</h1><p>Intro GET /ignored-intro</p>
    <section class="op"><pre>GET https://api.example.test/only?a=1</pre></section></main>`;
  const result = await semanticHtmlAdapter.extract(
    { url: 'https://docs.example.test/single', html },
    context({ endpointSelector: '.op' }),
  );
  assert.deepEqual(
    result.operationCandidates.map((candidate) => candidate.id),
    ['operation:get:/only'],
  );
});

test('unmatched selectors and unsupported response tables produce actionable diagnostics', async () => {
  const html = `<main><h1>Thing</h1><pre>GET https://api.example.test/thing?a=1</pre>
    <h2>Response</h2><table><tr><th>Mystery</th><th>Kind</th></tr><tr><td>x</td><td>y</td></tr></table></main>`;
  const result = await semanticHtmlAdapter.extract(
    { url: 'https://docs.example.test/thing', html },
    context({
      contentSelector: '.missing',
      endpointSelector: '.also-missing',
      ignoreSelectors: ['footer'],
    }),
  );
  const codes = result.diagnostics.map((diagnostic) => diagnostic.code);
  assert.ok(codes.includes('CONTENT_SELECTOR_NOT_MATCHED'));
  assert.ok(codes.includes('ENDPOINT_SELECTOR_NOT_MATCHED'));
  assert.ok(codes.includes('UNSUPPORTED_RESPONSE_TABLE_HEADERS'));
  assert.deepEqual(
    result.operationCandidates.map((candidate) => candidate.id),
    ['operation:get:/thing'],
  );
});

test('endpoint block attributes outrank identities inferred from block examples', async () => {
  const html = `<main><h1>Routes</h1>
    <section data-method="GET" data-path="/routes"><pre>GET https://api.example.test/routes?limit=2</pre></section>
    <section data-method="DELETE" data-path="/routes/{route_id}"><pre>DELETE https://api.example.test/routes/r_1</pre>
      <table><tr><th>Parameter</th><th>Type</th></tr><tr><td>route_id</td><td>string</td></tr></table></section></main>`;
  const result = await semanticHtmlAdapter.extract(
    { url: 'https://docs.example.test/routes', html },
    context(),
  );
  assert.deepEqual(
    result.operationCandidates.map((candidate) => candidate.id),
    ['operation:get:/routes', 'operation:delete:/routes/{route_id}'],
  );
  const deleteRoute = result.operationCandidates[1].contract;
  assert.equal(
    deleteRoute.endpoint?.evidence?.source,
    'attribute:data-method+data-path',
  );
  assert.equal(
    deleteRoute.parameters.find((parameter) => parameter.name === 'route_id')
      ?.location,
    'path',
  );
});

test('a selected response example is not reported as an unparsed request example', async () => {
  const html = `<main><section data-method="GET" data-path="/widgets">
    <h1>GET /widgets</h1><h2>Request</h2>
    <pre class="request"><code>curl 'http://127.0.0.1:43182/widgets'</code></pre>
    <h2>Response schema</h2><table><tr><th>Path</th><th>Type</th></tr><tr><td>ok</td><td>boolean</td></tr></table>
    <h2>Response example</h2><pre class="response"><code>{"ok":true}</code></pre>
    <h2>Other example</h2><pre><code>GET http://127.0.0.1:43182/excluded-by-selector</code></pre>
    </section></main>`;
  const page = { url: 'http://127.0.0.1:43181/docs/page', html };
  for (const settings of [
    {
      endpointSelector: 'section',
      requestExampleSelector: 'pre.request',
      responseExampleSelector: 'pre.response',
    },
    { endpointSelector: 'section', requestExampleSelector: 'pre.request' },
  ]) {
    const result = await semanticHtmlAdapter.extract(page, context(settings));
    const codes = result.diagnostics.map((diagnostic) => diagnostic.code);
    assert.ok(
      !codes.includes('REQUEST_EXAMPLE_UNPARSED'),
      `no unparsed-request warning for ${JSON.stringify(settings)}: ${codes.join(', ')}`,
    );
    assert.equal(result.operationCandidates.length, 1);
  }
  const withoutSelectors = await semanticHtmlAdapter.extract(
    {
      url: page.url,
      html: html.replace(/<h2>Other example[\s\S]*?<\/pre>/, ''),
    },
    context(),
  );
  assert.ok(
    !withoutSelectors.diagnostics.some(
      (diagnostic) => diagnostic.code === 'REQUEST_EXAMPLE_UNPARSED',
    ),
    'a parsed JSON response under an "example" heading is not a request',
  );
});

test('example selectors that match the <code> inside a <pre> keep the example', () => {
  const html = `<main><section data-method="GET" data-path="/widgets">
    <h1>GET /widgets</h1><h2>Request</h2>
    <pre><code class="request">curl 'http://127.0.0.1:43182/widgets?selector=proof'</code></pre>
    <pre><code>GET http://127.0.0.1:43182/not-a-request</code></pre>
    <h2>Response example</h2><pre><code class="response">{"ok":true}</code></pre>
    <pre><code>{"unrelated":true}</code></pre></section></main>`;
  const contract = extractDocumentationPage(
    { url: 'http://127.0.0.1:43181/docs/page', html },
    {
      requestExampleSelector: '.request',
      responseExampleSelector: '.response',
    },
  );
  assert.deepEqual(
    contract.sampleRequests.map((request) => request.url),
    ['http://127.0.0.1:43182/widgets?selector=proof'],
  );
  assert.deepEqual(
    contract.sampleResponses.map((response) => response.value),
    [{ ok: true }],
  );
});

test('an application-status table in the response section is not an unsupported response-field table', async () => {
  const html = `<main><h1>Thing</h1><pre>GET https://api.example.test/thing?a=1</pre>
    <h2>Response schema</h2><ul><li><code>status</code> (string) Application status.</li></ul>
    <table><tr><th>Status</th><th>Description</th></tr><tr><td>OK</td><td>Succeeded.</td></tr><tr><td>NOT_FOUND</td><td>No thing.</td></tr></table>
    <table><tr><th>Mystery</th><th>Type</th></tr><tr><td>x</td><td>string</td></tr></table></main>`;
  const result = await semanticHtmlAdapter.extract(
    { url: 'https://docs.example.test/thing', html },
    context({}),
  );
  const unsupported = result.diagnostics.find(
    (diagnostic) => diagnostic.code === 'UNSUPPORTED_RESPONSE_TABLE_HEADERS',
  );

  // Only the field-shaped table with an unrecognized name column is still reported.
  assert.deepEqual(unsupported?.details, { count: 1, tableIndexes: [1] });
});

test('method-and-URL card identities do not depend on apiBaseUrl; their origin is the declared server (#189)', async () => {
  const page = {
    url: 'https://docs.example.test/reference',
    html: `<main><h1>Endpoint list</h1>
      <div><span>GET</span><code>https://api.example.test/alpha</code></div>
      <div><span>HEAD</span><code>https://api.example.test/beta</code></div>
      <h2>Response fields</h2>
      <table><tr><th>Path</th><th>Type</th></tr><tr><td>value</td><td>string</td></tr></table>
    </main>`,
  };
  const identities = async (apiBaseUrl?: string) => {
    const result = await semanticHtmlAdapter.extract(page, {
      ...context(),
      ...(apiBaseUrl ? { apiBaseUrl } : {}),
    });
    return result.operationCandidates.map((candidate) => [
      candidate.id,
      candidate.contract.servers,
    ]);
  };
  const expected = [
    ['operation:get:/alpha', ['https://api.example.test']],
    ['operation:head:/beta', ['https://api.example.test']],
  ];
  assert.deepEqual(await identities(), expected);
  assert.deepEqual(await identities('https://api.example.test/'), expected);
  assert.deepEqual(await identities('https://other.example.test/'), expected);
});
