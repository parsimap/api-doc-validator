import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { discoverSpecifications } from '../src/openapi/discovery.js';
import { extractDocumentationPage } from '../src/openapi/discovered-sources.js';
import type { TextFetcher } from '../src/openapi/references.js';
import { documentationSourceInput } from '../src/acquisition.js';
import { createDefaultProviderRegistry } from '../src/sources/default-registry.js';
import type { ResolvedSourceConfig } from '../src/configuration/model.js';

const fixtures = fileURLToPath(
  new URL('../../test/fixtures/discovery/', import.meta.url),
);
const pageBase = 'https://docs.example.test/api/reference/';
const capturedAt = '2026-10-25T10:00:00.000Z';

async function page(file: string) {
  return {
    url: `${pageBase}${file}`,
    contentType: 'text/html',
    html: await fs.readFile(path.join(fixtures, file), 'utf8'),
  };
}

/** Serves fixture files and a small specification; records every fetched URL. */
function fixtureFetcher(fetched: string[] = []): TextFetcher {
  return async (url) => {
    fetched.push(url);
    if (url === `${pageBase}swagger-initializer.js`)
      return {
        ok: true,
        status: 200,
        finalUrl: url,
        text: await fs.readFile(
          path.join(fixtures, 'swagger-initializer.js'),
          'utf8',
        ),
      };
    if (url === 'https://docs.example.test/v3/api-docs/swagger-config')
      return {
        ok: true,
        status: 200,
        finalUrl: url,
        text: JSON.stringify({ url: '/v3/api-docs', validatorUrl: '' }),
      };
    if (
      /\/(?:specs\/)?(?:openapi|v1|v2)\.(?:json|yaml)$/.test(url) ||
      url.endsWith('/v3/api-docs')
    ) {
      return {
        ok: true,
        status: 200,
        finalUrl: url,
        text: JSON.stringify({
          openapi: '3.0.3',
          info: { title: 'Fetched', version: '1' },
          paths: {
            '/widgets': {
              get: { responses: { '200': { description: 'OK' } } },
            },
          },
        }),
      };
    }
    return { ok: false, status: 404, finalUrl: url, error: 'not found' };
  };
}

test('finds a relative Swagger UI specification URL in an inline bootstrap', async () => {
  const result = await discoverSpecifications(
    await page('swagger-inline.html'),
    { fetcher: fixtureFetcher() },
  );
  assert.deepEqual(result.frameworks, ['swagger-ui']);
  assert.deepEqual(
    result.candidates.map((candidate) => [
      candidate.mode,
      candidate.url,
      candidate.pattern,
    ]),
    [
      [
        'linked',
        'https://docs.example.test/api/specs/openapi.yaml',
        'SwaggerUIBundle.url',
      ],
    ],
  );
  assert.deepEqual(result.diagnostics, []);
});

test('reads swagger-initializer.js and reports multiple candidate specifications', async () => {
  const fetched: string[] = [];
  const result = await discoverSpecifications(
    await page('swagger-initializer.html'),
    { fetcher: fixtureFetcher(fetched) },
  );
  assert.deepEqual(
    fetched,
    [`${pageBase}swagger-initializer.js`],
    'only the configuration script is read; bundles are not',
  );
  assert.deepEqual(
    result.candidates.map((candidate) => [
      candidate.url,
      candidate.name,
      candidate.foundIn,
    ]),
    [
      [
        `${pageBase}specs/v1.json`,
        'Version 1',
        `${pageBase}swagger-initializer.js`,
      ],
      [
        'https://docs.example.test/api/specs/v2.json',
        'Version 2',
        `${pageBase}swagger-initializer.js`,
      ],
    ],
  );
  assert.ok(
    result.diagnostics.some(
      (diagnostic) =>
        diagnostic.code === 'OPENAPI_DISCOVERY_MULTIPLE_CANDIDATES',
    ),
  );
});

