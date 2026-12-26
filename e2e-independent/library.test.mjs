import test from 'node:test';
import assert from 'node:assert/strict';
import * as api from '@parsi_map/api-doc-validator';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { ROOT, ORIGINS, writeJson, SUITE } from './harness.mjs';
import { normalizedContract } from './cases-artifacts.mjs';

const records = [];
const minimalProjection = () => ({
  schemaVersion: '1.1.0',
  stage: 'planning',
  operation: {
    id: 'operation:get:/widgets',
    method: 'GET',
    path: '/widgets',
    evidenceIds: ['evidence:independent'],
  },
  parameters: [],
  requestExamples: [],
  response: { examples: [], fields: [] },
  semanticAssertions: [],
  completeness: Object.fromEntries(
    ['parameters', 'responses', 'semantics'].map((key) => [
      key,
      { status: 'unavailable', evidenceIds: ['evidence:independent'] },
    ]),
  ),
  behavioralStatements: [],
  referencedUrls: [],
  sourceEvidenceIds: ['evidence:independent'],
  reconciliationBasis: [],
  unresolvedClaimGroupIds: [],
});
test('IA-054 compatible optional projection fields are tolerated', () => {
  const contract = minimalProjection();
  assert.deepEqual(api.validateEndpointContract(contract), []);
  contract.futureOptional = { annotation: 'independent' };
  assert.deepEqual(api.validateEndpointContract(contract), []);
  records.push({ name: 'projection-compatible-addition', passed: true });
});
test('IA-054 invalid core projection semantics are rejected separately', () => {
  for (const [name, change] of [
    [
      'method',
      (c) => {
        c.operation.method = 'FETCH';
      },
    ],
    [
      'path',
      (c) => {
        c.operation.path = 'relative';
      },
    ],
    [
      'version',
      (c) => {
        c.schemaVersion = '999.0.0';
      },
    ],
    [
      'location',
      (c) => {
        c.parameters = [
          {
            name: 'limit',
            location: 'query',
            type: 'integer',
            evidenceIds: ['evidence:independent'],
          },
        ];
        assert.deepEqual(api.validateEndpointContract(c), []);
        c.parameters[0].location = 'somewhere';
      },
    ],
  ]) {
    const contract = minimalProjection();
    assert.deepEqual(api.validateEndpointContract(contract), []);
    change(contract);
    assert(api.validateEndpointContract(contract).length > 0, name);
  }
  records.push({ name: 'projection-invalid-core', passed: true });
});
function resultFor(kind, input, context, adapter) {
  const source = api.createSourceDescriptor({
    kind,
    locator: input.document?.locator ?? input.url,
    revision: { text: input.document?.text ?? input.html },
    capturedAt: context.capturedAt,
    provider: {
      name: adapter ? 'html-documentation' : 'independent-library-provider',
      version: '1.0.0',
    },
    configuredSource: input.configuredSource ?? context.configuredSource,
  });
  const operations = JSON.parse(input.document?.text ?? input.html);
  const declared = operations.map((contract) =>
    api.declaredContractEvidence({
      source,
      contract,
      ...(adapter ? { adapter } : {}),
    }),
  );
  return {
    source,
    operationCandidates: declared.map((x) => x.candidate),
    evidence: declared.flatMap((x) => x.evidence),
    diagnostics: [],
    completeness: 'complete',
  };
}
const adapter = api.defineDocumentationAdapter({
  name: 'independent-library-adapter',
  version: '1.0.0',
  canHandle: () => true,
  extract: async (page, context) =>
    resultFor(
      'documentation/html',
      page,
      context,
      'independent-library-adapter',
    ),
});
const provider = api.defineEvidenceProvider({
  name: 'independent-library-provider',
  version: '1.0.0',
  sourceKinds: ['independent/library'],
  canHandle: () => true,
  extract: (input, context) => resultFor(input.kind, input, context),
});
const builder = api.defineRequestBuilder({
  name: 'independent-library-builder',
  version: '1.0.0',
  canBuild: () => true,
  build(input) {
    return {
      method: input.operation.method,
      url: new URL('/widgets', input.context.apiBaseUrl ?? ORIGINS.api).href,
    };
  },
});
const classifier = api.defineAcceptanceClassifier({
  name: 'independent-library-classifier',
  version: '1.0.0',
  classify({ response }) {
    return {
      result:
        response.status >= 500
          ? 'unknown'
          : response.status >= 400
            ? 'rejected'
            : 'accepted',
      classification: 'independent-result',
      reason: 'Independent HTTP fixture',
      evidence: { status: response.status },
    };
  },
});
const probe = api.defineProbeProvider({
  name: 'independent-library-probe',
  version: '1.0.0',
  maxProbes: 1,
  generate() {
    return [
      {
        id: 'variant',
        reason: 'Documented variation',
        basis: { examples: [0] },
        expectedAcceptance: 'accepted',
        safety: 'read-only',
        change: { query: { variant: 'yes' } },
      },
    ];
  },
});
const pages = [
  {
    url: `${ORIGINS.docs}/single`,
    html: JSON.stringify([normalizedContract()]),
    contentType: 'text/html',
  },
  {
    url: `${ORIGINS.docs}/multiple`,
    html: JSON.stringify([
      normalizedContract(),
      normalizedContract({
        endpoint: { method: 'GET', path: '/other' },
        sampleRequests: [{ url: `${ORIGINS.api}/other` }],
      }),
    ]),
    contentType: 'text/html',
  },
];
const inputs = [1, 2].map((n) => ({
  kind: 'independent/library',
  document: {
    locator: `${ORIGINS.docs}/input${n}.json`,
    revision: String(n),
    mediaType: 'application/json',
    text: JSON.stringify([normalizedContract()]),
  },
}));
async function record(name, run) {
  const report = await run();
  records.push({ name, ...report });
  assert.equal(report.passed, true, JSON.stringify(report));
  api.assertConformance(report);
}

