import test from 'node:test';
import assert from 'node:assert/strict';
import { generateVerificationCases } from '../src/probes.js';
import {
  executionSafety,
  hasUnresolvedPlaceholder,
} from '../src/execution-safety.js';

const config = {
  docsRoot: 'https://docs.example.test/',
  apiBaseUrl: 'https://api.example.test/',
  auth: { headers: {}, query: {} },
  request: { userAgent: 'test' },
  probe: {
    maxGeneratedPerEndpoint: 10,
    testOptionalOmission: true,
    testRequiredOmission: true,
    testBooleans: true,
    testEnums: true,
    testInvalidEnums: true,
    testDocumentedBounds: true,
  },
};

test('builds deterministic bounded probes from documented parameters', () => {
  const contract = {
    endpoint: { method: 'GET', path: '/item' },
    sampleRequests: [
      {
        method: 'GET',
        url: 'https://api.example.test/item?details=true&mode=compact&limit=1',
        headers: {},
        evidence: { class: 'documented' },
      },
    ],
    parameters: [
      {
        name: 'details',
        location: 'query',
        type: 'boolean',
        required: false,
        evidence: { class: 'documented' },
      },
      {
        name: 'mode',
        location: 'query',
        allowedValues: ['compact', 'full'],
        required: true,
        evidence: { class: 'documented' },
      },
      {
        name: 'limit',
        location: 'query',
        min: 0,
        max: 3,
        required: false,
        evidence: { class: 'documented' },
      },
    ],
  };
  const plan = generateVerificationCases(contract, config);
  const rules = plan.cases.map((c) => c.rule);
  assert.ok(rules.includes('documented-example'));
  assert.ok(rules.includes('optional-omission'));
  assert.ok(rules.includes('boolean-toggle'));
  assert.ok(rules.includes('documented-enum'));
  assert.ok(rules.includes('documented-boundary'));
});

test('item-style plan retains documented limit boundaries under the default cap', () => {
  const itemConfig = structuredClone(config);
  itemConfig.probe.maxGeneratedPerEndpoint = 12;
  itemConfig.auth.query = { key: 'secret' };
  const contract = {
    endpoint: { method: 'GET', path: '/catalog/item' },
    sampleRequests: [
      {
        method: 'GET',
        url: 'https://api.example.test/catalog/item?key=YOUR_API_KEY&ids=alpha%7Cbeta&format=json&details=true&include_metadata=true',
        headers: {},
        evidence: { class: 'documented' },
      },
    ],
    parameters: [
      {
        name: 'key',
        location: 'query',
        required: true,
        example: 'YOUR_API_KEY',
        evidence: { class: 'documented' },
      },
      {
        name: 'ids',
        location: 'query',
        required: true,
        example: 'alpha|beta',
        evidence: { class: 'documented' },
      },
      {
        name: 'details',
        location: 'query',
        type: 'boolean',
        required: false,
        default: 'false',
        evidence: { class: 'documented' },
      },
      {
        name: 'format',
        location: 'query',
        type: 'string',
        allowedValues: ['json', 'csv', '0', '1'],
        required: false,
        evidence: { class: 'documented' },
      },
      {
        name: 'limit',
        location: 'query',
        type: 'integer',
        min: 0,
        max: 3,
        required: false,
        default: '0',
        evidence: { class: 'documented' },
      },
      {
        name: 'include_metadata',
        location: 'query',
        type: 'boolean',
        required: false,
        evidence: { class: 'documented' },
      },
      {
        name: 'request_id',
        location: 'query',
        type: 'string',
        required: false,
        evidence: { class: 'documented' },
      },
    ],
  };
  const plan = generateVerificationCases(contract, itemConfig);
  const ids = new Set(plan.cases.map((c) => c.id));
  assert.ok(ids.has('min-limit-0'));
  assert.ok(ids.has('max-limit-3'));
});

