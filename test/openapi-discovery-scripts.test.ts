import test from 'node:test';
import assert from 'node:assert/strict';
import {
  discoverSpecifications,
  discoveryBoundary,
} from '../src/openapi/discovery.js';
import type {
  TextFetcher,
  TextFetchResult,
} from '../src/openapi/references.js';

const pageUrl = 'https://docs.example.test/api/';

const noFetch: TextFetcher = async (url) => {
  throw new Error(`unexpected fetch of ${url}`);
};

/** Serves the given bodies by URL; anything else is a 404. */
function serving(bodies: Record<string, Partial<TextFetchResult>>): {
  fetcher: TextFetcher;
  fetched: string[];
} {
  const fetched: string[] = [];
  return {
    fetched,
    fetcher: async (url) => {
      fetched.push(url);
      return {
        ok: true,
        status: 200,
        finalUrl: url,
        ...(bodies[url] ?? { ok: false, status: 404, text: undefined }),
      };
    },
  };
}

function inline(script: string, extra = '') {
  return {
    url: pageUrl,
    contentType: 'text/html',
    html: `<html><body>${extra}<script>${script}</script></body></html>`,
  };
}

async function discoverInline(script: string, extra = '') {
  return discoverSpecifications(inline(script, extra), { fetcher: noFetch });
}

const codes = (result: { diagnostics: Array<{ code: string }> }) =>
  result.diagnostics.map((diagnostic) => diagnostic.code);

test('static literals in a Swagger UI bootstrap become embedded specifications', async () => {
  const result = await discoverInline(`
    SwaggerUIBundle({
      'spec': {
        openapi: '3.0.3',
        info: { title: \`Literal\`, version: '1' },
        servers: [{ url: 'https://api.example.test' }],
        'x-limits': { min: -1, enabled: true, none: null, 2: 'two' },
        paths: {},
      },
    });`);
  assert.deepEqual(result.frameworks, ['swagger-ui']);
  assert.deepEqual(result.candidates, [
    {
      framework: 'swagger-ui',
      mode: 'embedded',
      document: {
        openapi: '3.0.3',
        info: { title: 'Literal', version: '1' },
        servers: [{ url: 'https://api.example.test' }],
        'x-limits': { min: -1, enabled: true, none: null, 2: 'two' },
        paths: {},
      },
      foundIn: pageUrl,
      pattern: 'SwaggerUIBundle.spec',
    },
  ]);
  assert.deepEqual(result.diagnostics, []);
});

test('values computed at run time are reported, not guessed', async () => {
  for (const spec of [
    '`${base}/openapi.json`',
    '/openapi/',
    '10n',
    '!true',
    '[1, window.extra]',
    '{ [key]: 1 }',
    '{ get value() { return 1; } }',
    '{ ...defaults }',
    'buildSpec()',
  ]) {
    const result = await discoverInline(`SwaggerUIBundle({ spec: ${spec} });`);
    assert.deepEqual(result.candidates, [], spec);
    assert.deepEqual(result.diagnostics[0]?.details, {
      frameworks: ['swagger-ui'],
      patterns: ['SwaggerUIBundle.spec'],
    });
  }
});

test('each Swagger UI option shape is read or reported as dynamic', async () => {
  const result = await discoverInline(`
    SwaggerUI(config);
    SwaggerUIBundle.default({ dom_id: '#swagger-ui' });
    SwaggerUIBundle({ url: '' });
    SwaggerUIBundle({ urls: window.urls });
    SwaggerUIBundle({ urls: [{ url: 'one.json', name: 'One' }, { url: 'two.json', name: 2 }, 'ignored', null] });
    SwaggerUIBundle({ configUrl: window.configUrl });
  `);
  assert.deepEqual(
    result.candidates.map((candidate) => [candidate.url, candidate.name]),
    [
      [`${pageUrl}one.json`, 'One'],
      [`${pageUrl}two.json`, undefined],
    ],
  );
  assert.deepEqual(codes(result), [
    'OPENAPI_DISCOVERY_PARTIAL',
    'OPENAPI_DISCOVERY_MULTIPLE_CANDIDATES',
  ]);
  assert.equal(
    result.diagnostics[0].message,
    'Some bootstrap values are computed in the browser and were ignored (SwaggerUI(options), SwaggerUIBundle without url, urls, spec, or configUrl, SwaggerUIBundle.url, SwaggerUIBundle.urls, SwaggerUIBundle.configUrl).',
  );
});

