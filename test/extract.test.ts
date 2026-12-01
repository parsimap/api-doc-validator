import test from 'node:test';
import assert from 'node:assert/strict';
import { extractDocumentationPage } from '../src/extract.js';
import { canonicalOperationPath } from '../src/evidence/identity.js';
/** The page's first parameter, failing the test when there is none. */
function firstParameter(contract: ReturnType<typeof extractDocumentationPage>) {
  const parameter = contract.parameters?.[0];
  assert.ok(parameter, 'the page yields a parameter');
  return parameter;
}

import { buildProbePlanArtifact } from '../src/output/probe-plan.js';
import type { ResolvedValidatorConfig } from '../src/types.js';

test('nested and root-array domain status fields do not infer an application-status policy', () => {
  for (const path of ['[].status', 'result.status']) {
    const contract = extractDocumentationPage({
      url: 'https://docs.example.test/items',
      html: `<main><h1>Items</h1><pre>GET https://api.example.test/items</pre>
        <h2>Response</h2><table><tr><th>Field</th><th>Type</th><th>Description</th></tr><tr><td>${path}</td><td>string</td><td>status is OK</td></tr></table></main>`,
    });
    assert.ok(
      contract.documentedResponseFields?.some((field) => field.path === path),
    );
    assert.equal(contract.successCriteria?.applicationStatus, undefined);
  }
});

test('normalizes table and request-example values to declared JSON types', () => {
  const contract = extractDocumentationPage({
    url: 'https://docs.example.test/item',
    html: `
      <main>
        <h1>Item</h1>
        <pre>GET https://api.example.test/item?details=true&amp;limit=1</pre>
        <table>
          <tr><th>Parameter</th><th>Type</th><th>Default</th><th>Allowed values</th></tr>
          <tr><td>details</td><td>boolean</td><td>false</td><td><code>true</code>, <code>false</code></td></tr>
          <tr><td>limit</td><td>integer</td><td>0</td><td><code>0</code>, <code>1</code>, <code>2</code>, <code>3</code></td></tr>
        </table>
      </main>`,
  });

  const details = contract.parameters.find(
    (parameter) => parameter.name === 'details',
  );
  assert.equal(details.example, true);
  assert.equal(details.default, false);
  assert.deepEqual(details.allowedValues, [true, false]);

  const limit = contract.parameters.find(
    (parameter) => parameter.name === 'limit',
  );
  assert.equal(limit.example, 1);
  assert.equal(limit.default, 0);
  assert.deepEqual(limit.allowedValues, [0, 1, 2, 3]);
});

test('retains general Request parameters and stronger optional subsection evidence', () => {
  const contract = extractDocumentationPage({
    url: 'https://docs.example.test/summary',
    html: `<main>
      <h1>Summary</h1>
      <h2>Request</h2>
      <code>https://api.example.test/metrics/summary</code>
      <ul>
        <li><code>key</code><code>string</code></li>
        <li><code>source</code><code>"primary"</code></li>
        <li><code>input</code><code>string</code></li>
        <li><code>input1</code><code>string</code></li>
        <li><code>input2</code><code>string</code></li>
      </ul>
      <h3>Optional Parameters</h3>
      <ul><li><code>request_id</code><code>string</code></li></ul>
      <pre>curl 'https://api.example.test/metrics/summary?key=x&amp;source=primary&amp;input=sample'</pre>
    </main>`,
  });
  assert.deepEqual(
    contract.parameters.map((parameter) => parameter.name),
    ['key', 'source', 'input', 'input1', 'input2', 'request_id'],
  );
  assert.equal(
    contract.parameters.find((parameter) => parameter.name === 'source')
      .required,
    undefined,
  );
  assert.equal(
    contract.parameters.find((parameter) => parameter.name === 'request_id')
      .required,
    false,
  );
});