test('generates generic negative probes for required omission and invalid enum', () => {
  const contract = {
    endpoint: { method: 'GET', path: '/x' },
    sampleRequests: [
      {
        method: 'GET',
        url: 'https://api.example.test/x?required_id=1&mode=a',
        headers: {},
      },
    ],
    parameters: [
      { name: 'required_id', location: 'query', required: true },
      {
        name: 'mode',
        location: 'query',
        required: true,
        allowedValues: ['a', 'b'],
      },
    ],
  };
  const plan = generateVerificationCases(contract, config);
  const required = plan.cases.find(
    (c) => c.rule === 'required-omission' && c.parameter === 'required_id',
  );
  const invalid = plan.cases.find(
    (c) => c.rule === 'invalid-enum' && c.parameter === 'mode',
  );
  assert.equal(required.expectedAcceptance, 'rejected');
  assert.equal(invalid.expectedAcceptance, 'rejected');
});

test('uses same-type out-of-range invalid enum probes for bounded integers', () => {
  const contract = {
    endpoint: { method: 'GET', path: '/x' },
    sampleRequests: [
      { method: 'GET', url: 'https://api.example.test/x?limit=1', headers: {} },
    ],
    parameters: [
      {
        name: 'limit',
        location: 'query',
        type: 'integer',
        min: 0,
        max: 3,
        allowedValues: ['0', '1', '2', '3'],
      },
    ],
  };
  const plan = generateVerificationCases(contract, {
    ...config,
    probe: { ...config.probe, maxGeneratedPerEndpoint: 20 },
  });
  const invalid = plan.cases.filter(
    (c) => c.rule === 'invalid-enum' && c.parameter === 'limit',
  );
  assert.deepEqual(
    invalid.map((c) => c.probe.value),
    [-1, 4],
  );
  assert.ok(invalid.every((c) => typeof c.probe.value === 'number'));
});

test('generates array-item enum probes without wrapper fragments', () => {
  const contract = {
    endpoint: { method: 'GET', path: '/lookup' },
    sampleRequests: [
      {
        method: 'GET',
        url: 'https://api.example.test/lookup?category_ids=100',
        headers: {},
      },
    ],
    parameters: [
      {
        name: 'category_ids',
        location: 'query',
        type: 'array',
        itemsType: 'string',
        allowedValues: ['100', '104', '101', '121', '120'],
      },
    ],
  };
  const plan = generateVerificationCases(contract, {
    ...config,
    probe: { ...config.probe, maxGeneratedPerEndpoint: 20 },
  });
  const values = plan.cases
    .filter(
      (candidate) =>
        candidate.rule === 'documented-enum' &&
        candidate.parameter === 'category_ids',
    )
    .map((candidate) => candidate.probe.value);
  assert.deepEqual(values, ['104', '101', '121', '120']);
  assert.ok(values.every((value) => !/[<>]/.test(value)));
});

test('blocks the plan instead of failing when no request URL can be built', () => {
  const contract = {
    endpoint: { method: 'GET', path: '/items' },
    parameters: [
      {
        name: 'limit',
        location: 'query',
        type: 'integer',
        example: 1,
        evidence: { class: 'documented' },
      },
    ],
  };
  const plan = generateVerificationCases(contract, {
    ...config,
    docsRoot: null,
    apiBaseUrl: null,
  });
  assert.equal(plan.baseline, null);
  assert.deepEqual(plan.cases, []);
  assert.match(plan.blockedReason, /no apiBaseUrl is configured/);
});

test('plans no request for an operation listed without a contract, even with a usable path', () => {
  const plan = generateVerificationCases(
    {
      endpoint: { method: 'GET', path: '/items' },
      parameters: [],
      sampleRequests: [],
      planningBlock: {
        code: 'OPERATION_CONTRACT_UNAVAILABLE',
        reason: 'No source supplied a contract for GET /items.',
        identifiedBy: ['source:collection'],
      },
    },
    config,
  );
  assert.equal(plan.baseline, null);
  assert.deepEqual(plan.cases, []);
  assert.equal(
    plan.blockedReason,
    'No source supplied a contract for GET /items.',
  );
});