test('literal fetch promise bootstraps resolve to the fetched Swagger UI specification', async () => {
  const result = await discoverInline(`
    fetch('/spec.json')
      .then((response) => response.json())
      .then((spec) => SwaggerUIBundle({ spec, dom_id: '#swagger-ui' }));
  `);
  assert.deepEqual(result.candidates, [
    {
      framework: 'swagger-ui',
      mode: 'linked',
      url: 'https://docs.example.test/spec.json',
      foundIn: pageUrl,
      pattern: 'fetch(literal) -> SwaggerUIBundle.spec',
    },
  ]);
  assert.deepEqual(result.diagnostics, []);

  const unrelated = await discoverInline(`
    (() => {
      fetch('/analytics.json').then((response) => response.json());
      SwaggerUIBundle({ spec: window.spec });
    })();
  `);
  assert.deepEqual(unrelated.candidates, []);
  assert.equal(unrelated.diagnostics[0].code, 'OPENAPI_DISCOVERY_UNRESOLVED');

  const wrongBinding = await discoverInline(`
    fetch('/api/session').then(() =>
      SwaggerUIBundle({ spec: window.inlineSpec })
    );
  `);
  assert.deepEqual(wrongBinding.candidates, []);
  assert.deepEqual(wrongBinding.diagnostics[0].details, {
    frameworks: ['swagger-ui'],
    patterns: ['SwaggerUIBundle.spec'],
  });

  const mixed = await discoverInline(`
    fetch('/spec.json')
      .then((response) => response.json())
      .then((spec) => SwaggerUIBundle({ spec }));
    SwaggerUIBundle({ spec: window.otherSpec });
  `);
  assert.deepEqual(
    mixed.candidates.map((candidate) => candidate.url),
    ['https://docs.example.test/spec.json'],
  );
  assert.match(mixed.diagnostics[0].message, /SwaggerUIBundle\.spec/);
});

test('external script URL references resolve against the documentation page', async () => {
  const scriptUrl = 'https://docs.example.test/static/swagger-init.js';
  const { fetcher } = serving({
    [scriptUrl]: {
      text: `
        fetch('fetched.json')
          .then((response) => response.json())
          .then((spec) => SwaggerUIBundle({ spec }));
        SwaggerUIBundle({ url: 'swagger.json' });
        Scalar.createApiReference('#app', { url: 'scalar.json' });
      `,
    },
  });
  const result = await discoverSpecifications(
    {
      url: pageUrl,
      contentType: 'text/html',
      html: '<script src="/static/swagger-init.js"></script>',
    },
    { fetcher },
  );
  assert.deepEqual(
    result.candidates.map((candidate) => candidate.url),
    [
      `${pageUrl}fetched.json`,
      `${pageUrl}swagger.json`,
      `${pageUrl}scalar.json`,
    ],
  );
  assert.ok(
    result.candidates.every((candidate) => candidate.foundIn === scriptUrl),
  );
});