test('prefers a documented URL template and matches path parameter locations', () => {
  const contract = extractDocumentationPage({
    url: 'https://docs.example.test/asset',
    html: `<main>
      <h1>Asset</h1>
      <h2>Request</h2><code>https://api.example.test/assets/{kind}/{version}/{name}/{variant}</code>
      <h3>Required Parameters</h3><ul>
        <li><code>kind</code><code>string</code></li><li><code>version</code><code>integer</code></li>
        <li><code>name</code><code>string</code></li><li><code>variant</code><code>string</code></li>
      </ul>
      <pre>curl 'https://api.example.test/assets/image/2/logo/dark'</pre>
    </main>`,
  });
  assert.equal(
    contract.endpoint.path,
    '/assets/{kind}/{version}/{name}/{variant}',
  );
  assert.ok(
    contract.parameters.every((parameter) => parameter.location === 'path'),
  );
  assert.equal(
    contract.sampleRequests[0].url,
    'https://api.example.test/assets/image/2/logo/dark',
  );
});

test('extracts a documented Blob image response as a complete binary contract', () => {
  const contract = extractDocumentationPage({
    url: 'https://docs.example.test/export',
    html: `<main><h1>Export</h1><h2>Request</h2><code>https://api.example.test/asset/export</code>
      <pre>curl 'https://api.example.test/asset/export' --output export.png</pre>
      <h2>Response</h2><code>Blob</code></main>`,
  });
  assert.deepEqual(contract.documentedResponse, {
    kind: 'binary',
    type: 'string',
    format: 'binary',
    mediaTypes: ['image/*'],
    evidence: { class: 'documented', source: 'section:response' },
  });
  assert.equal(contract.sourceCompleteness.responses.status, 'complete');
});

test('extracts a binary response stated in response-section prose as a complete binary contract', () => {
  const contract = extractDocumentationPage({
    url: 'https://docs.example.test/tile',
    html: `<main><h1>Tile</h1><h2>Request</h2>
      <pre>curl 'https://api.example.test/tile?z=1' --output tile.png</pre>
      <h2>Response</h2><p>A successful response body is a binary PNG image. Read it as a blob or byte array; it is not JSON.</p></main>`,
  });
  assert.deepEqual(contract.documentedResponse, {
    kind: 'binary',
    type: 'string',
    format: 'binary',
    mediaTypes: ['image/*'],
    evidence: { class: 'documented', source: 'section:response' },
  });
  assert.equal(contract.sourceCompleteness?.responses?.status, 'complete');
});

test('a response body stated as application/octet-stream is a binary contract', () => {
  const contract = extractDocumentationPage({
    url: 'https://docs.example.test/export',
    html: `<main><h1>Export</h1><pre>curl 'https://api.example.test/export?id=1'</pre>
      <h2>Response</h2><p>The response body is application/octet-stream.</p></main>`,
  });
  assert.deepEqual(contract.documentedResponse, {
    kind: 'binary',
    type: 'string',
    format: 'binary',
    mediaTypes: ['application/octet-stream'],
    evidence: { class: 'documented', source: 'section:response' },
  });
  assert.equal(contract.sourceCompleteness?.responses?.status, 'complete');
});

test('a binary-valued JSON field does not make the response binary', () => {
  const contract = extractDocumentationPage({
    url: 'https://docs.example.test/avatar',
    html: `<main><h1>Avatar</h1><pre>GET https://api.example.test/avatar?id=1</pre>
      <h2>Response</h2><p>The response contains the thumbnail as base64-encoded binary data.</p>
      <table><tr><th>Field</th><th>Type</th></tr><tr><td>thumbnail</td><td>string</td></tr></table></main>`,
  });
  assert.equal(contract.documentedResponse, undefined);
  assert.equal(contract.documentedResponseFields?.[0]?.name, 'thumbnail');
});

test('binary wording outside the response section does not describe the response', () => {
  const contract = extractDocumentationPage({
    url: 'https://docs.example.test/upload',
    html: `<main><h1>Upload</h1><pre>GET https://api.example.test/upload?id=1</pre>
      <h2>Overview</h2><p>The request body is binary, not JSON.</p></main>`,
  });
  assert.equal(contract.documentedResponse, undefined);
});

test('drops sentence punctuation from documented defaults', () => {
  const contract = extractDocumentationPage({
    url: 'https://docs.example.test/list',
    html: `<main><h1>List</h1><pre>GET https://api.example.test/list?limit=5</pre>
      <table><tr><th>Parameter</th><th>Type</th><th>Description</th></tr>
      <tr><td>limit</td><td>integer</td><td>Maximum results. Default: <code>20</code>.</td></tr></table></main>`,
  });
  assert.equal(
    contract.parameters.find((parameter) => parameter.name === 'limit').default,
    20,
  );
});