test('documented bounds become boundary probes only when they are finite numbers', () => {
  const contract = {
    endpoint: { method: 'GET', path: '/x' },
    sampleRequests: [
      { method: 'GET', url: 'https://api.example.test/x?a=1', headers: {} },
    ],
    parameters: [
      { name: 'a', location: 'query', required: false, min: '2', max: 9.5 },
      {
        name: 'b',
        location: 'query',
        required: false,
        min: 'about ten',
        max: 'Infinity',
      },
      { name: 'c', location: 'query', required: false, min: '', max: '1e3' },
    ],
  };
  const plan = generateVerificationCases(contract, {
    ...config,
    probe: { ...config.probe, maxGeneratedPerEndpoint: 20 },
  });
  const planned = plan.cases
    .filter((c) => c.rule === 'documented-boundary')
    .map((c) => c.id)
    .sort();
  assert.deepEqual(planned, ['max-a-9-5', 'min-a-2']);
  const unplanned = plan.omitted
    .filter((c) => c.rule === 'documented-boundary')
    .map((c) => c.id)
    .sort();
  assert.deepEqual(unplanned, [
    'max-b-infinity',
    'max-c-1e3',
    'min-b-about-ten',
    'min-c-endpoint',
  ]);
  for (const id of unplanned)
    assert.match(plan.omissionReasons[id], /is not a finite number/);
});

function credentialContract(keyExample = 'YOUR_API_KEY', keyRequired = true) {
  return {
    endpoint: { method: 'GET', path: '/api/widgets' },
    sampleRequests: [
      {
        method: 'GET',
        url: `https://api.example.test/api/widgets?key=${keyExample}&color=red&limit=2`,
        headers: {},
      },
    ],
    parameters: [
      {
        name: 'key',
        location: 'query',
        type: 'string',
        required: keyRequired,
        allowedValues: keyRequired ? [] : ['a', 'b'],
      },
      {
        name: 'color',
        location: 'query',
        type: 'string',
        required: true,
        allowedValues: ['red', 'blue'],
      },
      {
        name: 'limit',
        location: 'query',
        type: 'integer',
        required: false,
        example: 2,
      },
    ],
  };
}

test('never plans probes that remove or alter a configured credential', () => {
  const authConfig = structuredClone(config);
  authConfig.auth.query = { key: 'configured-secret' };
  const plan = generateVerificationCases(credentialContract(), authConfig);
  assert.ok(!plan.cases.some((c) => c.parameter === 'key'));
  assert.ok(
    plan.cases.every(
      (c) =>
        new URL(c.request.url).searchParams.get('key') === 'configured-secret',
    ),
  );
  // Ordinary parameters remain probed as controls.
  assert.ok(plan.cases.some((c) => c.id === 'omit-required-color'));
  assert.ok(plan.cases.some((c) => c.id === 'omit-limit'));
  const omitted = plan.omitted.find((c) => c.id === 'omit-required-key');
  assert.ok(omitted);
  assert.match(
    plan.omissionReasons['omit-required-key'],
    /remove or alter a credential: query parameter key \(it is a configured credential\)/,
  );
});

test('protects optional credentials and their enum mutations too', () => {
  const authConfig = structuredClone(config);
  authConfig.auth.query = { KEY: 'configured-secret' };
  const plan = generateVerificationCases(
    credentialContract('YOUR_API_KEY', false),
    authConfig,
  );
  assert.ok(!plan.cases.some((c) => c.parameter === 'key'));
  assert.deepEqual(
    plan.omitted
      .filter((c) => c.parameter === 'key')
      .map((c) => c.rule)
      .sort(),
    ['documented-enum', 'documented-enum', 'invalid-enum', 'optional-omission'],
  );
});

test('without configured credentials, a documented credential placeholder is never dropped by a probe', () => {
  const plan = generateVerificationCases(credentialContract(), config);
  const omitRequiredKey = plan.omitted.find(
    (c) => c.id === 'omit-required-key',
  );
  assert.ok(omitRequiredKey);
  assert.match(
    plan.omissionReasons['omit-required-key'],
    /documented value is a credential placeholder/,
  );
  // Every planned request still carries the placeholder, so execution safety blocks all of them.
  assert.ok(plan.cases.length > 1);
  assert.ok(plan.cases.every((c) => hasUnresolvedPlaceholder(c.request)));
});