test('Scalar URL, sources, embedded content, and dynamic configuration are handled statically', async () => {
  const result = await discoverInline(`
    Scalar.createApiReference('#app', {
      url: 'primary.json',
      sources: [
        { title: 'Second', url: 'second.yaml' },
        { title: 'Inline', content: { openapi: '3.1.0', paths: {} } },
      ],
    });
    createApiReference('#other', { content: '{"openapi":"3.0.3","paths":{}}' });
  `);
  assert.deepEqual(result.frameworks, ['scalar']);
  assert.deepEqual(
    result.candidates.map((candidate) => [
      candidate.mode,
      candidate.url ?? candidate.text ?? candidate.document,
      candidate.name,
    ]),
    [
      ['linked', `${pageUrl}primary.json`, undefined],
      ['linked', `${pageUrl}second.yaml`, 'Second'],
      ['embedded', { openapi: '3.1.0', paths: {} }, 'Inline'],
      ['embedded', '{"openapi":"3.0.3","paths":{}}', undefined],
    ],
  );

  const dynamic = await discoverInline(
    `Scalar.createApiReference('#app', window.configuration);`,
  );
  assert.deepEqual(dynamic.candidates, []);
  assert.equal(dynamic.diagnostics[0].code, 'OPENAPI_DISCOVERY_UNRESOLVED');

  const invalid = await discoverInline(
    `Scalar.createApiReference('#app', { url: 'http://' });`,
  );
  assert.deepEqual(invalid.candidates, []);
  assert.equal(invalid.diagnostics[0].code, 'OPENAPI_DISCOVERY_INVALID_URL');
});

test('Scalar data attributes and Docusaurus OpenAPI download links are discovered', async () => {
  const scalar = await discoverSpecifications(
    {
      url: pageUrl,
      contentType: 'text/html',
      html: `<script id="api-reference" data-url="/openapi/v1.json"
        data-configuration='{"sources":[{"url":"secondary.yaml"}]}'></script>`,
    },
    { fetcher: noFetch },
  );
  assert.deepEqual(
    scalar.candidates.map((candidate) => candidate.url),
    ['https://docs.example.test/openapi/v1.json', `${pageUrl}secondary.yaml`],
  );

  const docusaurus = await discoverSpecifications(
    {
      url: pageUrl,
      contentType: 'text/html',
      html: `<main class="openapi-left-panel__container">
        <span class="api-method">GET</span>
        <a href="/assets/openapi.yaml">Download OpenAPI spec</a>
      </main>`,
    },
    { fetcher: noFetch },
  );
  assert.deepEqual(docusaurus.frameworks, ['docusaurus-openapi-docs']);
  assert.equal(
    docusaurus.candidates[0].url,
    'https://docs.example.test/assets/openapi.yaml',
  );

  const generic = await discoverSpecifications(
    {
      url: pageUrl,
      contentType: 'text/html',
      html: `<div id="api-reference"></div>
        <script src="/js/scalar-math.js"></script>`,
    },
    { fetcher: noFetch },
  );
  assert.deepEqual(generic.frameworks, []);

  const themed = await discoverSpecifications(
    {
      url: pageUrl,
      contentType: 'text/html',
      html: `<script id="api-reference"
        data-configuration='{"theme":"purple"}'></script>`,
    },
    { fetcher: noFetch },
  );
  assert.equal(themed.diagnostics[0].code, 'OPENAPI_DISCOVERY_UNRESOLVED');
  assert.deepEqual(themed.diagnostics[0].details, {
    frameworks: ['scalar'],
    patterns: [
      '#api-reference[data-configuration] without url, sources, or content',
    ],
  });

  const redoc = await discoverSpecifications(
    {
      url: pageUrl,
      contentType: 'text/html',
      html: `<redoc spec-url="openapi.json"></redoc>
        <a href="openapi.json">Download OpenAPI spec</a>`,
    },
    { fetcher: noFetch },
  );
  assert.deepEqual(redoc.frameworks, ['redoc']);
  assert.deepEqual(
    redoc.candidates.map((candidate) => candidate.framework),
    ['redoc'],
  );
});

