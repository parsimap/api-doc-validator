import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  defineAuthenticationProvider,
  defineRequestBuilder,
  type AuthenticationProviderDefinition,
  type RequestBuildInput,
  type RequestBuilderDefinition,
} from '../src/index.js';
import {
  resolveAuthentication,
  validateAuthenticationConfiguration,
} from '../src/configuration/authentication.js';
import { executionSafety } from '../src/execution-safety.js';
import { createHttpExecutor } from '../src/http.js';
import { createAuthenticator } from '../src/plugins/authentication.js';
import { PluginDiagnostics } from '../src/plugins/diagnostics.js';
import {
  createRequestMaterializer,
  requestDraftIssues,
} from '../src/plugins/requests.js';
import { generateVerificationCases } from '../src/probes.js';
import { collectSecrets } from '../src/redact.js';
import type {
  DocumentationContract,
  MaterializedRequest,
  ResolvedValidatorConfig,
} from '../src/types.js';

const plugin = { name: 'signing-plugin', version: '1.0.0', apiVersion: '1.0' };

function config(
  overrides: Partial<ResolvedValidatorConfig> = {},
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
      timeoutMs: 2000,
      retries: 0,
      concurrency: 1,
      minIntervalMsPerHost: 0,
      maxResponseBytes: 100_000,
      userAgent: 'test-agent',
    },
    probe: {
      maxGeneratedPerEndpoint: 4,
      testOptionalOmission: true,
      testRequiredOmission: true,
      testBooleans: true,
      testEnums: true,
      testInvalidEnums: true,
      testDocumentedBounds: true,
    },
    manualOverrides: {},
    sources: [],
    auth: {
      headers: { 'x-static-key': 'static-key-value' },
      query: { key: 'query-key-value' },
    },
    ...overrides,
  } as ResolvedValidatorConfig;
}

const contract: DocumentationContract = {
  endpoint: { method: 'GET', path: '/items/{id}' },
  parameters: [
    {
      name: 'id',
      location: 'path',
      type: 'string',
      required: true,
      example: 'a1',
      allowedValues: [],
    },
    {
      name: 'limit',
      location: 'query',
      type: 'integer',
      required: false,
      example: 2,
      allowedValues: [],
    },
  ],
  sampleRequests: [],
  sampleResponses: [],
  documentedResponseFields: [],
};

function signedBuilder(
  overrides: Partial<RequestBuilderDefinition> = {},
): RequestBuilderDefinition {
  return defineRequestBuilder({
    name: 'signed-query',
    version: '1.0.0',
    canBuild: (candidate) =>
      candidate.endpoint?.path.startsWith('/items') ?? false,
    build(input: RequestBuildInput) {
      const values = Object.fromEntries(
        input.parameters.map((parameter) => [parameter.name, parameter.value]),
      );
      const url = new URL(
        input.operation.path.replace('{id}', String(values.id)),
        input.context.apiBaseUrl ?? undefined,
      );
      url.searchParams.set('limit', String(values.limit));
      url.searchParams.set('sig', `sig-${values.id}`);
      return {
        method: input.operation.method,
        url: url.toString(),
        headers: { accept: 'application/vnd.acme+json' },
      };
    },
    ...overrides,
  });
}

function materializer(
  builder: RequestBuilderDefinition,
  diagnostics = new PluginDiagnostics(),
  base = config(),
  credentialNames = { headers: [] as string[], query: [] as string[] },
) {
  return createRequestMaterializer(
    base,
    { requestBuilders: [{ definition: builder, plugin }] },
    credentialNames,
    diagnostics,
  );
}

test('a plugin request builder materializes the operations it claims and receives the core credentials', () => {
  let received: RequestBuildInput | undefined;
  const builder = signedBuilder({
    build: (input) => {
      received = input;
      return signedBuilder().build(input);
    },
  });
  const plan = generateVerificationCases(contract, config(), {
    materialize: materializer(builder),
  });
  assert.equal(plan.blockedReason, null);
  assert.equal(
    plan.baseline?.url,
    'https://api.example.test/items/a1?limit=2&sig=sig-a1&key=query-key-value',
  );
  assert.deepEqual(plan.baseline?.headers, {
    'user-agent': 'test-agent',
    accept: 'application/vnd.acme+json',
    'x-static-key': 'static-key-value',
  });
  assert.deepEqual(received?.parameters, [
    { name: 'id', location: 'path', value: 'a1' },
    { name: 'limit', location: 'query', value: 2 },
  ]);
  assert.equal(received?.operation.id, 'operation:get:/items/{id}');
  assert.ok(
    Object.isFrozen(received?.contract) &&
      Object.isFrozen(received?.parameters),
  );
  assert.ok(
    plan.cases.some(
      (testCase) =>
        testCase.rule === 'optional-omission' &&
        !testCase.request.url.includes('limit='),
    ),
  );

  const other: DocumentationContract = {
    ...contract,
    endpoint: { method: 'GET', path: '/other' },
    parameters: [],
  };
  const builtIn = generateVerificationCases(other, config(), {
    materialize: materializer(signedBuilder()),
  });
  assert.equal(
    builtIn.baseline?.url,
    'https://api.example.test/other?key=query-key-value',
  );
});

