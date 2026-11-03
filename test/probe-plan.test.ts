import test from 'node:test';
import assert from 'node:assert/strict';
import { generateVerificationCases } from '../src/probes.js';
import { hasUnresolvedPlaceholder } from '../src/execution-safety.js';
import { buildProbePlanArtifact } from '../src/output/probe-plan.js';
import { resolveOperationSecurity } from '../src/security-requirements.js';
import { PROBE_PLAN_SCHEMA_PATH } from '../src/output/artifact-schemas.js';
import { validateArtifact } from '../src/output/artifact-validation.js';
import type {
  DocumentationContract,
  ResolvedValidatorConfig,
} from '../src/types.js';

const secret = 'probe-plan-secret-91ab';

function config(
  overrides: Partial<ResolvedValidatorConfig> = {},
): ResolvedValidatorConfig {
  return {
    docsRoot: 'https://docs.example.test/',
    apiBaseUrl: 'https://api.example.test/',
    outputDir: 'out',
    postmanCollection: null,
    pages: [],
    dryRun: false,
    allowWriteMethods: false,
    maxPages: 10,
    allow: [],
    deny: [],
    request: {
      timeoutMs: 1000,
      retries: 0,
      concurrency: 1,
      minIntervalMsPerHost: 0,
      maxResponseBytes: 1000,
      userAgent: 'test',
    },
    probe: {
      maxGeneratedPerEndpoint: 2,
      testOptionalOmission: true,
      testRequiredOmission: true,
      testBooleans: true,
      testEnums: true,
      testInvalidEnums: false,
      testDocumentedBounds: true,
    },
    auth: { headers: {}, query: { key: secret } },
    manualOverrides: {},
    sources: [],
    ...overrides,
  };
}

const contract: DocumentationContract = {
  documentationUrl: 'https://docs.example.test/items',
  endpoint: { method: 'GET', path: '/items' },
  parameters: [
    {
      name: 'details',
      location: 'query',
      type: 'boolean',
      required: false,
      example: true,
    },
    {
      name: 'sort',
      location: 'query',
      type: 'string',
      required: false,
      example: 'name',
      allowedValues: ['name', 'created', 'updated'],
    },
  ],
  sampleRequests: [
    {
      method: 'GET',
      url: 'https://api.example.test/items?details=true&sort=name',
      evidence: { class: 'documented', source: 'code:0' },
    },
  ],
};

test('probe plans list selected, omitted, and disabled probes with redacted requests', () => {
  const live = config();
  const artifact = buildProbePlanArtifact(
    'operation:get:/items',
    generateVerificationCases(contract, live),
    live,
  );
  assert.deepEqual(validateArtifact(PROBE_PLAN_SCHEMA_PATH, artifact), []);
  assert.equal(artifact.mode, 'live');
  assert.equal(artifact.selection.documented, 1);
  assert.equal(artifact.selection.generatedSelected, 2);
  assert.equal(
    artifact.selection.generatedTotal,
    artifact.selection.generatedSelected + artifact.omitted.length,
  );
  assert.ok(artifact.omitted.length > 0);
  assert.match(artifact.omitted[0].reason, /limit of 2 generated probes/);
  assert.deepEqual(artifact.selection.disabledFamilies, ['invalid-enum']);
  assert.deepEqual(artifact.counts, { planned: 3, executable: 3, blocked: 0 });
  const omission = artifact.cases.find(
    (testCase) => testCase.rule === 'optional-omission',
  );
  assert.deepEqual(omission?.change, {
    action: 'omit',
    parameter: 'details',
    location: 'query',
    value: undefined,
  });
  assert.equal(JSON.stringify(artifact).includes(secret), false);
  assert.match(artifact.baseline?.url ?? '', /key=%5BREDACTED%5D/);
});

