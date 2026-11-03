import test from 'node:test';
import assert from 'node:assert/strict';
import {
  checkAcceptanceClassifierConformance,
  checkDocumentationAdapterConformance,
  checkEvidenceProviderConformance,
  checkProbeProviderConformance,
  checkRequestBuilderConformance,
  sha256,
  type AcceptanceClassifierDefinition,
  type ConformanceReport,
  type DocumentationAdapterDefinition,
  type DocumentationContract,
  type EvidenceProviderDefinition,
  type ExtractionResult,
  type ProbeProviderDefinition,
  type RequestBuilderDefinition,
  type SourceInput,
} from '../src/index.js';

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

const page = {
  url: 'https://docs.acme.test/customers',
  contentType: 'text/html',
  html: '<article class="acme-operation" data-verb="GET" data-route="/v1/customers"><h2>Customers</h2><dl><dt data-name="locale" data-in="query" data-type="string" data-example="en-US">Language</dt></dl></article>',
};
const label = page.url;

function catalogInput(text: string): SourceInput {
  return {
    kind: 'acme/catalog',
    document: { locator: 'catalog.txt', revision: sha256(text), text },
  };
}

/** Failed check names mapped to their issues, so a test states both what failed and why. */
function failures(report: ConformanceReport): Record<string, string[]> {
  return Object.fromEntries(
    report.checks
      .filter((check) => !check.passed)
      .map((check) => [check.name, check.issues]),
  );
}

function adapterReturning(
  change: (result: ExtractionResult) => unknown,
): DocumentationAdapterDefinition {
  return {
    ...acme.acmeDocs,
    async extract(input, context) {
      return change(
        await acme.acmeDocs.extract(input, context),
      ) as ExtractionResult;
    },
  };
}

function providerReturning(
  change: (result: ExtractionResult) => ExtractionResult,
): EvidenceProviderDefinition {
  return {
    ...acme.acmeCatalog,
    async extract(input, context) {
      return change(await acme.acmeCatalog.extract(input, context));
    },
  };
}