test('protects names owned by an authentication provider', () => {
  const plan = generateVerificationCases(credentialContract('abc'), config, {
    credentialNames: { headers: [], query: ['key'] },
  });
  assert.ok(!plan.cases.some((c) => c.parameter === 'key'));
  assert.ok(plan.cases.some((c) => c.id === 'omit-required-color'));
});

test('a placeholder-bearing baseline blocks plugin probes that would drop the placeholder', () => {
  const plan = generateVerificationCases(credentialContract(), config, {
    pluginProbes: (_contract, baseline) => ({
      cases: [
        {
          id: 'plugin-strip',
          rule: 'plugin-family',
          expectedAcceptance: 'accepted',
          expectation: {},
          request: {
            ...baseline,
            url: 'https://api.example.test/api/widgets?color=red',
          },
        },
      ],
      omitted: [],
    }),
  });
  assert.ok(!plan.cases.some((c) => c.id === 'plugin-strip'));
  assert.match(
    plan.omissionReasons['plugin-strip'],
    /query parameter key \(its documented value is a credential placeholder\)/,
  );
});

// Plugin probes declare a documented basis, but what counts is the request they actually send.
function pluginProbe(
  id: string,
  change: (baseline: { url: string; headers: Record<string, string> }) => {
    url?: string;
    headers?: Record<string, string>;
  },
) {
  return (
    _contract: unknown,
    baseline: { method: string; url: string; headers: Record<string, string> },
  ) => {
    const changed = change(baseline);
    return {
      cases: [
        {
          id,
          rule: 'plugin:p',
          parameter: 'color',
          expectedAcceptance: 'rejected',
          expectation: {},
          probe: {
            plugin: 'p',
            basis: { parameters: ['color'], examples: [] as number[] },
          },
          request: {
            ...baseline,
            url: changed.url ?? baseline.url,
            headers: changed.headers ?? baseline.headers,
          },
        },
      ],
      omitted: [] as never[],
    };
  };
}

function resolvedCredentialConfig() {
  const resolved = structuredClone(config);
  resolved.auth = {
    headers: { Authorization: 'Bearer resolved-token' },
    query: { key: 'resolved-secret' },
  };
  resolved.probe.testRequiredOmission = false;
  return resolved;
}

const withQuery = (url: string, name: string, value: string | null) => {
  const u = new URL(url);
  if (value === null) u.searchParams.delete(name);
  else u.searchParams.set(name, value);
  return u.toString();
};

test('a plugin probe cannot drop or alter a resolved credential, whatever basis it declares', () => {
  const variants = {
    'drop-query-key': pluginProbe('drop-query-key', (b) => ({
      url: withQuery(b.url, 'key', null),
    })),
    'alter-query-key': pluginProbe('alter-query-key', (b) => ({
      url: withQuery(b.url, 'key', 'other'),
    })),
    'drop-auth-header': pluginProbe('drop-auth-header', (b) => ({
      headers: Object.fromEntries(
        Object.entries(b.headers).filter(
          ([name]) => name.toLowerCase() !== 'authorization',
        ),
      ),
    })),
    'alter-auth-header': pluginProbe('alter-auth-header', (b) => ({
      headers: {
        ...Object.fromEntries(
          Object.entries(b.headers).filter(
            ([name]) => name.toLowerCase() !== 'authorization',
          ),
        ),
        authorization: 'Bearer other',
      },
    })),
  };
  for (const [id, pluginProbes] of Object.entries(variants)) {
    const plan = generateVerificationCases(
      credentialContract('YOUR_API_KEY'),
      resolvedCredentialConfig(),
      { pluginProbes },
    );
    assert.ok(!plan.cases.some((c) => c.id === id), id);
    assert.ok(
      plan.omitted.some((c) => c.id === id),
      id,
    );
    assert.match(
      plan.omissionReasons[id],
      /remove or alter a credential: (query parameter key|header authorization) \(it is a configured credential\)/,
      id,
    );
  }
});

