import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  assertConformance,
  checkAcceptanceClassifierConformance,
  checkDocumentationAdapterConformance,
  checkEvidenceProviderConformance,
  checkProbeProviderConformance,
  checkRequestBuilderConformance,
  defineAcceptanceClassifier,
  defineDocumentationAdapter,
  defineEvidenceProvider,
  defineProbeProvider,
  defineRequestBuilder,
  sha256,
  type AcceptanceClassifierDefinition,
  type DocumentationAdapterDefinition,
  type DocumentationContract,
  type EvidenceProviderDefinition,
  type ExtractionResult,
  type ProbeProviderDefinition,
  type RequestBuilderDefinition,
  type SourceInput,
} from '../src/index.js';
import { normalizeRuntimeEvidence } from '../src/evidence/run-evidence.js';
import { extractSpecification } from '../src/openapi/acquire.js';
import type { TextFetcher } from '../src/openapi/references.js';
import { semanticHtmlAdapter } from '../src/sources/documentation-adapters/semantic-html.js';
import {
  createDefaultProviderRegistry,
  htmlDocumentationSource,
} from '../src/sources/default-registry.js';
import { createHtmlDocumentationProvider } from '../src/sources/providers/html-documentation.js';
import { manualContractProvider } from '../src/sources/providers/manual-contract.js';
import { postmanCollectionProvider } from '../src/sources/providers/postman-collection.js';
import { DeterministicHandlerRegistry } from '../src/sources/registry.js';

interface AcmeModule {
  acmeDocs: DocumentationAdapterDefinition;
  acmeCatalog: EvidenceProviderDefinition;
  acmeRequests: RequestBuilderDefinition;
  acmeEnvelope: AcceptanceClassifierDefinition;
  acmeLocales: ProbeProviderDefinition;
}

const acme = (await import(
  new URL('../../examples/plugins/acme/plugin.mjs', import.meta.url).href
)) as AcmeModule;
const openapiFixtures = fileURLToPath(
  new URL('../../test/fixtures/openapi/', import.meta.url),
);
const capturedAt = '2026-01-01T00:00:00.000Z';
const noNetwork: TextFetcher = async () => {
  throw new Error('no network in conformance tests');
};

const multiOperationPage = {
  url: 'https://docs.acme.test/orders',
  contentType: 'text/html',
  html: `<html><body>
    <article class="acme-operation" data-verb="GET" data-route="/v1/orders"><h2>List orders</h2>
      <dl><dt data-name="limit" data-in="query" data-type="integer" data-required="false" data-example="2" data-max="50">Page size</dt>
      <dt data-name="locale" data-in="query" data-type="string" data-required="false" data-example="en-US">Language</dt></dl>
      <ul><li data-path="result.code" data-type="integer"></li><li data-path="orders" data-type="array"></li></ul></article>
    <article class="acme-operation" data-verb="GET" data-route="/v1/orders/{orderId}"><h2>Get order</h2>
      <dl><dt data-name="orderId" data-in="path" data-type="string" data-required="true" data-example="o-1">Order</dt></dl></article>
  </body></html>`,
};
const singleOperationPage = {
  url: 'https://docs.acme.test/customers',
  contentType: 'text/html',
  html: '<article class="acme-operation" data-verb="GET" data-route="/v1/customers"><h2>Customers</h2><dl><dt data-name="locale" data-in="query" data-type="string" data-example="en-US">Language</dt></dl></article>',
};

function catalogInput(
  text: string,
  configuredSource?: { id: string },
): SourceInput {
  return {
    kind: 'acme/catalog',
    document: { locator: 'catalog.txt', revision: sha256(text), text },
    configuredSource,
  };
}

/** Results of every built-in provider kind for operations the Acme catalog also declares. */
async function coexistingResults(): Promise<ExtractionResult[]> {
  const registry = createDefaultProviderRegistry();
  const html = await registry.extract(
    htmlDocumentationSource({
      url: 'https://docs.acme.test/items',
      contentType: 'text/html',
      html: '<main><h1>Items</h1><pre>GET https://api.acme.test/v1/items?limit=5</pre><table><tr><th>Parameter</th><th>Type</th></tr><tr><td>limit</td><td>integer</td></tr></table></main>',
    }),
    capturedAt,
  );
  const openapi = await extractSpecification(
    {
      location: path.join(openapiFixtures, 'catalog-3.0.yaml'),
      locator: 'fixtures/catalog-3.0.yaml',
    },
    registry,
    noNetwork,
    capturedAt,
  );
  const postman = await postmanCollectionProvider.extract(
    {
      kind: 'collection/postman',
      postmanCollection: {
        name: 'Acme',
        requests: [
          {
            method: 'GET',
            path: '/v1/items',
            parameters: [{ name: 'limit', location: 'query', example: '7' }],
          },
        ],
      },
    },
    { capturedAt },
  );
  const runtime = normalizeRuntimeEvidence(
    { runId: 'run-1', capturedAt, environment: 'https://api.acme.test/' },
    [
      {
        contract: { endpoint: { method: 'GET', path: '/v1/items' } },
        executions: [
          {
            id: 'documented-example-1',
            response: { status: 200, json: { items: [] } },
          },
        ],
        observedShape: {
          successfulJsonExecutions: 1,
          fields: [
            {
              path: 'items',
              types: ['array'],
              observedIn: 1,
              totalExecutions: 1,
            },
          ],
        },
        decisions: [],
      },
    ],
  );
  return [html, openapi, postman, runtime];
}