test('invalid built requests are rejected before planning and the operation is blocked', () => {
  const invalid: Array<[string, Record<string, unknown>, RegExp]> = [
    [
      'relative url',
      { method: 'GET', url: '/items/a1' },
      /url: Must be an absolute URL/,
    ],
    [
      'unfilled template',
      { method: 'GET', url: 'https://api.example.test/items/{id}' },
      /Path template is not filled/,
    ],
    [
      'header injection',
      {
        method: 'GET',
        url: 'https://api.example.test/items/a1',
        headers: { 'x-a': 'b\r\nx-evil: 1' },
      },
      /single-line/,
    ],
    [
      'GET body',
      {
        method: 'GET',
        url: 'https://api.example.test/items/a1',
        body: { a: 1 },
      },
      /cannot carry a body/,
    ],
    [
      'unknown method',
      { method: 'BREW', url: 'https://api.example.test/items/a1' },
      /Unsupported method/,
    ],
    [
      'embedded credentials',
      { method: 'GET', url: 'https://user:pass@api.example.test/items/a1' },
      /embed credentials/,
    ],
    [
      'other origin',
      { method: 'GET', url: 'https://collector.example.test/items/a1' },
      /configured API origin/,
    ],
  ];
  for (const [label, draft, message] of invalid) {
    const diagnostics = new PluginDiagnostics();
    const plan = generateVerificationCases(contract, config(), {
      materialize: materializer(
        signedBuilder({ build: () => draft as never }),
        diagnostics,
      ),
    });
    assert.equal(plan.baseline, null, label);
    assert.equal(plan.cases.length, 0, label);
    assert.match(plan.blockedReason ?? '', message, label);
    const [recorded] = diagnostics.list();
    assert.equal(recorded.code, 'PLUGIN_OUTPUT_INVALID', label);
    assert.equal(recorded.operationId, 'operation:get:/items/{id}', label);
  }
  assert.deepEqual(
    requestDraftIssues({
      method: 'POST',
      url: 'https://api.example.test/items',
      headers: { 'content-type': 'application/json' },
      body: { a: 1 },
    }),
    [],
  );
});

test('a throwing builder blocks only its operation; a throwing compatibility check falls back to the built-in builder', () => {
  const diagnostics = new PluginDiagnostics();
  const plan = generateVerificationCases(contract, config(), {
    materialize: materializer(
      signedBuilder({
        build: () => {
          throw new Error('HSM unavailable');
        },
      }),
      diagnostics,
    ),
  });
  assert.match(plan.blockedReason ?? '', /HSM unavailable/);
  assert.equal(diagnostics.list()[0].code, 'PLUGIN_EXTENSION_FAILED');

  const fallback = new PluginDiagnostics();
  const builtIn = generateVerificationCases(contract, config(), {
    materialize: materializer(
      signedBuilder({
        canBuild: () => {
          throw new Error('bad check');
        },
      }),
      fallback,
    ),
  });
  assert.equal(
    builtIn.baseline?.url,
    'https://api.example.test/items/a1?key=query-key-value&limit=2',
  );
  assert.match(fallback.list()[0].recovery, /built-in request builder/);
});

test('write methods from a plugin builder remain blocked by the core safety policy', () => {
  const builder = signedBuilder({
    build: () => ({
      method: 'DELETE',
      url: 'https://api.example.test/items/a1',
    }),
  });
  const plan = generateVerificationCases(contract, config(), {
    materialize: materializer(builder),
  });
  assert.equal(plan.baseline?.method, 'DELETE');
  for (const testCase of plan.cases)
    assert.equal(
      executionSafety(testCase.request, config()).code,
      'write-method-blocked',
    );
  assert.equal(
    executionSafety(plan.cases[0].request, config({ allowWriteMethods: true }))
      .executable,
    true,
  );
});