test('a plugin probe that changes only an ordinary parameter is kept and executable', () => {
  const plan = generateVerificationCases(
    credentialContract('YOUR_API_KEY'),
    resolvedCredentialConfig(),
    {
      pluginProbes: pluginProbe('color-only', (b) => ({
        url: withQuery(b.url, 'color', 'green'),
      })),
    },
  );
  const kept = plan.cases.find((c) => c.id === 'color-only');
  assert.ok(kept);
  assert.equal(
    new URL(kept.request.url).searchParams.get('key'),
    'resolved-secret',
  );
  assert.equal(
    executionSafety(kept.request, { dryRun: false, allowWriteMethods: false })
      .executable,
    true,
  );
  // No generated request leaves the run without its resolved credentials.
  for (const testCase of plan.cases) {
    assert.equal(
      new URL(testCase.request.url).searchParams.get('key'),
      'resolved-secret',
      testCase.id,
    );
    assert.equal(
      Object.entries(testCase.request.headers ?? {}).find(
        ([name]) => name.toLowerCase() === 'authorization',
      )?.[1],
      'Bearer resolved-token',
      testCase.id,
    );
  }
});

test('provider-owned header names are protected against plugin probes', () => {
  const plan = generateVerificationCases(credentialContract('abc'), config, {
    credentialNames: { headers: ['X-Session'], query: [] },
    pluginProbes: pluginProbe('set-session', (b) => ({
      headers: { ...b.headers, 'x-session': 'forged' },
    })),
  });
  assert.ok(!plan.cases.some((c) => c.id === 'set-session'));
  assert.match(
    plan.omissionReasons['set-session'],
    /header x-session \(it is a configured credential\)/,
  );
});

test('does not synthesize a baseline when the page shows a request example that could not be parsed', () => {
  const contract = {
    endpoint: { method: 'GET', path: '/jobs/status' },
    sampleRequests: [] as never[],
    sampleResponses: [] as never[],
    parameters: [
      {
        name: 'id',
        location: 'query',
        required: true,
        example: '7',
        evidence: { class: 'documented' },
      },
    ],
    source: {
      codeBlocks: [
        {
          index: 0,
          heading: 'Request example',
          text: 'job=$(submit)\nwhile poll "$job"; do sleep 1; done',
          requestCandidate: true,
        },
      ],
    },
  };
  const plan = generateVerificationCases(contract, config);

  assert.equal(plan.baseline, null);
  assert.deepEqual(plan.cases, []);
  assert.match(
    plan.blockedReason ?? '',
    /1 request example\(s\) that could not be parsed/,
  );
});

test('does not synthesize a baseline for a page that names several operations without a parsed example', () => {
  const contract = {
    endpoint: {
      method: 'POST',
      path: '/jobs',
      alternatives: [
        { method: 'POST', raw: '/jobs' },
        { method: 'GET', raw: '/jobs/{id}' },
      ],
    },
    sampleRequests: [] as never[],
    parameters: [] as never[],
  };
  const plan = generateVerificationCases(contract, config);

  assert.deepEqual(plan.cases, []);
  assert.match(plan.blockedReason ?? '', /2 candidate operations/);
});

test('still synthesizes a baseline from documented parameters when nothing contradicts it', () => {
  // An OpenAPI operation has no request example; its parameters define the request.
  const contract = {
    endpoint: { method: 'GET', path: '/items' },
    sampleRequests: [] as never[],
    parameters: [
      {
        name: 'limit',
        location: 'query',
        required: true,
        example: 2,
        evidence: { class: 'openapi' },
      },
    ],
    source: {
      codeBlocks: [
        {
          index: 0,
          heading: 'Response',
          text: '{"ok":true}',
          requestCandidate: false,
        },
      ],
    },
  };
  const plan = generateVerificationCases(contract, config);

  assert.equal(plan.blockedReason, null);
  assert.equal(plan.cases[0].id, 'documented-example-1');
  assert.equal(
    plan.cases[0].request?.url,
    'https://api.example.test/items?limit=2',
  );
});