test('extracts an embedded Swagger UI specification object', async () => {
  const result = await discoverSpecifications(
    await page('swagger-embedded.html'),
    { fetcher: fixtureFetcher() },
  );
  assert.equal(result.candidates.length, 1);
  assert.equal(result.candidates[0].mode, 'embedded');
  assert.equal(
    (result.candidates[0].document as Record<string, any>).info.title,
    'Embedded',
  );
});

test('follows a Swagger UI configUrl to the specification location', async () => {
  const result = await discoverSpecifications(
    await page('swagger-config-url.html'),
    { fetcher: fixtureFetcher() },
  );
  assert.deepEqual(
    result.candidates.map((candidate) => [candidate.url, candidate.pattern]),
    [['https://docs.example.test/v3/api-docs', 'configUrl.url']],
  );
});

test('Redoc spec-url, Redoc.init, and bundled redoc state are discovered', async () => {
  const element = await discoverSpecifications(
    await page('redoc-element.html'),
    { fetcher: fixtureFetcher() },
  );
  assert.deepEqual(
    element.candidates.map((candidate) => [
      candidate.framework,
      candidate.url,
      candidate.pattern,
    ]),
    [
      [
        'redoc',
        'https://docs.example.test/api/specs/openapi.yaml',
        'redoc[spec-url]',
      ],
    ],
  );
  const init = await discoverSpecifications(await page('redoc-init.html'), {
    fetcher: fixtureFetcher(),
  });
  assert.deepEqual(
    init.candidates.map((candidate) => candidate.url),
    [`${pageBase}openapi.json`],
  );
  const bundled = await discoverSpecifications(
    await page('redoc-bundled.html'),
    { fetcher: fixtureFetcher() },
  );
  assert.equal(bundled.candidates[0].mode, 'embedded');
  assert.equal(bundled.candidates[0].pattern, '__redoc_state.spec.data');
});

test('GitBook OpenAPI source links are discovered without treating the page as Docusaurus', async () => {
  const result = await discoverSpecifications(
    {
      url: `${pageBase}gitbook.html`,
      html: `<main><div class="openapi-operation openapi-block"></div>
        <a href="./openapi-spec.yml">openapi-spec.yml</a></main>`,
    },
    { fetcher: fixtureFetcher() },
  );
  assert.deepEqual(result.frameworks, ['gitbook']);
  assert.deepEqual(
    result.candidates.map((candidate) => [
      candidate.framework,
      candidate.url,
      candidate.pattern,
    ]),
    [['gitbook', `${pageBase}openapi-spec.yml`, 'GitBook OpenAPI source link']],
  );
});

test('client-only bootstrap values produce an actionable diagnostic', async () => {
  const result = await discoverSpecifications(
    await page('swagger-dynamic.html'),
    { fetcher: fixtureFetcher() },
  );
  assert.deepEqual(result.candidates, []);
  const [diagnostic] = result.diagnostics;
  assert.equal(diagnostic.code, 'OPENAPI_DISCOVERY_UNRESOLVED');
  assert.match(diagnostic.message, /computed in the browser/);
  assert.match(diagnostic.suggestion ?? '', /openapi\/document source/);
});

test('specifications on other origins are fetched only when allowed', async () => {
  const blocked = await discoverSpecifications(
    await page('swagger-cross-origin.html'),
    { fetcher: fixtureFetcher() },
  );
  assert.deepEqual(blocked.candidates, []);
  assert.ok(
    blocked.diagnostics.some(
      (diagnostic) => diagnostic.code === 'OPENAPI_DISCOVERY_BLOCKED',
    ),
  );
  const allowed = await discoverSpecifications(
    await page('swagger-cross-origin.html'),
    {
      fetcher: fixtureFetcher(),
      allow: ['https://specs.example.test/public/'],
    },
  );
  assert.deepEqual(
    allowed.candidates.map((candidate) => candidate.url),
    ['https://specs.example.test/public/openapi.json'],
  );
});