test('probe plans classify blocked requests with the same safety policy as execution', () => {
  const dry = buildProbePlanArtifact(
    'operation:get:/items',
    generateVerificationCases(contract, config({ dryRun: true })),
    config({ dryRun: true }),
  );
  assert.equal(dry.mode, 'dry-run');
  assert.ok(dry.cases.every((testCase) => testCase.safety.code === 'dry-run'));
  assert.equal(dry.counts.executable, 0);

  const deleteContract: DocumentationContract = {
    ...contract,
    endpoint: { method: 'DELETE', path: '/items' },
    sampleRequests: [
      { method: 'DELETE', url: 'https://api.example.test/items?details=true' },
    ],
  };
  const blockedWrite = buildProbePlanArtifact(
    'operation:delete:/items',
    generateVerificationCases(deleteContract, config()),
    config(),
  );
  assert.ok(
    blockedWrite.cases.every(
      (testCase) => testCase.safety.code === 'write-method-blocked',
    ),
  );

  const placeholder: DocumentationContract = {
    ...contract,
    sampleRequests: [
      {
        method: 'GET',
        url: 'https://api.example.test/items?token=YOUR_API_TOKEN',
      },
    ],
  };
  const unresolved = buildProbePlanArtifact(
    'operation:get:/items',
    generateVerificationCases(placeholder, config()),
    config(),
  );
  assert.equal(unresolved.cases[0].safety.code, 'unresolved-placeholder');
});

test('probe plans explain why no request could be planned', () => {
  const blocked = buildProbePlanArtifact(
    'operation:get:/items/{id}',
    generateVerificationCases(
      {
        endpoint: { method: 'GET', path: '/items/{id}' },
        parameters: [{ name: 'id', location: 'path', required: true }],
      },
      config(),
    ),
    config(),
  );
  assert.equal(blocked.baseline, null);
  assert.match(blocked.blockedReason ?? '', /reproducible baseline/);
  assert.deepEqual(blocked.counts, { planned: 0, executable: 0, blocked: 0 });
  assert.deepEqual(validateArtifact(PROBE_PLAN_SCHEMA_PATH, blocked), []);
});

test('secured operations are not run when no declared alternative can be satisfied', () => {
  const secured: DocumentationContract = {
    ...contract,
    security: [
      [
        {
          scheme: 'oauth',
          type: 'oauth2',
          scopes: ['items:read'],
        },
      ],
    ],
    source: { format: 'openapi', securitySchemeCount: 2 },
  };
  const live = config({ auth: { headers: {}, query: {} } });
  const artifact = buildProbePlanArtifact(
    'operation:get:/items',
    generateVerificationCases(secured, live),
    live,
  );

  assert.equal(artifact.baseline, null);
  assert.deepEqual(artifact.notRun, {
    reason: 'security-unsatisfied',
    schemes: ['oauth'],
  });
  assert.match(artifact.blockedReason ?? '', /oauth/);
  assert.deepEqual(artifact.counts, { planned: 0, executable: 0, blocked: 0 });
  assert.deepEqual(validateArtifact(PROBE_PLAN_SCHEMA_PATH, artifact), []);
});

test('empty security alternatives and explicit configured mappings remain executable', () => {
  const anonymous = generateVerificationCases(
    { ...contract, security: [[{ scheme: 'oauth', scopes: [] }], []] },
    config({ auth: { headers: {}, query: {} } }),
  );
  assert.equal(anonymous.cases.length > 0, true);
  assert.equal(anonymous.notRun, undefined);

  const live = config({
    auth: {
      type: 'bearer',
      token: secret,
      headers: { authorization: `Bearer ${secret}` },
      query: {},
      securitySchemes: { oauth: 'configured' },
    },
  });
  const mapped = generateVerificationCases(
    {
      ...contract,
      security: [[{ scheme: 'oauth', type: 'oauth2', scopes: [] }]],
      source: { format: 'openapi', securitySchemeCount: 2 },
    },
    live,
  );
  assert.equal(mapped.cases.length > 0, true);
  assert.equal(mapped.notRun, undefined);
  assert.equal(
    mapped.cases[0].request.headers.authorization,
    `Bearer ${secret}`,
  );
});

