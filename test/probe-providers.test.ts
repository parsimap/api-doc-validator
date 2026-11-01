import test from 'node:test';
import assert from 'node:assert/strict';
import {
  defineProbeProvider,
  type ProbeDefinition,
  type ProbeProviderDefinition,
} from '../src/index.js';
import { executionSafety } from '../src/execution-safety.js';
import { buildProbePlanArtifact } from '../src/output/probe-plan.js';
import { PROBE_PLAN_SCHEMA_PATH } from '../src/output/artifact-schemas.js';
import { validateArtifact } from '../src/output/artifact-validation.js';
import { PluginDiagnostics } from '../src/plugins/diagnostics.js';
import {
  createPluginProbeGenerator,
  requestSignature,
} from '../src/plugins/probes.js';
import { generateVerificationCases } from '../src/probes.js';
import type {
  DocumentationContract,
  ResolvedValidatorConfig,
} from '../src/types.js';

const plugin = { name: 'acme-plugin', version: '2.0.0', apiVersion: '1.0' };

function config(
  probe: Partial<ResolvedValidatorConfig['probe']> = {},
): ResolvedValidatorConfig {
  return {
    docsRoot: 'https://docs.example.test/',
    apiBaseUrl: 'https://api.example.test/',
    outputDir: 'unused',
    postmanCollection: null,
    pages: [],
    dryRun: false,
    allowWriteMethods: false,
    maxPages: 1,
    allow: [],
    deny: [],
    request: {
      timeoutMs: 1000,
      retries: 0,
      concurrency: 1,
      minIntervalMsPerHost: 0,
      maxResponseBytes: 1000,
      userAgent: 'test-agent',
    },
    probe: {
      maxGeneratedPerEndpoint: 12,
      testOptionalOmission: true,
      testRequiredOmission: true,
      testBooleans: true,
      testEnums: true,
      testInvalidEnums: true,
      testDocumentedBounds: true,
      maxProbesPerProvider: 4,
      ...probe,
    },
    manualOverrides: {},
    sources: [],
    auth: { headers: {}, query: {} },
  } as ResolvedValidatorConfig;
}

const contract: DocumentationContract = {
  endpoint: { method: 'GET', path: '/orders' },
  parameters: [
    {
      name: 'region',
      location: 'query',
      type: 'string',
      required: false,
      example: 'eu',
      allowedValues: [],
    },
    {
      name: 'page',
      location: 'query',
      type: 'integer',
      required: false,
      example: 1,
      allowedValues: [],
    },
    {
      name: 'expand',
      location: 'query',
      type: 'boolean',
      required: false,
      example: 'false',
      allowedValues: [],
    },
  ],
  sampleRequests: [
    { method: 'GET', url: '/orders?region=eu&page=1&expand=false' },
  ],
  sampleResponses: [],
  documentedResponseFields: [],
};

/** Probes the documented region parameter with other regions the vendor supports. */
function regionProvider(
  overrides: Partial<ProbeProviderDefinition> = {},
  regions = ['us', 'ap'],
): ProbeProviderDefinition {
  return defineProbeProvider({
    name: 'acme-regions',
    version: '1.0.0',
    generate: () =>
      regions.map((region): ProbeDefinition => ({
        id: `region-${region}`,
        reason: `Acme serves every documented resource from the ${region} region.`,
        basis: { parameters: ['region'], examples: [0] },
        expectedAcceptance: 'accepted',
        safety: 'read-only',
        change: { query: { region } },
      })),
    ...overrides,
  });
}

function plan(
  provider: ProbeProviderDefinition,
  probe: Partial<ResolvedValidatorConfig['probe']> = {},
  diagnostics = new PluginDiagnostics(),
  target = contract,
) {
  const runConfig = config(probe);
  return generateVerificationCases(target, runConfig, {
    pluginProbes: createPluginProbeGenerator(
      [{ definition: provider, plugin }],
      runConfig.probe.maxProbesPerProvider,
      diagnostics,
    ),
  });
}

test('plugin probes are namespaced, attributed, and published with their basis and safety', () => {
  const result = plan(regionProvider());
  const probes = result.cases.filter(
    (testCase) => testCase.rule === 'plugin:acme-regions',
  );
  assert.deepEqual(
    probes.map((testCase) => testCase.id),
    [
      'plugin-acme-plugin-acme-regions-region-us',
      'plugin-acme-plugin-acme-regions-region-ap',
    ],
  );
  assert.equal(
    probes[0].request.url,
    'https://api.example.test/orders?region=us&page=1&expand=false',
  );
  assert.equal(
    probes[0].expectation.description,
    'Acme serves every documented resource from the us region.',
  );

  const artifact = buildProbePlanArtifact(
    'operation:get:/orders',
    result,
    config(),
  );
  assert.deepEqual(validateArtifact(PROBE_PLAN_SCHEMA_PATH, artifact), []);
  const planned = artifact.cases.find(
    (testCase) => testCase.id === probes[0].id,
  );
  assert.deepEqual(planned?.origin, {
    plugin: 'acme-plugin',
    pluginVersion: '2.0.0',
    provider: 'acme-regions',
    probeId: 'region-us',
    safety: 'read-only',
    basis: { parameters: ['region'], examples: [0] },
  });
  assert.equal(planned?.change, undefined);
  assert.equal(planned?.evidence, 'plugin:acme-plugin/acme-regions#region-us');
});