test('the example plugin documentation adapter passes the adapter conformance suite', async () => {
  const report = await checkDocumentationAdapterConformance(acme.acmeDocs, [
    {
      page: multiOperationPage,
      expectedOperations: [
        'operation:get:/v1/orders',
        'operation:get:/v1/orders/{orderId}',
      ],
    },
    {
      page: singleOperationPage,
      expectedOperations: ['operation:get:/v1/customers'],
    },
  ]);
  assertConformance(report);
  assert.ok(
    report.checks.every((check) => !check.skipped),
    JSON.stringify(report.checks),
  );
});

test('the built-in semantic adapter passes the adapter conformance suite', async () => {
  const page = {
    url: 'https://docs.example.test/multi',
    contentType: 'text/html',
    html: `<main><h1>Multi</h1>
      <section data-method="GET" data-path="/api/a"><h2>A</h2><pre>GET https://api.example.test/api/a?x=1</pre><table><tr><th>Parameter</th><th>Type</th></tr><tr><td>x</td><td>integer</td></tr></table></section>
      <section data-method="GET" data-path="/api/b"><h2>B</h2><pre>GET https://api.example.test/api/b?y=z</pre><table><tr><th>Parameter</th><th>Type</th></tr><tr><td>y</td><td>string</td></tr></table></section></main>`,
  };
  assertConformance(
    await checkDocumentationAdapterConformance(semanticHtmlAdapter, [
      {
        page,
        expectedOperations: ['operation:get:/api/a', 'operation:get:/api/b'],
      },
    ]),
  );
});

test('a third-party evidence provider passes alongside built-in HTML, OpenAPI, collection, and runtime providers', async () => {
  const coexisting = await coexistingResults();
  assert.deepEqual(
    coexisting.map((result) => result.source.kind),
    [
      'documentation/html',
      'openapi/document',
      'collection/postman',
      'runtime/http',
    ],
  );
  const report = await checkEvidenceProviderConformance(acme.acmeCatalog, {
    inputs: [
      catalogInput(
        'GET /v1/items limit:integer locale:string\nGET /v1/items/{itemId} itemId:string!',
      ),
      catalogInput('POST /v1/orders', { id: 'orders-catalog' }),
    ],
    coexisting,
  });
  assertConformance(report);
  assert.ok(report.checks.every((check) => !check.skipped));
});

test('built-in providers pass the evidence-provider conformance suite', async () => {
  const adapters = new DeterministicHandlerRegistry<
    never,
    typeof semanticHtmlAdapter
  >().register(semanticHtmlAdapter, 'fallback');
  const htmlProvider = createHtmlDocumentationProvider(adapters as never);
  assertConformance(
    await checkEvidenceProviderConformance(htmlProvider, {
      inputs: [htmlDocumentationSource(multiOperationPage)],
    }),
  );

  assertConformance(
    await checkEvidenceProviderConformance(postmanCollectionProvider, {
      inputs: [
        {
          kind: 'collection/postman',
          postmanCollection: {
            name: 'Acme',
            requests: [
              {
                method: 'GET',
                path: '/v1/items',
                parameters: [
                  { name: 'limit', location: 'query', example: '7' },
                ],
              },
            ],
          },
        },
      ],
    }),
  );

  assertConformance(
    await checkEvidenceProviderConformance(manualContractProvider, {
      inputs: [
        {
          kind: 'manual/contract',
          manualContract: {
            locator: 'contract.json',
            revision: sha256('contract'),
            document: {
              schemaVersion: '1.0.0',
              operations: [
                {
                  endpoint: { method: 'GET', path: '/v1/items' },
                  parameters: [
                    { name: 'limit', location: 'query', type: 'integer' },
                  ],
                },
              ],
            } as never,
          },
        },
      ],
    }),
  );

  const openapiProvider = {
    name: 'openapi-document',
    version: '1.0.0',
    canHandle: () => true,
    extract: async (_input: SourceInput, context: { capturedAt: string }) =>
      extractSpecification(
        {
          location: path.join(openapiFixtures, 'catalog-3.0.yaml'),
          locator: 'fixtures/catalog-3.0.yaml',
        },
        createDefaultProviderRegistry(),
        noNetwork,
        context.capturedAt,
      ),
  };
  assertConformance(
    await checkEvidenceProviderConformance(openapiProvider, {
      inputs: [{ kind: 'openapi/document' }],
    }),
  );

  const runtimeProvider = {
    name: 'runtime-http',
    version: '1.0.0',
    canHandle: () => true,
    extract: async (_input: SourceInput, context: { capturedAt: string }) =>
      normalizeRuntimeEvidence(
        {
          runId: 'run-1',
          capturedAt: context.capturedAt,
          environment: 'https://api.acme.test/',
        },
        [
          {
            contract: { endpoint: { method: 'GET', path: '/v1/items' } },
            executions: [],
            observedShape: {
              successfulJsonExecutions: 1,
              fields: [
                {
                  path: 'items',
                  types: ['array'],
                  observedIn: 1,
                  totalExecutions: 1,
                },
              ],
            },
            decisions: [],
          },
        ],
      ),
  };
  assertConformance(
    await checkEvidenceProviderConformance(runtimeProvider, {
      inputs: [{ kind: 'runtime/http' }],
    }),
  );
});