const itemsContract: DocumentationContract = {
  endpoint: { method: 'GET', path: '/v1/items' },
  parameters: [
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
};

test('the adapter suite reports missing fixtures, unclaimed pages, and throwing extraction', async () => {
  assert.deepEqual(
    failures(await checkDocumentationAdapterConformance(acme.acmeDocs, [])),
    { 'claims-fixtures': ['provide at least one fixture page'] },
  );
  const throwing = {
    ...acme.acmeDocs,
    canHandle: () => false,
    extract: async () => {
      // A plugin may throw a non-Error value; the report still names it.
      throw 'not an error';
    },
  };
  assert.deepEqual(
    failures(await checkDocumentationAdapterConformance(throwing, [{ page }])),
    {
      'claims-fixtures': [`${label}: canHandle does not claim the fixture`],
      deterministic: [`${label}: threw not an error`],
      'valid-output': [`${label}: threw not an error`],
    },
  );
});

test('the adapter suite reports leaked objects, completeness, and provenance defects', async () => {
  const report = async (
    change: (result: ExtractionResult) => unknown,
    expectedOperations?: string[],
  ) =>
    failures(
      await checkDocumentationAdapterConformance(adapterReturning(change), [
        { page, expectedOperations },
      ]),
    );
  assert.deepEqual(
    await report((result) => ({ ...result, extra: new Date(0) })),
    {
      'no-object-leakage': [
        `${label}: extra: Only plain objects may cross an extension boundary, received Date`,
      ],
    },
  );
  assert.deepEqual(
    await report(
      (result) => ({
        ...result,
        operationCandidates: [],
        evidence: [],
        completeness: 'complete',
      }),
      ['operation:get:/v1/customers'],
    ),
    {
      'expected-operations': [
        `${label}: extracted nothing, expected operation:get:/v1/customers`,
      ],
      completeness: [
        `${label}: a result without operations must be unavailable`,
      ],
    },
  );
  assert.deepEqual(
    await report((result) => ({ ...result, completeness: 'unavailable' })),
    {
      completeness: [
        `${label}: a result with operations cannot be unavailable`,
      ],
    },
  );
  const misplaced = await report((result) => ({
    ...result,
    evidence: result.evidence.map((item) => ({
      ...item,
      source: { ...item.source, locator: 'https://elsewhere.test/' },
    })),
  }));
  assert.deepEqual(Object.keys(misplaced), ['provenance']);
  assert.ok(misplaced.provenance.length > 0);
  assert.ok(
    misplaced.provenance.every((issue) =>
      /^https:\/\/docs\.acme\.test\/customers: evidence evidence:\w+ does not point at the page$/.test(
        issue,
      ),
    ),
  );
});

test('the evidence-provider suite reports missing inputs, unclaimed kinds, and invalid output', async () => {
  const inputs = [catalogInput('GET /v1/items')];
  assert.deepEqual(
    failures(
      await checkEvidenceProviderConformance(acme.acmeCatalog, { inputs: [] }),
    ),
    { 'claims-inputs': ['provide at least one input'] },
  );
  assert.deepEqual(
    failures(
      await checkEvidenceProviderConformance(
        {
          ...acme.acmeCatalog,
          sourceKinds: ['acme/other'],
          canHandle: () => false,
          extract: async () => {
            throw new Error('broken');
          },
        },
        { inputs },
      ),
    ),
    {
      'claims-inputs': [
        "input 0: kind acme/catalog is not one of the provider's source kinds",
        'input 0: canHandle does not claim the input',
      ],
      deterministic: ['input 0: threw broken'],
      'valid-output': ['input 0: threw broken'],
    },
  );
  assert.deepEqual(
    failures(
      await checkEvidenceProviderConformance(
        { ...acme.acmeCatalog, name: 'renamed' },
        { inputs },
      ),
    ),
    {
      'valid-output': [
        'input 0: source.provider: Must name the producing provider renamed@1.0.0',
        'input 0: evidence.0.provenance.provider: Must name the producing provider renamed',
        'input 0: evidence.1.provenance.provider: Must name the producing provider renamed',
      ],
    },
  );
  assert.deepEqual(
    failures(
      await checkEvidenceProviderConformance(
        providerReturning((result) => ({
          ...result,
          operationCandidates: result.operationCandidates.map((candidate) => ({
            ...candidate,
            id: 'operation:get:/v1/elsewhere',
          })),
        })),
        { inputs },
      ),
    ),
    {
      'valid-output': [
        'input 0: operationCandidates.0.id: Must equal the normalized operation ID of its endpoint',
      ],
    },
  );
});

test('the evidence-provider suite reports nondeterministic output and shared source IDs', async () => {
  let sequence = 0;
  const counting = providerReturning((result) => {
    sequence += 1;
    return {
      ...result,
      evidence: result.evidence.map((item) => ({
        ...item,
        metadata: { 'acme:sequence': sequence },
      })),
    };
  });
  assert.deepEqual(
    failures(
      await checkEvidenceProviderConformance(counting, {
        inputs: [catalogInput('GET /v1/items')],
      }),
    ),
    { deterministic: ['input 0: two extractions of the same input differ'] },
  );

  const id = 'source:acme-fixed';
  const fixedId = providerReturning((result) => ({
    ...result,
    source: { ...result.source, id },
    diagnostics: result.diagnostics.map((diagnostic) => ({
      ...diagnostic,
      sourceId: id,
    })),
    evidence: result.evidence.map((item) => ({
      ...item,
      source: { ...item.source, sourceId: id },
    })),
  }));
  assert.deepEqual(
    failures(
      await checkEvidenceProviderConformance(fixedId, {
        inputs: [catalogInput('GET /v1/items'), catalogInput('GET /v1/orders')],
      }),
    ),
    {
      'unique-source-identity': [
        `different inputs produced the same source ID ${id}`,
      ],
      coexistence: [
        `Source ID ${id} cannot be reused for a different immutable snapshot`,
      ],
    },
  );
});

test('the request-builder suite reports unclaimed, failing, nondeterministic, and placeholder builds', async () => {
  assert.deepEqual(
    failures(await checkRequestBuilderConformance(acme.acmeRequests, [])),
    { 'claims-cases': ['provide at least one case'] },
  );
  assert.deepEqual(
    failures(
      await checkRequestBuilderConformance(acme.acmeRequests, [
        { contract: { ...itemsContract, endpoint: undefined } },
      ]),
    ),
    {
      'claims-cases': ['case 0 ? ?: canBuild does not claim the case'],
      'valid-request': ['case 0 ? ?: no request was built'],
    },
  );
  const build = (
    name: string,
    run: RequestBuilderDefinition['build'],
  ): RequestBuilderDefinition => ({ ...acme.acmeRequests, name, build: run });
  const cases = [{ contract: itemsContract }];
  const throwing = failures(
    await checkRequestBuilderConformance(
      build('throws', () => {
        throw new Error('cannot build');
      }),
      cases,
    ),
  );
  assert.deepEqual(Object.keys(throwing), ['valid-request']);
  assert.match(
    throwing['valid-request'][0],
    /^case 0 GET \/v1\/items: .*cannot build/,
  );
  let sequence = 0;
  assert.deepEqual(
    failures(
      await checkRequestBuilderConformance(
        build('counting', ({ operation }) => ({
          method: operation.method,
          url: `https://api.conformance.test${operation.path}?n=${(sequence += 1)}`,
        })),
        cases,
      ),
    ),
    { deterministic: ['case 0 GET /v1/items: two builds differ'] },
  );
  assert.deepEqual(
    failures(
      await checkRequestBuilderConformance(
        build('placeholder', ({ operation }) => ({
          method: operation.method,
          url: `https://api.conformance.test${operation.path}?token={{token}}`,
        })),
        cases,
      ),
    ),
    {
      'placeholders-resolved': [
        'case 0 GET /v1/items: the request still contains a placeholder',
      ],
    },
  );
});

test('the classifier suite reports wrong, invalid, nondeterministic, and throwing classifications', async () => {
  let sequence = 0;
  const report = failures(
    await checkAcceptanceClassifierConformance(
      {
        ...acme.acmeEnvelope,
        name: 'erratic',
        classify: ({ operation, response }) => {
          if (response.status === 500) throw new Error('no');
          if (response.status === 201) return { result: 'maybe' } as never;
          sequence += 1;
          return {
            result: 'accepted',
            classification: 'known-success',
            reason: `call ${sequence} for ${operation.id || 'no operation'}`,
            evidence: { status: response.status },
          };
        },
      },
      [
        { response: { status: 200 }, expected: 'rejected' },
        { response: { status: 201 } },
        { response: { status: 500 } },
      ],
      {},
    ),
  );
  assert.deepEqual(report['expected-outcomes'], [
    'sample 0: classified accepted, expected rejected',
    'sample 2: threw no',
  ]);
  assert.deepEqual(report.deterministic, [
    'sample 0: two classifications differ',
  ]);
  assert.deepEqual(report['vocabulary-and-evidence'], [
    'sample 1: result must be accepted, rejected, or unknown, received "maybe"',
    'sample 1: classification must be a short kebab-case label such as "known-success"',
    'sample 1: reason is required',
    'sample 1: evidence must be a non-empty object of the response facts the classification relied on',
  ]);
  assert.deepEqual(report['outcome-coverage'], [
    'no sample produced rejected',
    'no sample produced unknown',
  ]);
});

test('the probe-provider suite reports missing baselines, malformed output, and unbounded probes', async () => {
  assert.deepEqual(
    failures(await checkProbeProviderConformance(acme.acmeLocales, [])),
    { 'produces-probes': ['no case produced a probe'] },
  );
  assert.deepEqual(
    failures(
      await checkProbeProviderConformance(acme.acmeLocales, [
        {
          contract: {
            endpoint: { method: 'GET', path: '/v1/orders/{orderId}' },
            parameters: [
              {
                name: 'orderId',
                location: 'path',
                type: 'string',
                required: true,
              },
            ],
          },
        },
      ]),
    ),
    {
      'produces-probes': [
        'case 0 GET /v1/orders/{orderId}: the contract has no reproducible baseline',
        'no case produced a probe',
      ],
    },
  );
  const generating = (
    name: string,
    generate: ProbeProviderDefinition['generate'],
    maxProbes?: number,
  ): ProbeProviderDefinition => ({
    ...acme.acmeLocales,
    name,
    generate,
    maxProbes,
  });
  const cases = [{ contract: itemsContract }];
  assert.deepEqual(
    failures(
      await checkProbeProviderConformance(
        generating('object', () => ({}) as never),
        cases,
      ),
    ),
    {
      'produces-probes': ['no case produced a probe'],
      'valid-probes': ['case 0 GET /v1/items: generate must return an array'],
    },
  );
  assert.deepEqual(
    failures(
      await checkProbeProviderConformance(
        generating('throws', () => {
          throw new Error('no');
        }),
        cases,
      ),
    ),
    {
      'produces-probes': ['no case produced a probe'],
      'stable-identifiers': ['case 0 GET /v1/items: threw no'],
      'valid-probes': ['case 0 GET /v1/items: threw no'],
    },
  );
  const locales = ['fr-FR', 'de-DE', 'es-ES'].map((locale) => ({
    id: `locale-${locale.toLowerCase()}`,
    reason: 'documented locales',
    basis: { parameters: ['locale'] },
    expectedAcceptance: 'accepted' as const,
    safety: 'read-only' as const,
    change: { query: { locale } },
  }));
  assert.deepEqual(
    failures(
      await checkProbeProviderConformance(
        generating('unbounded', () => locales, 1),
        cases,
        { maxProbesPerProvider: 1 },
      ),
    ),
    {
      bounded: [
        'case 0 GET /v1/items: returned 3 probes, above its own maxProbes 1',
      ],
    },
  );
  assert.deepEqual(
    failures(
      await checkProbeProviderConformance(
        generating('invalid', () => [
          {
            id: 'unsafe',
            reason: 'x',
            basis: { parameters: ['nope'] },
            expectedAcceptance: 'accepted',
            safety: 'unsafe',
            change: { method: 'DELETE' },
          } as never,
        ]),
        cases,
      ),
    ),
    {
      'valid-probes': [
        'case 0 GET /v1/items: probe unsafe: basis parameter "nope" is not documented',
        'case 0 GET /v1/items: probe unsafe: safety must be read-only or state-changing',
        'case 0 GET /v1/items: probe unsafe: unknown change fields: method',
      ],
    },
  );
});