test('plugin probe identifiers and requests are stable across runs', () => {
  const first = plan(regionProvider()).cases.map((testCase) => [
    testCase.id,
    testCase.request.url,
  ]);
  const second = plan(regionProvider()).cases.map((testCase) => [
    testCase.id,
    testCase.request.url,
  ]);
  assert.deepEqual(first, second);
});

test('each provider is bounded by its own limit and the configured per-provider limit', () => {
  const many = ['a', 'b', 'c', 'd', 'e', 'f'];
  const configured = plan(regionProvider({}, many), {
    maxProbesPerProvider: 2,
  });
  assert.equal(
    configured.cases.filter(
      (testCase) => testCase.rule === 'plugin:acme-regions',
    ).length,
    2,
  );
  const artifact = buildProbePlanArtifact(
    'operation:get:/orders',
    configured,
    config({ maxProbesPerProvider: 2 }),
  );
  const limited = artifact.omitted.filter(
    (entry) => entry.rule === 'plugin:acme-regions',
  );
  assert.equal(limited.length, 4);
  assert.match(limited[0].reason, /limited to 2 probes per operation/);

  const ownLimit = plan(regionProvider({ maxProbes: 1 }, many));
  assert.equal(
    ownLimit.cases.filter((testCase) => testCase.rule === 'plugin:acme-regions')
      .length,
    1,
  );
});

test('plugin probes that repeat a documented or built-in request are deduplicated', () => {
  const duplicate = regionProvider({
    generate: () => [
      {
        id: 'same-as-example',
        reason: 'Repeats the example.',
        basis: { examples: [0] },
        expectedAcceptance: 'accepted',
        safety: 'read-only',
        change: { query: { region: 'eu' } },
      },
      {
        id: 'drop-page',
        reason: 'Page is optional.',
        basis: { parameters: ['page'] },
        expectedAcceptance: 'accepted',
        safety: 'read-only',
        change: { query: { page: null } },
      },
      {
        id: 'region-us',
        reason: 'Another region.',
        basis: { parameters: ['region'] },
        expectedAcceptance: 'accepted',
        safety: 'read-only',
        change: { query: { region: 'us' } },
      },
    ],
  });
  const result = plan(duplicate);
  assert.deepEqual(
    result.cases
      .filter((testCase) => testCase.rule === 'plugin:acme-regions')
      .map((testCase) => testCase.id),
    ['plugin-acme-plugin-acme-regions-region-us'],
  );
  const reasons = result.omissionReasons ?? {};
  assert.match(
    reasons['plugin-acme-plugin-acme-regions-same-as-example'],
    /duplicates documented-example-1/,
  );
  assert.match(
    reasons['plugin-acme-plugin-acme-regions-drop-page'],
    /duplicates omit-page/,
  );
  const signatures = result.cases.map((testCase) =>
    requestSignature(testCase.request),
  );
  assert.equal(new Set(signatures).size, signatures.length);
});

test('plugin probe families receive a fair share under the global cap', () => {
  const result = plan(regionProvider({}, ['us', 'ap', 'sa']), {
    maxGeneratedPerEndpoint: 3,
  });
  const generated = result.cases.filter(
    (testCase) => testCase.rule !== 'documented-example',
  );
  assert.equal(generated.length, 3);
  assert.deepEqual(
    generated.map((testCase) => testCase.rule),
    ['optional-omission', 'boolean-toggle', 'plugin:acme-regions'],
  );
  assert.ok((result.generatedTotal ?? 0) > 3);

  const zero = plan(regionProvider(), { maxGeneratedPerEndpoint: 0 });
  assert.equal(
    zero.cases.filter((testCase) => testCase.rule !== 'documented-example')
      .length,
    0,
  );
});