test('allow entries match hosts and path segments, not string prefixes', async () => {
  const spoof = (url: string) => ({
    url: `${pageBase}spoof.html`,
    html: `<div id="swagger-ui"></div><script>SwaggerUIBundle({ url: "${url}" });</script>`,
  });
  const fetched: string[] = [];
  const allow = [
    'https://trusted.example',
    'https://specs.example.test/public',
  ];
  for (const url of [
    'https://trusted.example.evil.test/openapi.json',
    'https://specs.example.test/publicity/openapi.json',
    'http://trusted.example/openapi.json',
  ]) {
    const result = await discoverSpecifications(spoof(url), {
      fetcher: fixtureFetcher(fetched),
      allow,
    });
    assert.deepEqual(result.candidates, [], `${url} must not be admitted`);
    assert.ok(
      result.diagnostics.some(
        (diagnostic) => diagnostic.code === 'OPENAPI_DISCOVERY_BLOCKED',
      ),
    );
  }
  for (const url of [
    'https://trusted.example/openapi.json',
    'https://specs.example.test/public/v1/openapi.json',
  ]) {
    const result = await discoverSpecifications(spoof(url), {
      fetcher: fixtureFetcher(fetched),
      allow,
    });
    assert.deepEqual(
      result.candidates.map((candidate) => candidate.url),
      [url],
    );
  }
  assert.deepEqual(fetched, []);
});

test('ordinary documentation pages are not treated as specification shells', async () => {
  const result = await discoverSpecifications(
    {
      url: 'https://docs.example.test/guide',
      html: '<main><h1>Guide</h1><pre>GET https://api.example.test/items</pre></main>',
    },
    { fetcher: fixtureFetcher() },
  );
  assert.deepEqual(result, { frameworks: [], candidates: [], diagnostics: [] });
});

function htmlSource(
  settings: Partial<ResolvedSourceConfig> = {},
): ResolvedSourceConfig {
  return {
    id: 'docs',
    kind: 'documentation/html',
    location: 'https://docs.example.test/',
    configuredLocation: 'https://docs.example.test/',
    provider: 'html-documentation',
    ...settings,
  };
}

test('registers the page and the discovered specification as related, distinct snapshots', async () => {
  const registry = createDefaultProviderRegistry();
  const bundled = await page('redoc-bundled.html');
  const source = htmlSource();
  const extraction = await extractDocumentationPage(
    source,
    bundled,
    documentationSourceInput(source, bundled),
    registry,
    fixtureFetcher(),
    capturedAt,
  );
  const [specification] = extraction.specifications;
  assert.equal(specification.source.kind, 'openapi/document');
  assert.equal(
    specification.source.locator,
    `${pageBase}redoc-bundled.html#embedded-specification-1`,
  );
  assert.deepEqual(
    specification.operationCandidates.map((candidate) => candidate.id),
    ['operation:get:/status'],
  );
  assert.deepEqual(specification.source.lineage, [
    { relation: 'member-of', sourceId: 'docs' },
    { relation: 'discovered-from', sourceId: extraction.page.source.id },
  ]);
  assert.deepEqual(extraction.page.source.lineage, [
    { relation: 'member-of', sourceId: 'docs' },
    { relation: 'generated-from', sourceId: specification.source.id },
  ]);
  // The pre-rendered Redoc DOM is not scraped: no candidates or evidence come from the page.
  assert.deepEqual(extraction.page.operationCandidates, []);
  assert.deepEqual(extraction.page.evidence, []);
  assert.ok(
    extraction.page.diagnostics.some(
      (diagnostic) =>
        diagnostic.code === 'HTML_EXTRACTION_DEFERRED_TO_SPECIFICATION',
    ),
  );

  const withHtml = await extractDocumentationPage(
    htmlSource({ openapiDiscovery: { extractHtml: true } }),
    bundled,
    documentationSourceInput(source, bundled),
    registry,
    fixtureFetcher(),
    capturedAt,
  );
  assert.ok(
    withHtml.page.source.lineage?.some(
      (entry) => entry.relation === 'generated-from',
    ),
  );
  assert.ok(
    !withHtml.page.diagnostics.some(
      (diagnostic) =>
        diagnostic.code === 'HTML_EXTRACTION_DEFERRED_TO_SPECIFICATION',
    ),
  );

  const disabled = await extractDocumentationPage(
    htmlSource({ openapiDiscovery: { enabled: false } }),
    bundled,
    documentationSourceInput(source, bundled),
    registry,
    fixtureFetcher(),
    capturedAt,
  );
  assert.deepEqual(disabled.specifications, []);
});