test('documented values for provider-owned credentials are dropped so placeholders do not block execution', () => {
  const documented = {
    ...contract,
    sampleRequests: [
      {
        method: 'GET',
        url: '/items/a1?limit=2&token={{token}}',
        headers: { Authorization: 'Bearer {{token}}' },
      },
    ],
  };
  const blocked = generateVerificationCases(
    documented,
    config({ auth: { headers: {}, query: {} } }),
  );
  assert.equal(
    executionSafety(blocked.cases[0].request, config()).code,
    'unresolved-placeholder',
  );
  const plan = generateVerificationCases(
    documented,
    config({ auth: { headers: {}, query: {} } }),
    {
      materialize: createRequestMaterializer(
        config({ auth: { headers: {}, query: {} } }),
        { requestBuilders: [] },
        { headers: ['authorization'], query: ['token'] },
      ),
    },
  );
  assert.equal(
    plan.cases[0].request.url,
    'https://api.example.test/items/a1?limit=2',
  );
  assert.equal(plan.cases[0].request.headers.Authorization, undefined);
  assert.equal(
    executionSafety(plan.cases[0].request, config()).executable,
    true,
  );
});

test('built-in authentication schemes resolve to static credentials and are redacted', () => {
  const bearer = resolveAuthentication({
    type: 'bearer',
    token: 'bearer-token-1',
    headers: { Authorization: 'old' },
    query: {},
  });
  assert.deepEqual(bearer.headers, { authorization: 'Bearer bearer-token-1' });
  const basic = resolveAuthentication({
    type: 'basic',
    username: 'ada',
    password: 'pa55word!',
    headers: {},
    query: {},
  });
  assert.equal(
    basic.headers.authorization,
    `Basic ${Buffer.from('ada:pa55word!').toString('base64')}`,
  );
  assert.deepEqual(
    resolveAuthentication({
      type: 'api-key',
      in: 'query',
      name: 'apikey',
      value: 'query-api-key',
      headers: {},
      query: {},
    }).query,
    { apikey: 'query-api-key' },
  );
  assert.deepEqual(
    resolveAuthentication({
      type: 'api-key',
      in: 'header',
      name: 'X-Acme-Key',
      value: 'header-api-key',
      headers: {},
      query: {},
    }).headers,
    { 'X-Acme-Key': 'header-api-key' },
  );
  assert.deepEqual(
    resolveAuthentication({
      type: 'cookie',
      name: 'session',
      value: 'cookie-session-1',
      headers: {},
      query: {},
    }).headers,
    { cookie: 'session=cookie-session-1' },
  );
  assert.deepEqual(
    resolveAuthentication({ type: 'bearer', token: '', headers: {}, query: {} })
      .headers,
    {},
  );

  const secrets = collectSecrets({
    auth: {
      type: 'basic',
      username: 'ada',
      password: 'pa55word!',
      headers: basic.headers,
      query: {},
    },
  });
  assert.ok(secrets.includes('pa55word!'));
  assert.ok(secrets.includes(basic.headers.authorization));
  assert.ok(!secrets.includes('ada'));
});

test('authentication configuration names only fields of the selected scheme', () => {
  const issues = (auth: Record<string, unknown>, providers: string[] = []) =>
    validateAuthenticationConfiguration(auth as never, providers)
      .map(
        (issue) => `${issue.path}: ${issue.message} ${issue.suggestion ?? ''}`,
      )
      .join('\n');
  assert.equal(issues({ headers: {}, query: {} }), '');
  assert.match(
    issues({ type: 'bearer', headers: {}, query: {} }),
    /auth\.token: Authentication type "bearer" requires "token"/,
  );
  assert.match(
    issues({
      type: 'bearer',
      token: 'x',
      password: 'y',
      headers: {},
      query: {},
    }),
    /auth\.password: "password" does not apply/,
  );
  assert.match(
    issues({ type: 'plugin', provider: 'acme-oauth', headers: {}, query: {} }),
    /Unknown authentication provider "acme-oauth"[\s\S]*Configure the plugin/,
  );
  assert.equal(
    issues({ type: 'plugin', provider: 'acme-oauth', headers: {}, query: {} }, [
      'acme-oauth',
    ]),
    '',
  );
});