test('Redoc.init and redoc-cli state are read when static', async () => {
  const result = await discoverInline(`
    Redoc.init('specs/a.yaml', {}, element);
    Redoc.init({ openapi: '3.1.0', info: { title: 'Inline', version: '1' }, paths: {} });
    Redoc.init(window.spec);
    const __redoc_state = { spec: { data: { openapi: '3.0.0', paths: {} } } };
    var other = 1;
  `);
  assert.deepEqual(result.frameworks, ['redoc']);
  assert.deepEqual(
    result.candidates.map((candidate) => [
      candidate.pattern,
      candidate.mode,
      candidate.url ?? candidate.document,
    ]),
    [
      ['Redoc.init', 'linked', `${pageUrl}specs/a.yaml`],
      [
        'Redoc.init',
        'embedded',
        {
          openapi: '3.1.0',
          info: { title: 'Inline', version: '1' },
          paths: {},
        },
      ],
      ['__redoc_state.spec.data', 'embedded', { openapi: '3.0.0', paths: {} }],
    ],
  );
  for (const state of [
    'window.state',
    '[]',
    '{ spec: [] }',
    '{ spec: { data: 1 } }',
  ]) {
    const unresolved = await discoverInline(`const __redoc_state = ${state};`);
    assert.deepEqual(unresolved.candidates, [], state);
    assert.deepEqual(
      (unresolved.diagnostics[0].details as { patterns: string[] }).patterns,
      ['__redoc_state'],
    );
  }
});

test('unparseable scripts are reported only when they bootstrap a documentation framework', async () => {
  const bootstrap = await discoverInline('SwaggerUIBundle({ url: ', '');
  assert.equal(codes(bootstrap)[0], 'OPENAPI_DISCOVERY_SCRIPT_UNPARSEABLE');
  assert.match(
    bootstrap.diagnostics[0].message,
    /^A documentation bootstrap script at https:\/\/docs\.example\.test\/api\/ could not be parsed: /,
  );
  assert.deepEqual(codes(await discoverInline('const = 1;')), []);
  // Module-only syntax still parses on the second attempt.
  const module = await discoverInline(
    "import x from 'x'; SwaggerUIBundle({ url: 'module.json' });",
  );
  assert.equal(module.candidates[0].url, `${pageUrl}module.json`);
});

test('a page that only looks like a framework is unresolved without dynamic patterns', async () => {
  const result = await discoverSpecifications(
    {
      url: pageUrl,
      contentType: 'text/html',
      html: '<redoc></redoc><redoc spec-url=""></redoc>',
    },
    { fetcher: noFetch },
  );
  assert.deepEqual(result.frameworks, ['redoc']);
  assert.equal(
    result.diagnostics[0].message,
    'The page looks like redoc, but no specification reference was found in its static HTML or configuration scripts.',
  );
});