test('invalid or failing providers contribute no probes and are recorded per operation', () => {
  const probe = (overrides: Partial<ProbeDefinition>): ProbeDefinition => ({
    id: 'p',
    reason: 'r',
    basis: { parameters: ['region'] },
    expectedAcceptance: 'accepted',
    safety: 'read-only',
    change: { query: { region: 'x' } },
    ...overrides,
  });
  const cases: Array<[string, ProbeProviderDefinition['generate'], RegExp]> = [
    [
      'throws',
      () => {
        throw new Error('vendor catalog offline');
      },
      /vendor catalog offline/,
    ],
    [
      'undocumented basis',
      () => [probe({ basis: { parameters: ['secret_mode'] } })],
      /basis parameter "secret_mode" is not documented/,
    ],
    ['no basis', () => [probe({ basis: {} })], /basis must name documented/],
    [
      'missing example',
      () => [probe({ basis: { examples: [3] } })],
      /basis example 3 does not exist/,
    ],
    [
      'safety mismatch',
      () => [probe({ safety: 'state-changing' })],
      /does not match the GET baseline/,
    ],
    [
      'body on GET',
      () => [probe({ change: { body: { a: 1 } } })],
      /cannot carry a body/,
    ],
    [
      'method change',
      () => [probe({ change: { method: 'DELETE' } as never })],
      /unknown change fields: method/,
    ],
    ['empty reason', () => [probe({ reason: ' ' })], /reason is required/],
    [
      'duplicate ids',
      () => [probe({}), probe({ change: { query: { region: 'y' } } })],
      /unique/,
    ],
    ['not an array', () => ({}) as never, /must return an array/],
  ];
  for (const [label, generate, message] of cases) {
    const diagnostics = new PluginDiagnostics();
    const result = plan(regionProvider({ generate }), {}, diagnostics);
    assert.equal(
      result.cases.filter((testCase) => testCase.rule.startsWith('plugin:'))
        .length,
      0,
      label,
    );
    const [recorded] = diagnostics.list();
    assert.match(recorded.message, message, label);
    assert.equal(recorded.operationId, 'operation:get:/orders', label);
    assert.deepEqual(
      recorded.extension,
      { kind: 'probe-provider', name: 'acme-regions' },
      label,
    );
    assert.ok(
      result.cases.some((testCase) => testCase.rule === 'optional-omission'),
      label,
    );
  }
});

test('state-changing plugin probes stay subject to the write-method policy', () => {
  const post: DocumentationContract = {
    ...contract,
    endpoint: { method: 'POST', path: '/orders' },
    sampleRequests: [
      { method: 'POST', url: '/orders?region=eu', body: { item: 1 } },
    ],
  };
  const provider = regionProvider({
    generate: () => [
      {
        id: 'bulk',
        reason: 'Bulk orders are documented.',
        basis: { examples: [0] },
        expectedAcceptance: 'accepted',
        safety: 'state-changing',
        change: { body: { items: [1, 2] } },
      },
    ],
  });
  const result = plan(provider, {}, new PluginDiagnostics(), post);
  const bulk = result.cases.find(
    (testCase) => testCase.rule === 'plugin:acme-regions',
  );
  assert.deepEqual(bulk?.request.body, { items: [1, 2] });
  assert.equal(
    executionSafety(bulk!.request, config()).code,
    'write-method-blocked',
  );
});

test('header-only plugin probes are kept, and header names deduplicate case-insensitively', () => {
  const headerProbe = (
    id: string,
    headers: Record<string, string | null>,
  ): ProbeDefinition => ({
    id,
    reason: 'Acme honors a preferred region header.',
    basis: { parameters: ['region'] },
    expectedAcceptance: 'accepted',
    safety: 'read-only',
    change: { headers },
  });
  const result = plan(
    regionProvider({
      generate: () => [
        headerProbe('prefer-us', { 'X-Acme-Region': 'us' }),
        headerProbe('prefer-us-again', { 'x-acme-region': 'us' }),
      ],
    }),
  );
  const kept = result.cases.filter(
    (testCase) => testCase.rule === 'plugin:acme-regions',
  );
  assert.deepEqual(
    kept.map((testCase) => testCase.id),
    ['plugin-acme-plugin-acme-regions-prefer-us'],
  );
  assert.equal(kept[0].request.headers['X-Acme-Region'], 'us');
  assert.match(
    result.omissionReasons?.[
      'plugin-acme-plugin-acme-regions-prefer-us-again'
    ] ?? '',
    /duplicates plugin-acme-plugin-acme-regions-prefer-us/,
  );
  assert.notEqual(
    requestSignature(kept[0].request),
    requestSignature(result.baseline!),
  );
  assert.equal(
    requestSignature({
      method: 'get',
      url: 'https://a.test/x?b=1&a=2',
      headers: { Accept: 'json' },
    }),
    requestSignature({
      method: 'GET',
      url: 'https://a.test/x?a=2&b=1',
      headers: { accept: 'json' },
    }),
  );
});