test('decodes path templates discovered from request examples', () => {
  const contract = extractDocumentationPage({
    url: 'https://docs.example.test/invoice',
    html: `<main><h1>Invoice</h1><pre>GET https://api.example.test/invoices/{invoice_id}?expand=lines</pre>
      <table><tr><th>Parameter</th><th>Type</th></tr><tr><td>invoice_id</td><td>string</td></tr></table></main>`,
  });
  assert.equal(contract.endpoint.path, '/invoices/{invoice_id}');
  assert.equal(
    contract.parameters.find((parameter) => parameter.name === 'invoice_id')
      .location,
    'path',
  );
});

test('does not hide failures after a documented request URL is parsed', (t) => {
  const NativeURL = globalThis.URL;
  class ThrowingSearchParamsURL extends NativeURL {
    override get searchParams(): URLSearchParams {
      const params = super.searchParams;
      if (!this.href.includes('/post-parse-failure')) return params;
      return new Proxy(params, {
        get(target, property) {
          if (property === 'entries') {
            return () => {
              throw new Error('post-parse query merge failed');
            };
          }
          const value = Reflect.get(target, property, target);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
    }
  }
  globalThis.URL = ThrowingSearchParamsURL;
  t.after(() => {
    globalThis.URL = NativeURL;
  });

  assert.throws(
    () =>
      extractDocumentationPage({
        url: 'https://docs.example.test/failure',
        html: `<main><h1>Failure</h1><pre>GET https://api.example.test/post-parse-failure?limit=2</pre></main>`,
      }),
    /post-parse query merge failed/,
  );
});

test('reads Minimum/Maximum table columns as typed bounds and plans boundary probes for them', async () => {
  const { generateVerificationCases } = await import('../src/probes.js');
  const contract = extractDocumentationPage({
    url: 'https://docs.example.test/widgets',
    html: `
      <main>
        <h1>Widgets</h1>
        <pre>GET https://api.example.test/api/widgets?color=red&amp;limit=2</pre>
        <table>
          <tr><th>Parameter</th><th>Type</th><th>Required</th><th>Default</th><th>Allowed values</th><th>Minimum</th><th>Maximum</th></tr>
          <tr><td>color</td><td>string</td><td>yes</td><td></td><td></td><td>-</td><td>n/a</td></tr>
          <tr><td>limit</td><td>integer</td><td>no</td><td>2</td><td></td><td>1</td><td>5</td></tr>
          <tr><td>ratio</td><td>number</td><td>no</td><td></td><td></td><td>0.5</td><td></td></tr>
          <tr><td>size</td><td>integer</td><td>no</td><td></td><td></td><td>about ten</td><td></td></tr>
        </table>
      </main>`,
  });
  const parameter = (name: string) =>
    contract.parameters.find((p) => p.name === name);
  assert.equal(parameter('limit').min, 1);
  assert.equal(parameter('limit').max, 5);
  assert.equal(parameter('ratio').min, 0.5);
  assert.equal(parameter('ratio').max, undefined);
  // "No bound" cells are absent; ambiguous text is kept verbatim rather than invented as a number.
  assert.equal(parameter('color').min, undefined);
  assert.equal(parameter('color').max, undefined);
  assert.equal(parameter('size').min, 'about ten');

  const plan = generateVerificationCases(contract, {
    docsRoot: 'https://docs.example.test/',
    apiBaseUrl: 'https://api.example.test/',
    auth: { headers: {}, query: {} },
    request: { userAgent: 'test' },
    probe: {
      maxGeneratedPerEndpoint: 20,
      testOptionalOmission: true,
      testRequiredOmission: true,
      testBooleans: true,
      testEnums: true,
      testInvalidEnums: true,
      testDocumentedBounds: true,
    },
  });
  const boundaries = plan.cases.filter(
    (c) => c.rule === 'documented-boundary' && c.parameter === 'limit',
  );
  assert.deepEqual(
    boundaries
      .map((c) => new URL(c.request.url).searchParams.get('limit'))
      .sort(),
    ['1', '5'],
  );
  assert.ok(plan.cases.some((c) => c.id === 'min-ratio-0-5'));

  // An ambiguous bound is never sent: it is listed in the reviewable plan as an omission instead.
  assert.ok(
    !plan.cases.some(
      (c) => c.parameter === 'size' && c.rule === 'documented-boundary',
    ),
  );
  assert.ok(
    plan.cases.every(
      (c) =>
        !new URL(c.request.url).searchParams.get('size')?.includes('about'),
    ),
  );
  assert.match(
    plan.omissionReasons['min-size-about-ten'],
    /documented min for size \("about ten"\) is not a finite number/,
  );
  const artifact = buildProbePlanArtifact('operation:get:/api/widgets', plan, {
    dryRun: false,
    allowWriteMethods: false,
    auth: { headers: {}, query: {} },
    probe: { maxGeneratedPerEndpoint: 20 },
  } as unknown as ResolvedValidatorConfig);
  assert.ok(!artifact.cases.some((c) => c.id === 'min-size-about-ten'));
  assert.deepEqual(
    artifact.omitted.find((c) => c.id === 'min-size-about-ten'),
    {
      id: 'min-size-about-ten',
      rule: 'documented-boundary',
      parameter: 'size',
      reason: plan.omissionReasons['min-size-about-ten'],
    },
  );
  assert.ok(
    artifact.cases
      .filter((c) => c.rule === 'documented-boundary')
      .every((c) => c.safety.classification === 'executable'),
  );
});

test('discovers separated block endpoints without adjoining JSON or encoded braces', () => {
  const contract = extractDocumentationPage({
    url: 'https://docs.example.test/v2',
    html: `<main><h1>Resource lists</h1><p><span>GET</span> https://api.example.test/api/v2/{endpoint}/</p><div>{"count":1}</div><h2>Abilities</h2><p><span>GET</span> https://api.example.test/api/v2/ability/{id}/</p><div>{"id":1}</div></main>`,
  });
  assert.equal(contract.endpoint?.path, '/api/v2/{endpoint}/');
  const second = extractDocumentationPage({
    url: 'https://docs.example.test/v2',
    html: '<main><h2>Abilities</h2><p><span>GET</span> https://api.example.test/api/v2/ability/{id}/</p><div>{"id":1}</div></main>',
  });
  assert.equal(second.endpoint?.path, '/api/v2/ability/{id}/');
});

test('does not treat an unqualified or unconfigured base URL as a root operation', () => {
  const page = (content: string) =>
    extractDocumentationPage({
      url: 'https://docs.example.test/',
      html: `<main><h1>API reference</h1>${content}</main>`,
    });
  assert.equal(
    page(
      '<p>Base endpoint:</p><pre><code>http://127.0.0.1:47811</code></pre><p>The API accepts GET and POST requests.</p>',
    ).endpoint,
    null,
  );
  assert.equal(
    page('<pre>GET http://127.0.0.1:47811</pre>').endpoint?.path,
    '/',
  );
  assert.equal(
    page('<pre><code>https://api.example.test/?q=term</code></pre>').endpoint,
    null,
  );
});

test('discovers a page-text endpoint whose method and path are split by a source line break', () => {
  const contract = extractDocumentationPage({
    url: 'https://docs.example.test/',
    html: '<main><h1>Users</h1><p>Call <span>GET</span>\n    /v1/users/{id} to fetch.</p></main>',
  });
  assert.equal(contract.endpoint?.path, '/v1/users/{id}');
});

test('an inline URL template takes the method the page declares for its path (#172)', () => {
  const endpoint = (body: string) =>
    extractDocumentationPage({
      url: 'https://api.example.com/docs/x',
      html: `<main><h1>X</h1>${body}</main>`,
    }).endpoint;
  const declared = endpoint(
    `<p><code>DELETE /v1/users/{id}</code></p><p>URL: <code>https://api.example.com/v1/users/{id}</code></p>`,
  );
  assert.equal(declared?.method, 'DELETE');
  assert.equal(declared?.path, '/v1/users/{id}');
  assert.equal(declared?.evidence?.source, 'inline-code:1');

  const withoutBase = endpoint(
    `<p>PATCH /users/:id updates a user.</p><p><code>https://api.example.com/v1/users/{id}</code></p>`,
  );
  assert.equal(withoutBase?.method, 'PATCH');
  assert.equal(withoutBase?.path, '/v1/users/{id}');

  const example = endpoint(
    `<p><code>https://api.example.com/v1/users/{id}</code></p><pre>curl -X PUT https://api.example.com/v1/users/42 -d a=1</pre>`,
  );
  assert.equal(example?.method, 'PUT');
  assert.equal(example?.path, '/v1/users/{id}');

  assert.equal(
    endpoint(
      `<p>Endpoint: <code>https://api.example.com/v1/users/{id}</code></p>`,
    ),
    null,
  );

  // A placeholder-only route names no route of its own, so it lends no method (#172 review).
  const slug = extractDocumentationPage({
    url: 'https://api.example.com/docs/x',
    html: `<main><h1>X</h1><p><code>https://api.example.com/v1/users/{id}</code></p><p><code>DELETE /{slug}</code></p></main>`,
  });
  assert.equal(slug.endpoint?.method, 'DELETE');
  assert.equal(slug.endpoint?.path, '/{slug}');

  // An example on another origin cannot decide the method.
  const otherOrigin = endpoint(
    `<p><code>https://api.example.com/v1/users/{id}</code></p><p><code>DELETE /v1/users/{id}</code></p><pre>curl https://other.example.test/v1/users/42</pre>`,
  );
  assert.equal(otherOrigin?.method, 'DELETE');
  assert.equal(
    endpoint(
      `<p><code>https://api.example.com/v1/users/{id}</code></p><pre>curl https://other.example.test/v1/users/42</pre>`,
    )?.path,
    '/v1/users/42',
  );

  // A declaration outranks a disagreeing example, and the conflict stays visible as an alternative.
  const conflicting = endpoint(
    `<p><code>https://api.example.com/v1/users/{id}</code></p><p><code>DELETE /v1/users/{id}</code></p><pre>curl -X PUT https://api.example.com/v1/users/42 -d a=1</pre>`,
  );
  assert.equal(conflicting?.method, 'DELETE');
  assert.deepEqual(
    (
      conflicting as { alternatives?: Array<{ method?: string }> }
    )?.alternatives?.map((alternative) => alternative.method),
    ['DELETE', 'PUT'],
  );
  assert.equal(
    endpoint(
      `<p><code>GET /v1/orders/{id}</code></p><p><code>https://api.example.com/v1/users/{id}</code></p>`,
    )?.path,
    '/v1/orders/{id}',
  );
});

test('path location matches whole placeholder names only and tolerates regex characters (#174)', () => {
  const page = (path: string, names: string[]) =>
    extractDocumentationPage({
      url: 'https://docs.example.test/x',
      html: `<main><h1>X</h1><p><code>GET ${path}</code></p>
        <table><tr><th>Parameter</th><th>Type</th><th>Description</th></tr>
        ${names.map((n) => `<tr><td>${n}</td><td>string</td><td>value</td></tr>`).join('')}
        </table></main>`,
    });
  const locations = (path: string, names: string[]) => {
    const { parameters } = page(path, names);
    assert.ok(parameters, 'the page yields a parameter collection');
    return Object.fromEntries(parameters.map((p) => [p.name, p.location]));
  };
  assert.deepEqual(locations('/users/{userId}/orders', ['id', 'userId']), {
    id: 'query',
    userId: 'path',
  });
  assert.deepEqual(locations('/a/{c++}', ['c++', 'x(']), {
    'c++': 'path',
    'x(': 'query',
  });
  assert.deepEqual(locations('/files/{name}.json', ['name']), {
    name: 'path',
  });
});

test('an HTTP status line in prose does not create an application-status criterion', () => {
  const page = (body: string) =>
    extractDocumentationPage({
      url: 'https://api.example.test/docs/items',
      html: `<html><body><main><h1>Items</h1><p><code>GET /v1/items</code></p>${body}</main></body></html>`,
    });
  const table = (rows: string) =>
    `<h2>Response structure</h2><table><tr><th>Field</th><th>Type</th><th>Description</th><th>Example</th></tr>${rows}</table>`;

  // No status field: "200 OK" names the HTTP status, so the contract keeps HTTP-only success.
  const prose = page(
    `<p>On success the API returns HTTP status 200 OK with the item list.</p>${table('<tr><td>items</td><td>array</td><td>Items</td><td></td></tr>')}`,
  );
  assert.deepEqual(prose.successCriteria, { http: '2xx-3xx' });
  assert.deepEqual(prose.applicationStatusLiterals, []);

  // A prose "OK" without any documented status field creates nothing either.
  const bare = page('<p>The result status is OK when the lookup succeeds.</p>');
  assert.deepEqual(bare.successCriteria, { http: '2xx-3xx' });

  // A documented top-level status field still takes its success value from prose.
  const documented = page(
    `<p>The result status is OK when the lookup succeeds.</p>${table('<tr><td>status</td><td>string</td><td>Outcome</td><td></td></tr>')}`,
  );
  assert.equal(documented.successCriteria?.applicationStatus?.name, 'status');
  assert.deepEqual(
    documented.successCriteria?.applicationStatus?.successValues,
    ['OK'],
  );
});

test('path placeholders in any common syntax become one {name} template', () => {
  const table =
    '<h2>Parameters</h2><table><tr><th>Name</th><th>Type</th><th>Description</th></tr><tr><td>id</td><td>string</td><td>User ID</td></tr></table>';
  for (const declared of [
    'GET /users/{id}',
    'GET /users/:id',
    'GET /users/&lt;id&gt;',
    'GET /users/[id]',
  ]) {
    const contract = extractDocumentationPage({
      url: 'https://api.example.test/docs/users',
      html: `<html><body><main><h1>Users</h1><p><code>${declared}</code></p>${table}</main></body></html>`,
    });
    assert.equal(contract.endpoint?.path, '/users/{id}', declared);
    assert.deepEqual(
      (contract.parameters ?? []).map((p) => [p.name, p.location]),
      [['id', 'path']],
      declared,
    );
  }
  // An inline URL template in angle brackets is a template too. Its method comes from the page
  // (#172): a template whose method the page never states is not an operation identity.
  const inline = extractDocumentationPage({
    url: 'https://api.example.test/docs/users',
    html: '<html><body><main><h1>Users</h1><p><code>DELETE /v1/users/[user_id]</code></p><p>URL: <code>https://api.example.test/v1/users/&lt;user_id&gt;</code></p></main></body></html>',
  });
  assert.equal(inline.endpoint?.method, 'DELETE');
  assert.equal(inline.endpoint?.path, '/v1/users/{user_id}');
});

test('canonical operation paths keep literal colons and brackets inside a segment', () => {
  assert.equal(
    canonicalOperationPath('/v1/items:batchGet'),
    '/v1/items:batchGet',
  );
  assert.equal(canonicalOperationPath('/a/b[0]/c'), '/a/b[0]/c');
  assert.equal(
    canonicalOperationPath('/orgs/<org-id>/teams/[team]/:member'),
    '/orgs/{org-id}/teams/{team}/{member}',
  );
});
test('defaults and allowed values are read only from labelled prose (#176)', () => {
  const facts = (description: string) => {
    const parameter = firstParameter(
      extractDocumentationPage({
        url: 'https://docs.example.test/items',
        html: `<main><h1>Items</h1><p><code>GET /items</code></p>
        <table><tr><th>Parameter</th><th>Type</th><th>Description</th></tr>
        <tr><td>q</td><td>string</td><td>${description}</td></tr></table></main>`,
      }),
    );
    return {
      default: parameter.default,
      allowedValues: parameter.allowedValues,
    };
  };
  const none: Record<string, unknown> = {
    default: undefined,
    allowedValues: undefined,
  };
  for (const prose of [
    'Multiple values allowed',
    'Comma separated values: a',
    'No default value is applied',
    'Uses the enumerated defaults of the account.',
    'Defaults today',
    'One offset applies.',
  ])
    assert.deepEqual(facts(prose), none, prose);

  assert.deepEqual(facts('Sort order. Default: asc. One of: asc, desc'), {
    default: 'asc',
    allowedValues: ['asc', 'desc'],
  });
  assert.deepEqual(facts('Defaults to `20`.'), {
    default: '20',
    allowedValues: undefined,
  });
  assert.deepEqual(
    facts('The default is 10; allowed values are 10, 20 or 50'),
    {
      default: '10',
      allowedValues: ['10', '20', '50'],
    },
  );
  assert.deepEqual(facts('Version. Enum: v1.0, v2.0.'), {
    default: undefined,
    allowedValues: ['v1.0', 'v2.0'],
  });
});

test('a dedicated allowed-values column is read without a label (#176)', () => {
  const parameter = firstParameter(
    extractDocumentationPage({
      url: 'https://docs.example.test/items',
      html: `<main><h1>Items</h1><p><code>GET /items</code></p>
      <table><tr><th>Parameter</th><th>Type</th><th>Allowed values</th><th>Description</th></tr>
      <tr><td>mode</td><td>string</td><td>fast, slow</td><td>Multiple values allowed</td></tr></table></main>`,
    }),
  );
  assert.deepEqual(parameter.allowedValues, ['fast', 'slow']);
});

test('a dedicated cell is the only source of allowed values, and prose reads only its labelled clause (#176)', () => {
  const allowed = (header: string, cells: string) =>
    firstParameter(
      extractDocumentationPage({
        url: 'https://docs.example.test/items',
        html: `<main><h1>Items</h1><p><code>GET /items</code></p>
        <table><tr><th>Parameter</th><th>Type</th>${header}<th>Description</th></tr>
        <tr><td>q</td><td>string</td>${cells}</tr></table></main>`,
      }),
    ).allowedValues;
  const description =
    '<td>Allowed values: <code>a</code>. See <code>unrelated</code>.</td>';
  assert.deepEqual(
    allowed('<th>Allowed values</th>', `<td>b, c</td>${description}`),
    ['b', 'c'],
  );
  assert.deepEqual(allowed('', description), ['a']);
});

test('a label and its value in separate tokens of a semantic list item are read together (#176)', () => {
  const contract = extractDocumentationPage({
    url: 'https://docs.example.test/items',
    html: `<main><h1>Items</h1><pre>GET https://api.example.test/items</pre>
      <h2>Required parameters</h2><ul>
        <li><code>limit</code> <code>integer</code> Default: <code>5</code></li>
        <li><code>sort</code> <code>string</code> Sort order. Defaults to <code>asc</code></li>
        <li><code>q</code> <code>string</code> No default value is applied</li>
      </ul></main>`,
  });
  assert.deepEqual(
    Object.fromEntries(
      (contract.parameters ?? []).map((parameter) => [
        parameter.name,
        parameter.default,
      ]),
    ),
    { limit: 5, sort: 'asc', q: undefined },
  );
});
test('page-text endpoints stop before prose punctuation and keep explicit literal dots (#82)', () => {
  for (const [declaration, path] of [
    ['Returns the list with GET /user/followers.', '/user/followers'],
    [
      'Returns the list with <code>GET /user/followers</code>.',
      '/user/followers',
    ],
    [
      'Call <span>GET</span> <code>/feeds/latest.json.</code>.',
      '/feeds/latest.json.',
    ],
    [
      'First call GET https://api.example.test/v2/{id}, then follow the link.',
      '/v2/{id}',
    ],
    ['Call GET /feeds/latest.json.', '/feeds/latest.json'],
  ]) {
    const contract = extractDocumentationPage({
      url: 'https://docs.example.test/operations',
      html: `<main><p>${declaration}</p><div>{"count":1}</div></main>`,
    });
    assert.equal(contract.endpoint?.path, path, declaration);
    const endpoint = contract.endpoint as {
      alternatives?: Array<{ raw: string }>;
    } | null;
    assert.deepEqual(
      endpoint?.alternatives?.map((candidate) => candidate.raw),
      [
        declaration.includes('https:')
          ? `https://api.example.test${path}`
          : path,
      ],
    );
  }
});