test('single-scheme OpenAPI authentication is inferred only from a matching credential location', () => {
  const secured: DocumentationContract = {
    ...contract,
    security: [
      [
        {
          scheme: 'apiKey',
          type: 'apiKey',
          in: 'header',
          name: 'X-Api-Key',
          scopes: [],
        },
      ],
    ],
    source: { format: 'openapi', securitySchemeCount: 1 },
  };
  const matching = config({
    auth: { headers: { 'X-Api-Key': secret }, query: {} },
  });
  assert.equal(
    generateVerificationCases(secured, matching).cases.length > 0,
    true,
  );
  assert.deepEqual(
    generateVerificationCases(secured, matching).security?.mappings,
    [
      {
        scheme: 'apiKey',
        source: 'inferred',
        credentialSource: 'configured',
      },
    ],
  );

  const ambiguous = config({
    auth: { headers: { 'X-Api-Key': secret }, query: {} },
  });
  const plan = generateVerificationCases(
    { ...secured, source: { format: 'openapi', securitySchemeCount: 2 } },
    ambiguous,
  );
  assert.equal(plan.cases.length, 0);
  assert.equal(plan.notRun?.reason, 'security-unsatisfied');
});

test('per-scheme built-in credentials are applied only when their mapping is selected', () => {
  const live = config({
    auth: {
      headers: { authorization: `Bearer global-${secret}` },
      query: { global_key: secret },
      securitySchemes: {
        apiKey: {
          type: 'api-key',
          in: 'header',
          name: 'X-Api-Key',
          value: secret,
          headers: { 'X-Api-Key': secret },
          query: {},
        },
      },
    },
  });
  const plan = generateVerificationCases(
    {
      ...contract,
      security: [
        [
          {
            scheme: 'apiKey',
            type: 'apiKey',
            in: 'header',
            name: 'X-Api-Key',
            scopes: [],
          },
        ],
      ],
      source: { format: 'openapi', securitySchemeCount: 2 },
    },
    live,
  );

  assert.equal(plan.cases[0].request.headers['X-Api-Key'], secret);
  assert.equal(plan.cases[0].request.headers.authorization, undefined);
  assert.equal(
    new URL(plan.cases[0].request.url).searchParams.has('global_key'),
    false,
  );
  assert.equal(
    generateVerificationCases(contract, live).cases[0].request.headers[
      'X-Api-Key'
    ],
    undefined,
  );
});

test('per-scheme plugin mappings select only the provider for the satisfied alternative', () => {
  const live = config({
    auth: {
      type: 'plugin',
      provider: 'global-provider',
      headers: {},
      query: { global_key: secret },
      securitySchemes: {
        oauth: { plugin: 'oauth-provider' },
        other: { plugin: 'other-provider' },
      },
    },
  });
  const resolved = resolveOperationSecurity(
    {
      ...contract,
      security: [[{ scheme: 'oauth', type: 'oauth2', scopes: [] }]],
    },
    live,
    {
      names: new Set(['global-provider', 'oauth-provider', 'other-provider']),
      credentialNames: new Map([
        ['global-provider', { headers: ['authorization'], query: [] }],
        ['oauth-provider', { headers: ['authorization'], query: [] }],
        ['other-provider', { headers: ['x-other'], query: [] }],
      ]),
    },
  );

  assert.equal(resolved.status, 'satisfied');
  assert.deepEqual(resolved.pluginProviders, ['oauth-provider']);
  assert.deepEqual(resolved.authentication.query, {});
  assert.deepEqual(resolved.mappings, [
    {
      scheme: 'oauth',
      source: 'explicit',
      credentialSource: 'plugin:oauth-provider',
    },
  ]);
});