test('renderer-independent references are discovered on any page (#181)', async () => {
  const discover = (html: string) =>
    discoverSpecifications(
      { url: 'https://docs.example.test/guide', html },
      { fetcher: fixtureFetcher() },
    );
  const declared = await discover(
    '<head><link rel="alternate" type="application/vnd.oai.openapi+json;version=3.1" href="/specs/openapi.json"></head><main><h1>Guide</h1></main>',
  );
  assert.deepEqual(declared.frameworks, []);
  assert.deepEqual(
    declared.candidates.map((candidate) => [
      candidate.framework,
      candidate.url,
      candidate.confidence,
    ]),
    [['generic', 'https://docs.example.test/specs/openapi.json', undefined]],
  );

  const anchor = await discover(
    '<main><a href="/openapi.json">Download the OpenAPI specification</a><a href="https://other.example.test/swagger.yaml">elsewhere</a><a href="/openapi-guide">guide</a></main>',
  );
  assert.deepEqual(
    anchor.candidates.map((candidate) => [
      candidate.framework,
      candidate.url,
      candidate.confidence,
    ]),
    [['generic', 'https://docs.example.test/openapi.json', 'filename']],
  );

  for (const html of [
    '<link rel="alternate" type="application/json" href="/openapi.json">',
    '<link rel="stylesheet" type="application/vnd.oai.openapi" href="/openapi.json">',
  ])
    assert.deepEqual((await discover(html)).candidates, [], html);

  // A renderer's own candidate for the same URL is kept instead of a generic duplicate.
  const gitBook = await discover(
    '<div class="openapi-operation openapi-block"></div><a href="/openapi.json">OpenAPI</a>',
  );
  assert.deepEqual(
    gitBook.candidates.map((candidate) => candidate.framework),
    ['gitbook'],
  );
});

test('a file-name candidate is used only when it reads as OpenAPI (#181)', async () => {
  const registry = createDefaultProviderRegistry();
  const source = htmlSource();
  const extract = async (html: string) => {
    const guide = { url: 'https://docs.example.test/guide', html };
    return extractDocumentationPage(
      source,
      guide,
      documentationSourceInput(source, guide),
      registry,
      fixtureFetcher(),
      capturedAt,
    );
  };
  const accepted = await extract(
    '<main><a href="/openapi.json">OpenAPI</a></main>',
  );
  assert.deepEqual(
    accepted.specifications.flatMap((result) =>
      result.operationCandidates.map((candidate) => candidate.id),
    ),
    ['operation:get:/widgets'],
  );
  // The page only links to the specification, so its own HTML is still extracted.
  assert.ok(
    !accepted.page.diagnostics.some(
      (diagnostic) =>
        diagnostic.code === 'HTML_EXTRACTION_DEFERRED_TO_SPECIFICATION',
    ),
  );
  assert.ok(
    !accepted.page.source.lineage?.some(
      (entry) => entry.relation === 'generated-from',
    ),
  );
  assert.deepEqual(accepted.specifications[0].source.lineage?.at(-1), {
    relation: 'discovered-from',
    sourceId: accepted.page.source.id,
  });

  const page =
    '<main><h1>Items</h1><pre>GET https://api.example.test/items</pre><a href="/swagger.json">Swagger</a></main>';
  const rejected = await extract(page);
  assert.deepEqual(rejected.specifications, []);
  assert.ok(
    rejected.page.diagnostics.some(
      (diagnostic) =>
        diagnostic.code === 'OPENAPI_DISCOVERY_CANDIDATE_REJECTED',
    ),
  );
  assert.ok(
    !rejected.page.diagnostics.some(
      (diagnostic) =>
        diagnostic.code === 'HTML_EXTRACTION_DEFERRED_TO_SPECIFICATION',
    ),
  );
  assert.deepEqual(
    rejected.page.operationCandidates.map((candidate) => candidate.id),
    ['operation:get:/items'],
  );
});