test('does not synthesize a baseline when any required parameter has no reproducible value', () => {
  for (const location of ['path', 'query', 'header', 'cookie'] as const) {
    const plan = generateVerificationCases(
      {
        endpoint: {
          method: 'GET',
          path: location === 'path' ? '/items/{value}' : '/items',
        },
        sampleRequests: [],
        parameters: [{ name: 'value', location, required: true }],
      },
      config,
    );
    assert.equal(plan.baseline, null, location);
    assert.match(plan.blockedReason ?? '', /reproducible baseline/, location);
  }

  const optional = generateVerificationCases(
    {
      endpoint: { method: 'GET', path: '/items' },
      sampleRequests: [],
      parameters: [{ name: 'q', location: 'query', required: false }],
    },
    config,
  );
  assert.equal(optional.baseline?.url, 'https://api.example.test/items');
});

test('synthesizes a baseline for an endpoint with no parameter list', () => {
  const plan = generateVerificationCases(
    {
      endpoint: { method: 'GET', path: '/health' },
      sampleRequests: [],
    },
    config,
  );

  assert.equal(plan.baseline?.url, 'https://api.example.test/health');
});

test('synthesizes documented required query, header, and cookie values', () => {
  const plan = generateVerificationCases(
    {
      endpoint: { method: 'GET', path: '/items' },
      sampleRequests: [],
      parameters: [
        {
          name: 'q',
          location: 'query',
          required: true,
          allowedValues: ['term'],
        },
        {
          name: 'X-Tenant',
          location: 'header',
          required: true,
          example: 'acme',
        },
        {
          name: 'session',
          location: 'cookie',
          required: true,
          default: 'abc',
        },
      ],
    },
    config,
  );

  assert.equal(new URL(plan.baseline!.url).searchParams.get('q'), 'term');
  assert.equal(plan.baseline?.headers['X-Tenant'], 'acme');
  assert.equal(plan.baseline?.headers.Cookie, 'session=abc');
});

test('documented header and cookie values never replace configured authentication', () => {
  const authenticated = structuredClone(config);
  authenticated.auth.headers = {
    authorization: 'Bearer configured',
    Cookie: 'session=configured',
  };
  const plan = generateVerificationCases(
    {
      endpoint: { method: 'GET', path: '/items' },
      sampleRequests: [],
      parameters: [
        {
          name: 'Authorization',
          location: 'header',
          required: true,
          example: 'Bearer documented',
        },
        {
          name: 'X-Tenant',
          location: 'header',
          required: true,
          example: 'acme',
        },
        {
          name: 'session',
          location: 'cookie',
          required: true,
          example: 'documented',
        },
      ],
    },
    authenticated,
  );

  assert.equal(plan.baseline?.headers.authorization, 'Bearer configured');
  assert.equal(plan.baseline?.headers.Cookie, 'session=configured');
  assert.equal(plan.baseline?.headers['X-Tenant'], 'acme');
  assert.equal(
    Object.keys(plan.baseline?.headers ?? {}).filter(
      (name) => name.toLowerCase() === 'authorization',
    ).length,
    1,
  );
});

test('only safe HTTP methods run by default; any other method, standard or not, is a write', () => {
  const request = (method: string) => ({
    method,
    url: 'https://api.example.test/items',
    headers: {},
  });
  const blocked = { dryRun: false, allowWriteMethods: false };
  for (const method of ['GET', 'HEAD', 'OPTIONS', 'TRACE', 'get', 'options']) {
    assert.equal(
      executionSafety(request(method), blocked).executable,
      true,
      method,
    );
  }
  // A manual contract's request example may name any method, so the policy cannot list only the familiar writes.
  for (const method of [
    'POST',
    'PUT',
    'PATCH',
    'DELETE',
    'PURGE',
    'MKCOL',
    'MOVE',
    'LINK',
    'purge',
  ]) {
    assert.equal(
      executionSafety(request(method), blocked).code,
      'write-method-blocked',
      method,
    );
    assert.equal(
      executionSafety(request(method), {
        dryRun: false,
        allowWriteMethods: true,
      }).executable,
      true,
      method,
    );
  }
});