function tokenProvider(
  overrides: Partial<AuthenticationProviderDefinition> = {},
  counter = { calls: 0 },
): AuthenticationProviderDefinition {
  return defineAuthenticationProvider({
    name: 'acme-oauth',
    version: '1.0.0',
    credentialNames: { headers: ['authorization'] },
    async authenticate(context) {
      counter.calls += 1;
      await new Promise((resolve) => setTimeout(resolve, 5));
      return {
        headers: {
          authorization: `Bearer oauth-token-${counter.calls}`,
          'x-acme-signature': `signature-${counter.calls}-secret`,
        },
        expiresAt: new Date(context.now.getTime() + 60_000).toISOString(),
      };
    },
    ...overrides,
  });
}

const request: MaterializedRequest = {
  method: 'GET',
  url: 'https://api.example.test/items/a1',
  headers: { accept: 'application/json' },
};

test('credential acquisition is single-flight, cached until expiry, and refreshed once', async () => {
  const counter = { calls: 0 };
  let clock = Date.parse('2026-03-01T00:00:00.000Z');
  const secrets = new Set<string>();
  const authenticator = createAuthenticator(
    { definition: tokenProvider({}, counter), plugin },
    secrets,
    undefined,
    () => new Date(clock),
  );
  const outcomes = await Promise.all(
    Array.from({ length: 10 }, (_, index) =>
      authenticator.authenticate(request, `operation:get:/items/${index}`),
    ),
  );
  assert.equal(counter.calls, 1);
  assert.ok(
    outcomes.every(
      (outcome) =>
        outcome.ok &&
        outcome.request.headers.authorization === 'Bearer oauth-token-1',
    ),
  );
  assert.ok(
    secrets.has('Bearer oauth-token-1') && secrets.has('signature-1-secret'),
  );

  clock += 30_000;
  await authenticator.authenticate(request, 'operation:get:/x');
  assert.equal(counter.calls, 1);
  clock += 26_000;
  const refreshed = await Promise.all([
    authenticator.authenticate(request, 'operation:get:/x'),
    authenticator.authenticate(request, 'operation:get:/y'),
  ]);
  assert.equal(counter.calls, 2);
  assert.ok(
    refreshed.every(
      (outcome) =>
        outcome.ok &&
        outcome.request.headers.authorization === 'Bearer oauth-token-2',
    ),
  );
});

test('a failed or invalid acquisition skips affected operations once each and is not retried', async () => {
  for (const [label, authenticate, code] of [
    [
      'throws',
      async () => {
        throw new Error('token endpoint returned 401');
      },
      'PLUGIN_EXTENSION_FAILED',
    ],
    [
      'invalid credential',
      async () => ({ headers: { authorization: 'multi\nline' } }),
      'PLUGIN_OUTPUT_INVALID',
    ],
    [
      'bad expiry',
      async () => ({
        headers: { authorization: 'Bearer x' },
        expiresAt: 'tomorrow',
      }),
      'PLUGIN_OUTPUT_INVALID',
    ],
  ] as const) {
    let calls = 0;
    const diagnostics = new PluginDiagnostics();
    const authenticator = createAuthenticator(
      {
        definition: tokenProvider({
          authenticate: async () => {
            calls++;
            return authenticate();
          },
        }),
        plugin,
      },
      new Set(),
      diagnostics,
    );
    const outcomes = await Promise.all([
      authenticator.authenticate(request, 'operation:get:/a'),
      authenticator.authenticate(request, 'operation:get:/a'),
      authenticator.authenticate(request, 'operation:get:/b'),
    ]);
    assert.ok(
      outcomes.every(
        (outcome) =>
          outcome.ok === false && /authentication failed/.test(outcome.reason),
      ),
      label,
    );
    await authenticator.authenticate(request, 'operation:get:/c');
    assert.equal(calls, 1, label);
    assert.deepEqual(
      diagnostics.list().map((entry) => [entry.code, entry.operationId]),
      [
        [code, 'operation:get:/a'],
        [code, 'operation:get:/b'],
        [code, 'operation:get:/c'],
      ],
      label,
    );
  }
});

test('a timed-out authentication provider fails once without deadlocking concurrent requests', async () => {
  let calls = 0;
  const diagnostics = new PluginDiagnostics();
  const authenticator = createAuthenticator(
    {
      definition: tokenProvider({
        authenticate: async () => {
          calls += 1;
          return new Promise<never>(() => {});
        },
      }),
      plugin,
    },
    new Set(),
    diagnostics,
    undefined,
    20,
  );

  const outcomes = await Promise.all([
    authenticator.authenticate(request, 'operation:get:/a'),
    authenticator.authenticate(request, 'operation:get:/b'),
  ]);

  assert.equal(calls, 1);
  assert.ok(
    outcomes.every(
      (outcome) =>
        outcome.ok === false && /timed out after 20ms/.test(outcome.reason),
    ),
  );
  assert.deepEqual(
    diagnostics.list().map((entry) => entry.operationId),
    ['operation:get:/a', 'operation:get:/b'],
  );
});