test('opt-in unauthenticated security checks expect rejection', () => {
  const live = config({
    auth: { headers: {}, query: {} },
    probe: {
      ...config().probe,
      unauthenticatedNegatives: true,
    },
  });
  const plan = generateVerificationCases(
    {
      ...contract,
      security: [[{ scheme: 'oauth', type: 'oauth2', scopes: [] }]],
      source: { format: 'openapi', securitySchemeCount: 2 },
    },
    live,
  );

  assert.equal(plan.notRun, undefined);
  assert.ok(plan.cases.length > 0);
  assert.ok(
    plan.cases.every(
      (testCase) =>
        testCase.rule === 'unauthenticated-security-negative' &&
        testCase.expectedAcceptance === 'rejected',
    ),
  );
  assert.equal(plan.generatedTotal, 0);
});

test('percent-encoded template placeholders are still treated as unresolved', () => {
  const templated: DocumentationContract = {
    ...contract,
    sampleRequests: [
      {
        method: 'GET',
        url: 'https://api.example.test/items?token={{TOKEN}}&tenant=${TENANT}',
      },
    ],
  };
  const plan = generateVerificationCases(templated, config());
  assert.match(plan.cases[0].request.url, /%7B%7BTOKEN%7D%7D/);
  const artifact = buildProbePlanArtifact(
    'operation:get:/items',
    plan,
    config(),
  );
  assert.ok(
    artifact.cases.every(
      (testCase) => testCase.safety.code === 'unresolved-placeholder',
    ),
  );
});

test('route and value templates are blocked without overmatching literal punctuation', () => {
  for (const url of [
    'https://api.example.test/orders/%7BorderId%7D',
    'https://api.example.test/orders/%7BorderId%7D?expand=true',
    'https://api.example.test/files/%7BfileId%7D.json',
    'https://api.example.test/reverse?lat=%3Cvalue%3E&lon=%3Cvalue%3E',
    'https://api.example.test/postcodes/:postcode',
  ]) {
    assert.equal(
      hasUnresolvedPlaceholder({ method: 'GET', url, headers: {} }),
      true,
      url,
    );
  }
  for (const url of [
    'https://api.example.test/times/12:30',
    'https://api.example.test/literal/foo{bar}',
    'https://api.example.test/search?q=price%20%3C%2010',
  ]) {
    assert.equal(
      hasUnresolvedPlaceholder({ method: 'GET', url, headers: {} }),
      false,
      url,
    );
  }
});

test('server-origin mismatches stay visible and are blocked in the probe plan', () => {
  const live = config();
  const mismatched: DocumentationContract = {
    endpoint: { method: 'GET', path: '/lookup' },
    parameters: [],
    servers: ['https://tablebase.example.test'],
  };
  const plan = generateVerificationCases(mismatched, live);
  const artifact = buildProbePlanArtifact('operation:get:/lookup', plan, live);

  assert.equal(artifact.cases.length, 1);
  assert.equal(artifact.cases[0].safety.code, 'server-origin-mismatch');
  assert.deepEqual(artifact.counts, { planned: 1, executable: 0, blocked: 1 });
  assert.deepEqual(validateArtifact(PROBE_PLAN_SCHEMA_PATH, artifact), []);
});

test('foreign-origin requests are blocked in the probe plan', () => {
  const live = config();
  const plan = generateVerificationCases(contract, live);
  plan.cases.splice(1);
  plan.cases[0].request.url = 'https://production.example.test/lookup';
  const artifact = buildProbePlanArtifact('operation:get:/lookup', plan, live);

  assert.equal(
    artifact.cases[0].safety.code,
    'request-origin-outside-api-base',
  );
  assert.deepEqual(artifact.counts, { planned: 1, executable: 0, blocked: 1 });
  assert.deepEqual(validateArtifact(PROBE_PLAN_SCHEMA_PATH, artifact), []);
});