test('IA-076 public package runtime exports match dedicated reference', async () => {
  const doc = await readFile(path.join(ROOT, 'docs/extension-api.md'), 'utf8');
  const section = doc
    .split('## Package root exports')[1]
    .split('Types exported')[0];
  const names = [...section.matchAll(/^\| `([^`]+)` \|/gm)].map((m) => m[1]);
  assert(names.length > 20);
  for (const name of names)
    assert(name in api, `Missing documented export ${name}`);
  assert.equal(api.EXTENSION_API_VERSION, '1.0.0');
});
test('IA-077 adapter conformance including multiple operations', () =>
  record('adapter', () =>
    api.checkDocumentationAdapterConformance(
      adapter,
      pages.map((page) => ({
        page,
        expectedOperations: JSON.parse(page.html).map((c) =>
          api.operationId(c.endpoint.method, c.endpoint.path),
        ),
      })),
    ),
  ));
test('IA-077 provider conformance with coexistence', async () => {
  const coexisting = await adapter.extract(pages[0], {
    capturedAt: '2026-10-27T00:00:00Z',
    provider: { name: 'html-documentation', version: '1.0.0' },
  });
  await record('provider', () =>
    api.checkEvidenceProviderConformance(provider, {
      inputs,
      coexisting: [coexisting],
    }),
  );
});
test('IA-077 builder conformance', () =>
  record('builder', () =>
    api.checkRequestBuilderConformance(builder, [
      { contract: normalizedContract() },
      {
        contract: normalizedContract({
          endpoint: { method: 'POST', path: '/widgets' },
        }),
      },
    ]),
  ));
test('IA-077 classifier conformance', () =>
  record('classifier', () =>
    api.checkAcceptanceClassifierConformance(
      classifier,
      [
        { response: { status: 200, json: { ok: true } }, expected: 'accepted' },
        {
          response: { status: 400, json: { error: true } },
          expected: 'rejected',
        },
        { response: { status: 503 }, expected: 'unknown' },
      ],
      normalizedContract(),
    ),
  ));
test('IA-077 probe conformance', () =>
  record('probe', () =>
    api.checkProbeProviderConformance(
      probe,
      [{ contract: normalizedContract() }],
      { maxProbesPerProvider: 1 },
    ),
  ));
const badAdapter = { ...adapter, extract: async () => ({ bad: true }) };
const badProvider = { ...provider, extract: async () => ({ bad: true }) };
const badBuilder = {
  ...builder,
  build: () => ({ method: 'GET', url: `${ORIGINS.forbidden}/foreign` }),
};
const badClassifier = { ...classifier, classify: () => ({ result: 'maybe' }) };
const badProbe = {
  ...probe,
  generate: () => [
    { id: 'bad', basis: { examples: [999] }, change: { query: { a: 'b' } } },
  ],
};
for (const [name, run] of [
  [
    'adapter',
    () =>
      api.checkDocumentationAdapterConformance(badAdapter, [
        { page: pages[0] },
      ]),
  ],
  [
    'provider',
    () => api.checkEvidenceProviderConformance(badProvider, { inputs }),
  ],
  [
    'builder',
    () =>
      api.checkRequestBuilderConformance(badBuilder, [
        { contract: normalizedContract() },
      ]),
  ],
  [
    'classifier',
    () =>
      api.checkAcceptanceClassifierConformance(badClassifier, [
        { response: { status: 200 }, expected: 'accepted' },
      ]),
  ],
  [
    'probe',
    () =>
      api.checkProbeProviderConformance(badProbe, [
        { contract: normalizedContract() },
      ]),
  ],
])
  test(`IA-077-${name} returns a failing report for planted invalid output`, async () => {
    let report;
    try {
      report = await run();
    } catch (error) {
      records.push({
        name: `invalid-${name}`,
        thrown: String(error.stack ?? error),
      });
      throw error;
    }
    assert.equal(report.passed, false, `${name} did not reject invalid output`);
    assert.throws(() => api.assertConformance(report));
    records.push({ name: `invalid-${name}`, ...report });
  });
test('IA-015 derived evidence has named rule and input references', () => {
  const source = api.createSourceDescriptor({
    kind: 'manual/contract',
    locator: 'independent:library',
    revision: { text: 'one' },
    capturedAt: '2026-10-27T00:00:00Z',
    provider: { name: 'independent', version: '1.0.0' },
  });
  const subject = api.subjects.operation('GET', '/widgets', 'method');
  const first = api.createEvidenceItem({ source, subject, value: 'GET' });
  const derived = api.createEvidenceItem({
    source,
    subject,
    value: 'GET',
    modality: 'derived',
    derivation: {
      ruleId: 'independent:identity',
      inputEvidenceIds: [first.id],
    },
  });
  assert.equal(derived.modality, 'derived');
  assert.equal(derived.derivation.ruleId, 'independent:identity');
  assert.deepEqual(derived.derivation.inputEvidenceIds, [first.id]);
  assert.deepEqual(api.validateEvidenceItem(derived), []);
});
test.after(async () => {
  await writeJson(path.join(SUITE, '.runs/library-conformance.json'), {
    checks: records,
  });
});