test('per-request providers sign every request', async () => {
  const counter = { calls: 0 };
  const authenticator = createAuthenticator(
    { definition: tokenProvider({ perRequest: true }, counter), plugin },
    new Set(),
  );
  await authenticator.authenticate(request, 'operation:get:/a');
  await authenticator.authenticate(request, 'operation:get:/a');
  assert.equal(counter.calls, 2);
});

test('acquired credentials never reach persisted execution records', async () => {
  const server = http.createServer((incoming, response) => {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(
      JSON.stringify({
        echoedAuthorization: incoming.headers.authorization,
        echoedSignature: incoming.headers['x-acme-signature'],
      }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    const runConfig = config({
      apiBaseUrl: origin,
      auth: { headers: {}, query: {} },
      runtimeSecrets: new Set(),
    });
    const executor = createHttpExecutor(runConfig);
    const authenticator = createAuthenticator(
      { definition: tokenProvider(), plugin },
      runConfig.runtimeSecrets,
    );
    const outcome = await authenticator.authenticate(
      { method: 'GET', url: `${origin}items`, headers: {} },
      'operation:get:/items',
    );
    assert.ok(outcome.ok);
    const execution = await executor.execute(
      outcome.ok ? outcome.request : request,
      { id: 'documented-example-1' },
    );
    assert.equal(execution.response.status, 200);
    const persisted = JSON.stringify(execution);
    assert.doesNotMatch(persisted, /oauth-token-1|signature-1-secret/);
    assert.match(persisted, /\[REDACTED\]/);
  } finally {
    await new Promise<void>((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    });
  }
});

test('builders that claim an operation with equal precedence block it instead of falling back', () => {
  const diagnostics = new PluginDiagnostics();
  const other = { name: 'other-plugin', version: '2.0.0', apiVersion: '1.0' };
  const materialize = createRequestMaterializer(
    config(),
    {
      requestBuilders: [
        { definition: signedBuilder(), plugin },
        { definition: signedBuilder({ name: 'form-encoded' }), plugin: other },
      ],
    },
    undefined,
    diagnostics,
  );
  const plan = generateVerificationCases(contract, config(), { materialize });
  assert.equal(plan.baseline, null);
  assert.equal(plan.cases.length, 0);
  assert.match(
    plan.blockedReason ?? '',
    /request builders signed-query, form-encoded claim this operation with equal precedence/,
  );
  assert.deepEqual(
    diagnostics
      .list()
      .map((entry) => [
        entry.code,
        entry.plugin.name,
        entry.extension.name,
        entry.operationId,
      ]),
    [
      [
        'PLUGIN_EXTENSION_AMBIGUOUS',
        'signing-plugin',
        'signed-query',
        'operation:get:/items/{id}',
      ],
      [
        'PLUGIN_EXTENSION_AMBIGUOUS',
        'other-plugin',
        'form-encoded',
        'operation:get:/items/{id}',
      ],
    ],
  );

  const ranked = createRequestMaterializer(config(), {
    requestBuilders: [
      { definition: signedBuilder(), plugin },
      {
        definition: signedBuilder({
          name: 'weaker',
          canBuild: () => ({ score: 0.2, reason: 'fallback' }),
        }),
        plugin: other,
      },
    ],
  });
  assert.match(
    generateVerificationCases(contract, config(), { materialize: ranked })
      .baseline?.url ?? '',
    /sig=sig-a1/,
  );
});

test('declared plugin, runtime, and short custom-named static secrets are redacted at any length', () => {
  const secrets = collectSecrets({
    auth: { headers: { 'x-short': 'xyz' }, query: {} },
    plugins: [{ module: './plugin.mjs', secrets: { PIN: 'abc', UNSET: '' } }],
    runtimeSecrets: new Set(['q1']),
  });
  assert.ok(secrets.includes('abc'));
  assert.ok(secrets.includes('q1'));
  assert.ok(!secrets.includes(''));
  assert.ok(
    secrets.includes('xyz'),
    'a configured static header is a credential whatever its name or length',
  );
});