const ordersContract: DocumentationContract = {
  documentationUrl: multiOperationPage.url,
  endpoint: { method: 'GET', path: '/v1/orders' },
  parameters: [
    {
      name: 'limit',
      location: 'query',
      type: 'integer',
      required: false,
      example: 2,
      max: 50,
      allowedValues: [],
    },
    {
      name: 'locale',
      location: 'query',
      type: 'string',
      required: false,
      example: 'en-US',
      allowedValues: [],
    },
  ],
  sampleRequests: [],
  sampleResponses: [],
  documentedResponseFields: [],
};
const orderContract: DocumentationContract = {
  endpoint: { method: 'GET', path: '/v1/orders/{orderId}' },
  parameters: [
    {
      name: 'orderId',
      location: 'path',
      type: 'string',
      required: true,
      example: 'o-1',
      allowedValues: [],
    },
  ],
  sampleRequests: [],
  sampleResponses: [],
  documentedResponseFields: [],
};

test('the example plugin request builder passes the request-builder conformance suite', async () => {
  assertConformance(
    await checkRequestBuilderConformance(acme.acmeRequests, [
      { contract: ordersContract },
      { contract: orderContract },
      {
        contract: {
          ...ordersContract,
          endpoint: { method: 'DELETE', path: '/v1/orders/{orderId}' },
          parameters: orderContract.parameters,
        },
      },
    ]),
  );
});

test('the example plugin classifier passes the classifier conformance suite', async () => {
  assertConformance(
    await checkAcceptanceClassifierConformance(acme.acmeEnvelope, [
      {
        response: { status: 200, json: { result: { code: 0 } } },
        expected: 'accepted',
      },
      {
        response: { status: 200, json: { result: { code: 42 } } },
        expected: 'rejected',
      },
      { response: { status: 200, json: { orders: [] } }, expected: 'unknown' },
    ]),
  );
});

test('the example plugin probe provider passes the probe-provider conformance suite', async () => {
  assertConformance(
    await checkProbeProviderConformance(acme.acmeLocales, [
      { contract: ordersContract },
      { contract: orderContract },
    ]),
  );
});