test('requests outside the configured API origin are blocked by the shared safety policy', () => {
  const safety = executionSafety(
    {
      method: 'GET',
      url: 'https://production.example.test/items',
      headers: {},
    },
    {
      apiBaseUrl: 'https://api.example.test/v1',
      dryRun: false,
      allowWriteMethods: false,
    },
  );

  assert.equal(safety.executable, false);
  assert.equal(safety.code, 'request-origin-outside-api-base');
  assert.match(safety.reason ?? '', /configured API origin/);
});

test('a required request body is sent from its JSON example or blocks the synthesized baseline', () => {
  const body = (content: unknown[], required = true) => ({
    endpoint: { method: 'POST', path: '/widgets' },
    parameters: [
      {
        name: 'dry',
        location: 'query',
        type: 'boolean',
        required: false,
        example: true,
      },
    ],
    requestBody: { required, content },
  });

  // A documented JSON example becomes the body of the baseline and of every generated probe.
  const json = generateVerificationCases(
    body([
      {
        mediaType: 'application/json',
        schema: { type: 'object' },
        example: { name: 'demo' },
      },
    ]) as never,
    config as never,
  );
  assert.equal(json.blockedReason ?? undefined, undefined);
  assert.equal(json.baseline?.body, '{"name":"demo"}');
  assert.equal(json.baseline?.headers['Content-Type'], 'application/json');
  assert.ok(json.cases.length > 1);
  for (const testCase of json.cases)
    assert.equal(testCase.request?.body, '{"name":"demo"}', testCase.id);

  // No JSON example: nothing is planned, and the reason names the required body.
  for (const content of [
    [{ mediaType: 'application/json', schema: { type: 'object' } }],
    [{ mediaType: 'application/xml', example: '<widget/>' }],
    [],
  ]) {
    const blocked = generateVerificationCases(
      body(content) as never,
      config as never,
    );
    assert.equal(blocked.baseline, null);
    assert.deepEqual(blocked.cases, []);
    assert.match(blocked.blockedReason ?? '', /requires a request body/);
  }

  // An optional body is not synthesized, and the bodyless baseline stays plannable.
  const optional = generateVerificationCases(
    body(
      [{ mediaType: 'application/json', example: { name: 'demo' } }],
      false,
    ) as never,
    config as never,
  );
  assert.equal(optional.blockedReason ?? undefined, undefined);
  assert.equal(optional.baseline?.body, undefined);
});

test('a required body applies to documented request examples and respects their media type', () => {
  const sample = {
    method: 'POST',
    url: 'https://api.example.test/widgets',
  };
  const contract = {
    endpoint: { method: 'POST', path: '/widgets' },
    sampleRequests: [sample],
    requestBody: {
      required: true,
      content: [
        { mediaType: 'application/json', example: { name: 'standard' } },
        {
          mediaType: 'application/vnd.widget+json',
          example: { name: 'vendor' },
        },
      ],
    },
  };
  const filled = generateVerificationCases(contract, config);
  assert.equal(filled.baseline?.body, '{"name":"standard"}');
  assert.equal(filled.cases[0]?.request?.body, '{"name":"standard"}');
  assert.equal(filled.baseline?.headers['Content-Type'], 'application/json');

  const incompatible = {
    ...sample,
    headers: { 'Content-Type': 'application/xml' },
  };
  const blocked = generateVerificationCases(
    { ...contract, sampleRequests: [incompatible] },
    config,
  );
  assert.equal(blocked.baseline, null);
  assert.deepEqual(blocked.cases, []);
  assert.match(blocked.blockedReason ?? '', /requires a request body/);

  const usable = generateVerificationCases(
    {
      ...contract,
      sampleRequests: [
        incompatible,
        {
          ...sample,
          headers: {
            'content-type': 'application/vnd.widget+json; charset=utf-8',
          },
        },
      ],
    },
    config,
  );
  assert.equal(usable.baseline?.body, '{"name":"vendor"}');
  assert.deepEqual(
    usable.cases.map(({ id }) => id),
    ['documented-example-2'],
  );
});