test('configuration scripts and files report blocked, unreadable, and non-JSON responses', async () => {
  const { fetcher, fetched } = serving({
    [`${pageUrl}swagger-initializer.js`]: {
      text: `SwaggerUIBundle({ configUrl: 'config-a.json' });
             SwaggerUIBundle({ configUrl: 'config-b.json' });
             SwaggerUIBundle({ configUrl: 'config-c.json' });
             SwaggerUIBundle({ configUrl: 'https://elsewhere.test/config.json' });
             SwaggerUIBundle({ configUrl: 'config-d.json' });`,
    },
    [`${pageUrl}redoc-init.js`]: { ok: false, status: 500, error: 'reset' },
    [`${pageUrl}config-a.json`]: { text: 'not json' },
    [`${pageUrl}config-b.json`]: { text: '"a string"' },
    [`${pageUrl}config-c.json`]: { ok: false, status: 503 },
    [`${pageUrl}config-d.json`]: {
      finalUrl: 'https://docs.example.test/served/config-d.json',
      text: JSON.stringify({
        urls: [
          { url: 'a.json', name: 'A' },
          { url: 'b.json', name: 7 },
          { name: 'no url' },
          null,
        ],
      }),
    },
  });
  const result = await discoverSpecifications(
    {
      url: pageUrl,
      contentType: 'text/html',
      html: `<script src="swagger-initializer.js"></script>
             <script src="swagger-initializer.js"></script>
             <script src="redoc-init.js"></script>
             <script src="https://cdn.elsewhere.test/swagger-config.js"></script>
             <script src="swagger-ui-bundle.js"></script>`,
    },
    { fetcher },
  );
  assert.deepEqual(fetched, [
    `${pageUrl}swagger-initializer.js`,
    `${pageUrl}redoc-init.js`,
    `${pageUrl}config-a.json`,
    `${pageUrl}config-b.json`,
    `${pageUrl}config-c.json`,
    `${pageUrl}config-d.json`,
  ]);
  assert.deepEqual(
    result.diagnostics.map((diagnostic) => diagnostic.message),
    [
      `Configuration script ${pageUrl}redoc-init.js could not be read: reset.`,
      'Configuration script https://cdn.elsewhere.test/swagger-config.js is outside the page origin and openapiDiscovery.allow; it was not read.',
      `Swagger UI configuration ${pageUrl}config-a.json could not be read as JSON.`,
      `Swagger UI configuration ${pageUrl}config-b.json could not be read as JSON.`,
      `Swagger UI configuration ${pageUrl}config-c.json could not be read as JSON.`,
      'Swagger UI configuration https://elsewhere.test/config.json is outside the page origin and openapiDiscovery.allow; it was not read.',
      'The page references 2 specifications; each is registered as its own source snapshot.',
    ],
  );
  assert.deepEqual(
    result.candidates.map((candidate) => [candidate.url, candidate.name]),
    [
      ['https://docs.example.test/served/a.json', 'A'],
      ['https://docs.example.test/served/b.json', undefined],
    ],
  );
});

test('linked specifications outside the boundary are reported and dropped; duplicates collapse', async () => {
  const result = await discoverInline(`
    SwaggerUIBundle({ url: 'openapi.json' });
    SwaggerUIBundle({ url: 'openapi.json' });
    SwaggerUIBundle({ url: 'https://specs.partner.test/v1/openapi.json' });
    SwaggerUIBundle({ url: 'ftp://docs.example.test/openapi.json' });
  `);
  assert.deepEqual(
    result.candidates.map((candidate) => candidate.url),
    [`${pageUrl}openapi.json`],
  );
  assert.deepEqual(
    result.diagnostics.map((diagnostic) => diagnostic.message),
    [
      'The page references 3 specifications; each is registered as its own source snapshot.',
      'Specification https://specs.partner.test/v1/openapi.json is outside the page origin and openapiDiscovery.allow; it was not fetched.',
      'Specification ftp://docs.example.test/openapi.json is outside the page origin and openapiDiscovery.allow; it was not fetched.',
    ],
  );
  const allowed = await discoverSpecifications(
    inline(
      "SwaggerUIBundle({ url: 'https://specs.partner.test/v1/openapi.json' });",
    ),
    { fetcher: noFetch, allow: ['https://specs.partner.test/v1/'] },
  );
  assert.equal(allowed.candidates.length, 1);
  assert.deepEqual(allowed.diagnostics, []);
});

test('the discovery boundary admits the page origin and allow prefixes only', () => {
  const admit = discoveryBoundary(pageUrl, ['https://specs.partner.test/v1/']);
  const outside = 'outside the page origin and openapiDiscovery.allow';
  assert.equal(
    admit('https://docs.example.test/other/openapi.json'),
    undefined,
  );
  assert.equal(admit('https://specs.partner.test/v1/openapi.json'), undefined);
  assert.equal(admit('https://specs.partner.test/v2/openapi.json'), outside);
  assert.equal(admit('file:///etc/passwd'), outside);
  assert.equal(admit('not a url'), outside);
  assert.equal(discoveryBoundary(pageUrl)('https://other.test/'), outside);
});