test('conformance reports name the checks a non-conforming extension fails', async () => {
  let extractionSequence = 0;
  const leakyAdapter = defineDocumentationAdapter({
    ...acme.acmeDocs,
    async extract(page, context) {
      const result = await acme.acmeDocs.extract(page, {
        ...context,
        configuredSource: undefined,
      });
      extractionSequence += 1;
      return {
        ...result,
        evidence: result.evidence.map((item) => ({
          ...item,
          provenance: {
            ...item.provenance,
            capturedAt: `2026-01-01T00:00:00.${String(extractionSequence).padStart(3, '0')}Z`,
          },
        })),
        completeness: 'complete',
        diagnostics: [
          { code: 'ACME_GUESS', severity: 'warning', message: 'Guessed.' },
        ],
      };
    },
  });
  const adapterReport = await checkDocumentationAdapterConformance(
    leakyAdapter,
    [
      {
        page: singleOperationPage,
        expectedOperations: [
          'operation:get:/v1/customers',
          'operation:get:/v1/other',
        ],
      },
    ],
  );
  assert.equal(adapterReport.passed, false);
  const failedAdapterChecks = adapterReport.checks
    .filter((check) => !check.passed)
    .map((check) => check.name)
    .sort();
  assert.deepEqual(failedAdapterChecks, [
    'completeness',
    'configured-source',
    'deterministic',
    'expected-operations',
    'multiple-operations',
  ]);
  assert.throws(
    () => assertConformance(adapterReport),
    /documentation adapter acme-docs failed conformance/,
  );

  const renamed = defineDocumentationAdapter({
    ...acme.acmeDocs,
    name: 'renamed-docs',
  });
  const renamedReport = await checkDocumentationAdapterConformance(renamed, [
    { page: singleOperationPage },
  ]);
  assert.match(
    renamedReport.checks.find((check) => check.name === 'valid-output')
      ?.issues[0] ?? '',
    /Must name the producing adapter renamed-docs/,
  );

  const timeBoundProvider = defineEvidenceProvider({
    ...acme.acmeCatalog,
    name: 'acme-catalog',
    async extract(input, context) {
      const result = await acme.acmeCatalog.extract(input, context);
      return {
        ...result,
        source: {
          ...result.source,
          id: `${result.source.id}:${context.capturedAt}`,
        },
        diagnostics: result.diagnostics.map((diagnostic) => ({
          ...diagnostic,
          sourceId: `${diagnostic.sourceId}:${context.capturedAt}`,
        })),
        evidence: result.evidence.map((item) => ({
          ...item,
          source: {
            ...item.source,
            sourceId: `${item.source.sourceId}:${context.capturedAt}`,
          },
          metadata: { 'acme:authority': 'primary' },
        })),
      };
    },
  });
  const providerReport = await checkEvidenceProviderConformance(
    timeBoundProvider,
    { inputs: [catalogInput('GET /v1/items')] },
  );
  assert.deepEqual(
    providerReport.checks
      .filter((check) => !check.passed)
      .map((check) => check.name)
      .sort(),
    ['no-implicit-authority', 'stable-source-identity'],
  );

  const sloppyBuilder = defineRequestBuilder({
    ...acme.acmeRequests,
    name: 'sloppy',
    build: ({ operation }) => ({
      method: operation.method,
      url: `https://api.conformance.test${operation.path}`,
    }),
  });
  const builderReport = await checkRequestBuilderConformance(sloppyBuilder, [
    { contract: orderContract },
  ]);
  assert.match(
    builderReport.checks
      .find((check) => check.name === 'valid-request')
      ?.issues.join('\n') ?? '',
    /Path template is not filled/,
  );

  const narrowClassifier = defineAcceptanceClassifier({
    ...acme.acmeEnvelope,
    name: 'narrow',
    classify: ({ response }) => {
      if (!response.json) throw new Error('cannot read non-JSON');
      return acme.acmeEnvelope.classify({ response } as never);
    },
  });
  const classifierReport = await checkAcceptanceClassifierConformance(
    narrowClassifier,
    [
      {
        response: { status: 200, json: { result: { code: 0 } } },
        expected: 'accepted',
      },
    ],
  );
  assert.deepEqual(
    classifierReport.checks
      .filter((check) => !check.passed)
      .map((check) => check.name)
      .sort(),
    ['malformed-responses', 'outcome-coverage'],
  );

  const unstableProbes = defineProbeProvider({
    ...acme.acmeLocales,
    name: 'unstable',
    maxProbes: undefined,
    generate: () => [
      {
        id: `locale-${Math.random().toString(36).slice(2, 8)}`,
        reason: 'random',
        basis: { parameters: ['locale'] },
        expectedAcceptance: 'accepted',
        safety: 'read-only',
        change: { query: { locale: 'xx' } },
      },
    ],
  });
  const probeReport = await checkProbeProviderConformance(unstableProbes, [
    { contract: ordersContract },
  ]);
  assert.deepEqual(
    probeReport.checks
      .filter((check) => !check.passed)
      .map((check) => check.name),
    ['stable-identifiers'],
  );
});

test('the adapter helper reports malformed extraction output as failed checks instead of throwing', async () => {
  const incomplete = {
    name: 'incomplete-adapter',
    version: '1.0.0',
    canHandle: () => true,
    extract: async () => ({ bad: true }),
  } as unknown as DocumentationAdapterDefinition;
  const page = {
    url: 'http://127.0.0.1/docs',
    html: '<main>Static fixture</main>',
    contentType: 'text/html',
  };
  const report = await checkDocumentationAdapterConformance(incomplete, [
    { page },
    { page, expectedOperations: ['operation:get:/a', 'operation:get:/b'] },
  ]);
  assert.equal(report.passed, false);
  const failed = new Map(
    report.checks
      .filter((check) => !check.passed)
      .map((check) => [check.name, check.issues]),
  );
  assert.ok(
    failed.get('valid-output')?.length,
    'the boundary violation is reported under valid-output',
  );
  assert.ok(
    failed.has('multiple-operations'),
    'later checks still run against the malformed result',
  );
  await assert.rejects(
    async () => assertConformance(report),
    /incomplete-adapter failed conformance/,
  );
});
