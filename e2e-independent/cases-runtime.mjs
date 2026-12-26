import { add, manualCase } from './cases-inputs.mjs';
import { manualOperation, ORIGINS, SOURCE } from './harness.mjs';
const outcomes = (c) =>
  (c.reports ?? []).flatMap((r) => r.executions ?? []).map((e) => e.result);
const raw = (c) =>
  Object.entries(c.artifacts)
    .filter(
      ([name]) => name.includes('/evidence/') && !name.endsWith('/index.json'),
    )
    .map(([, value]) => value);
const settings = (extra) => ({
  timeoutMs: 2000,
  retries: 0,
  concurrency: 1,
  minIntervalMsPerHost: 0,
  maxResponseBytes: 8192,
  ...extra,
});
const allFamiliesOff = {
  testOptionalOmission: false,
  testRequiredOmission: false,
  testBooleans: false,
  testEnums: false,
  testInvalidEnums: false,
  testDocumentedBounds: false,
};

for (const method of ['POST', 'PUT', 'PATCH', 'DELETE'])
  for (const allowed of [false, true])
    add(
      manualCase(
        `IA-036-${method}-${allowed ? 'allowed' : 'blocked'}`,
        `${method} safety ${allowed}`,
        {
          operation: manualOperation({
            endpoint: { method, path: '/widgets' },
            requestExamples: [{ method, url: `${ORIGINS.api}/widgets` }],
          }),
          config: { allowWriteMethods: allowed },
          traffic: { api: allowed ? [`${method} /widgets`] : 0 },
          verify: (c) => {
            c.assert.truth(
              'nonempty safety plan',
              c.plans?.some((p) => p.cases?.length),
              SOURCE.safety,
            );
            c.assert.equal(
              'exact execution safety',
              c.plans
                ?.flatMap((p) => p.cases)
                .map((x) => x.safety.classification),
              [allowed ? 'executable' : 'blocked'],
              SOURCE.safety,
            );
          },
        },
      ),
    );

for (const [key, url, auth] of [
  [
    'raw',
    `${ORIGINS.api}/widgets?key={{IA_MISSING}}`,
    { headers: {}, query: {} },
  ],
  [
    'encoded',
    `${ORIGINS.api}/widgets?key=%7B%7BIA_MISSING%7D%7D`,
    { headers: {}, query: {} },
  ],
  ['path', `${ORIGINS.api}/widgets/{unfilled}`, { headers: {}, query: {} }],
  [
    'environment',
    `${ORIGINS.api}/widgets`,
    { type: 'bearer', token: '${IA_TOKEN_NOT_IN_ENV}' },
  ],
])
  add(
    manualCase(`IA-037-${key}`, `Unresolved/empty input ${key}`, {
      operation: manualOperation({ requestExamples: [{ url }] }),
      config: { auth },
      traffic: { api: 0 },
      verify: (c) => {
        if (key === 'path')
          c.assert.equal(
            'unfilled path template blocks the request',
            (c.plans ?? []).flatMap((p) => p.cases.map((x) => x.safety)),
            [
              {
                classification: 'blocked',
                code: 'unresolved-placeholder',
                reason: 'unresolved credential or environment placeholder',
              },
            ],
            SOURCE.output,
          );
        else if (key === 'environment')
          c.assert.equal(
            'missing environment interpolates to empty credential and sends no authentication',
            c.traffic.find((e) => e.destination === 'api')?.headers
              .authorization,
            undefined,
            'docs/extension-api.md#authentication-providers',
          );
        else
          c.assert.truth(
            'unresolved credential requests skipped or blocked',
            (c.plans ?? []).some((p) =>
              p.cases.some((x) => x.safety.classification === 'blocked'),
            ) || outcomes(c).some((r) => r.execution === 'skipped'),
            SOURCE.safety,
          );
      },
    }),
  );

const acceptanceCases = [
  [
    'http-200',
    { classifier: 'http-status' },
    200,
    { ok: true },
    'accepted',
    'pass',
  ],
  [
    'http-404',
    { classifier: 'http-status' },
    404,
    { ok: true },
    'rejected',
    'fail',
  ],
  [
    'application-success',
    {
      classifier: 'application-status',
      applicationStatus: {
        fieldNames: ['status'],
        successValues: ['OK'],
        failureValues: ['ERROR'],
      },
    },
    200,
    { ok: true, status: 'OK' },
    'accepted',
    'pass',
  ],
  [
    'application-failure',
    {
      classifier: 'application-status',
      applicationStatus: {
        fieldNames: ['status'],
        successValues: ['OK'],
        failureValues: ['ERROR'],
      },
    },
    200,
    { ok: true, status: 'ERROR' },
    'rejected',
    'fail',
  ],
  [
    'application-unknown',
    {
      classifier: 'application-status',
      applicationStatus: {
        fieldNames: ['status'],
        successValues: ['OK'],
        failureValues: ['ERROR'],
      },
    },
    200,
    { ok: true, status: 'NEW' },
    'unknown',
    'indeterminate',
  ],
  [
    'boolean-true',
    { classifier: 'boolean-field', booleanField: { path: 'ok' } },
    200,
    { ok: true },
    'accepted',
    'pass',
  ],
  [
    'boolean-false',
    { classifier: 'boolean-field', booleanField: { path: 'ok' } },
    200,
    { ok: false },
    'rejected',
    'fail',
  ],
  [
    'boolean-missing',
    { classifier: 'boolean-field', booleanField: { path: 'accepted' } },
    200,
    { ok: true },
    'unknown',
    'indeterminate',
  ],
  [
    'boolean-nonboolean',
    { classifier: 'boolean-field', booleanField: { path: 'accepted' } },
    200,
    { ok: true, accepted: 'true' },
    'unknown',
    'indeterminate',
  ],
  [
    'boolean-inverted',
    {
      classifier: 'boolean-field',
      booleanField: { path: 'accepted', acceptedValue: false },
    },
    200,
    { ok: true, accepted: false },
    'accepted',
    'pass',
  ],
];
for (const [id, acceptance, status, body, state, overall] of acceptanceCases)
  add(
    manualCase(`IA-043-${id}`, `Classifier ${id}`, {
      operation: manualOperation(
        id.startsWith('application')
          ? {
              responseFields: [
                { path: 'ok', type: 'boolean', required: true },
                { path: 'status', type: 'string', required: true },
              ],
            }
          : {},
      ),
      config: { acceptance },
      setup: (c) => {
        c.handlers.api = () => ({ status, body });
      },
      verify: (c) => {
        c.assert.equal(
          'exact acceptance',
          outcomes(c).map((r) => r.acceptance),
          [state],
          SOURCE.results,
        );
        c.assert.equal(
          'exact overall result',
          outcomes(c).map((r) => r.overall),
          [overall],
          SOURCE.results,
        );
      },
    }),
  );

add(
  manualCase('IA-042-reset', 'Connection reset is execution-error', {
    setup: (c) => {
      c.handlers.api = () => ({ reset: true });
    },
    verify: (c) =>
      c.assert.equal(
        'network failure result',
        outcomes(c).map((r) => r.overall),
        ['execution-error'],
        SOURCE.results,
      ),
  }),
);
for (const [id, body] of [
  ['malformed', '{not-json'],
  ['missing', { other: true }],
  ['wrong-type', { ok: 'wrong' }],
])
  add(
    manualCase(`IA-044-${id}`, `Response basic contract ${id}`, {
      setup: (c) => {
        c.handlers.api = () => ({
          body,
          headers: { 'content-type': 'application/json' },
        });
      },
      verify: (c) => {
        if (id === 'malformed')
          c.assert.truth(
            'malformed expected JSON does not pass',
            outcomes(c).every((r) => r.overall !== 'pass'),
            SOURCE.results,
          );
        else
          c.assert.observation(
            `documented field ${id}: execution and findings recorded without assuming structural differences fail execution`,
            { results: outcomes(c), findings: c.artifacts['findings.json'] },
            'docs/how-it-works.md#three-validation-layers',
          );
      },
    }),
  );

for (const [length, cap, unicode] of [
  [128, 128, false],
  [129, 128, false],
  [129, 128, true],
])
  add(
    manualCase(
      `IA-049-${length}-${unicode ? 'utf8' : 'ascii'}`,
      `Capture ${length} bytes under ${cap} cap`,
      {
        config: { request: settings({ maxResponseBytes: cap }) },
        setup: (c) => {
          c.handlers.api = () => ({
            body: unicode ? 'a'.repeat(127) + 'خ' : 'a'.repeat(length),
            headers: { 'content-type': 'text/plain' },
          });
        },
        verify: (c) => {
          for (const e of raw(c)) {
            c.assert.truth(
              'capture byte bound',
              e.response.bodyBytes <= cap,
              SOURCE.matrix,
            );
            c.assert.equal(
              'truncation at exact boundary',
              e.response.bodyTruncated,
              length > cap,
              SOURCE.matrix,
            );
            c.assert.truth(
              'no partial UTF8 replacement',
              !e.response.bodyText?.includes('\ufffd'),
              SOURCE.matrix,
            );
          }
        },
      },
    ),
  );

for (const [scheme, auth, header, value, query] of [
  [
    'static',
    { headers: { 'X-Private': 'Ia-Static-37' }, query: {} },
    'x-private',
    'Ia-Static-37',
  ],
  [
    'static-query',
    { headers: {}, query: { credential: 'Ia+Query/37' } },
    null,
    'Ia+Query/37',
    'credential',
  ],
  [
    'static-query-ascii',
    { headers: {}, query: { credential: 'IaQueryPlain37' } },
    null,
    'IaQueryPlain37',
    'credential',
  ],
  [
    'bearer',
    { type: 'bearer', token: 'Ia-Bearer-37' },
    'authorization',
    'Bearer Ia-Bearer-37',
  ],
  [
    'basic',
    { type: 'basic', username: 'IaUser', password: 'Ia+Pass/37' },
    'authorization',
    `Basic ${Buffer.from('IaUser:Ia+Pass/37').toString('base64')}`,
  ],
  [
    'api-header',
    { type: 'api-key', in: 'header', name: 'X-Secret', value: 'Ia-Key-37' },
    'x-secret',
    'Ia-Key-37',
  ],
  [
    'api-query',
    {
      type: 'api-key',
      in: 'query',
      name: 'credential',
      value: 'Ia-KeyQuery-37',
    },
    null,
    'Ia-KeyQuery-37',
    'credential',
  ],
  [
    'cookie',
    { type: 'cookie', name: 'session', value: 'Ia-Cookie-37' },
    'cookie',
    'session=Ia-Cookie-37',
  ],
  ['empty-bearer', { type: 'bearer', token: '' }, 'authorization', undefined],
])
  add(
    manualCase(
      `IA-051-${scheme}`,
      `Authentication ${scheme} reaches strict receiver and is redacted`,
      {
        config: { auth },
        setup: (c) => {
          c.secrets.push(
            ...Object.values(auth).filter(
              (x) => typeof x === 'string' && x.startsWith('Ia'),
            ),
            ...(auth.headers ? Object.values(auth.headers) : []),
            ...(auth.query ? Object.values(auth.query) : []),
          );
          if (scheme === 'basic')
            c.secrets.push(
              'IaUser:Ia+Pass/37',
              Buffer.from('IaUser:Ia+Pass/37').toString('base64'),
            );
          c.handlers.api = (event, url) => {
            const actual = query
              ? url.searchParams.get(query)
              : event.headers[header];
            return {
              status: actual === value ? 200 : 401,
              body: {
                ok: actual === value,
                echo: actual ?? 'none',
                nested: {
                  url: `${ORIGINS.api}/echo?credential=${encodeURIComponent(actual ?? 'none')}`,
                },
              },
            };
          };
        },
        verify: (c) => {
          const e = c.traffic.find((e) => e.destination === 'api');
          c.assert.equal(
            'exact received credential',
            query
              ? new URL(e.path, ORIGINS.api).searchParams.get(query)
              : e?.headers[header],
            value,
            SOURCE.plugin,
          );
          c.assert.equal(
            'authenticated response accepted',
            outcomes(c).map((r) => r.overall),
            ['pass'],
            SOURCE.results,
          );
        },
      },
    ),
  );

const probeFixtures = [
  [
    'optional',
    'testOptionalOmission',
    {
      name: 'mode',
      location: 'query',
      type: 'string',
      required: false,
      example: 'a',
    },
    'mode=a',
    ['GET /widgets', 'GET /widgets?mode=a'],
    (url) => true,
  ],
  [
    'required',
    'testRequiredOmission',
    {
      name: 'mode',
      location: 'query',
      type: 'string',
      required: true,
      example: 'a',
    },
    'mode=a',
    ['GET /widgets', 'GET /widgets?mode=a'],
    (url) => url.searchParams.has('mode'),
  ],
  [
    'boolean',
    'testBooleans',
    { name: 'mode', location: 'query', type: 'boolean', example: true },
    'mode=true',
    ['GET /widgets?mode=false', 'GET /widgets?mode=true'],
    (url) => ['true', 'false'].includes(url.searchParams.get('mode')),
  ],
  [
    'enum',
    'testEnums',
    {
      name: 'mode',
      location: 'query',
      type: 'string',
      enum: ['a', 'b'],
      example: 'a',
    },
    'mode=a',
    ['GET /widgets?mode=a', 'GET /widgets?mode=b'],
    (url) => ['a', 'b'].includes(url.searchParams.get('mode')),
  ],
  [
    'bounds',
    'testDocumentedBounds',
    {
      name: 'mode',
      location: 'query',
      type: 'integer',
      minimum: 1,
      maximum: 3,
      example: 2,
    },
    'mode=2',
    ['GET /widgets?mode=1', 'GET /widgets?mode=2', 'GET /widgets?mode=3'],
    (url) => [1, 2, 3].includes(Number(url.searchParams.get('mode'))),
  ],
];
for (const [name, family, parameter, query, requests, accept] of probeFixtures)
  add(
    manualCase(`IA-039-${name}`, `Strict API confirms ${name} probes`, {
      operation: manualOperation({
        parameters: [parameter],
        requestExamples: [{ url: `${ORIGINS.api}/widgets?${query}` }],
      }),
      config: {
        probe: {
          ...allFamiliesOff,
          [family]: true,
          maxGeneratedPerEndpoint: 12,
        },
      },
      traffic: { api: requests },
      setup: (c) => {
        c.handlers.api = (event, url) => ({
          status: accept(url) ? 200 : 400,
          body: { ok: accept(url) },
        });
      },
      verify: (c) => {
        c.assert.truth(
          'at least one generated probe',
          c.plans.some((p) => p.selection.generatedSelected > 0),
          SOURCE.probes,
        );
        c.assert.truth(
          'all strict expected probes confirmed',
          outcomes(c).every((r) => r.overall === 'pass'),
          SOURCE.results,
        );
      },
    }),
  );
add(
  manualCase(
    'IA-039-invalid-integer',
    'Numeric invalid enum retains numeric type',
    {
      operation: manualOperation({
        parameters: [
          {
            name: 'mode',
            location: 'query',
            type: 'integer',
            enum: [1, 2],
            example: 1,
          },
        ],
        requestExamples: [{ url: `${ORIGINS.api}/widgets?mode=1` }],
      }),
      config: {
        probe: {
          ...allFamiliesOff,
          testInvalidEnums: true,
          maxGeneratedPerEndpoint: 1,
        },
      },
      traffic: { api: 2 },
      setup: (c) => {
        c.handlers.api = (e, url) => ({
          status: [1, 2].includes(Number(url.searchParams.get('mode')))
            ? 200
            : 400,
          body: { ok: true },
        });
      },
      verify: (c) => {
        const requests = c.traffic.filter((e) => e.destination === 'api');
        const values = requests.map((e) =>
          new URL(e.path, ORIGINS.api).searchParams.get('mode'),
        );
        c.assert.truth(
          'one out-of-range numeric value',
          values.some(
            (v) => /^[-+]?\d+(\.\d+)?$/.test(v) && ![1, 2].includes(Number(v)),
          ),
          SOURCE.probes,
        );
        c.assert.truth(
          'negative probe confirms rejection',
          outcomes(c).every((r) => r.overall === 'pass'),
          SOURCE.results,
        );
      },
    },
  ),
);

for (const cap of [0, 1, 3])
  add(
    manualCase(`IA-040-cap-${cap}`, `Global generated cap ${cap}`, {
      operation: manualOperation({
        parameters: [
          {
            name: 'mode',
            location: 'query',
            type: 'string',
            required: false,
            enum: ['a', 'b', 'c', 'd'],
            example: 'a',
          },
        ],
        requestExamples: [{ url: `${ORIGINS.api}/widgets?mode=a` }],
      }),
      config: { probe: { maxGeneratedPerEndpoint: cap } },
      traffic: { api: cap + 1 },
      verify: (c) => {
        c.assert.equal(
          'selected generated probes',
          c.plans[0]?.selection.generatedSelected,
          cap,
          SOURCE.probes,
        );
        c.assert.truth(
          'omitted probes explained',
          c.plans[0]?.omitted.length > 0,
          SOURCE.output,
        );
      },
    }),
  );

for (const foreign of [false, true])
  for (const status of [301, 302, 303, 307, 308])
    add(
      manualCase(
        `IA-082-${status}-${foreign ? 'foreign' : 'same'}`,
        `Runtime ${status} redirect containment`,
        {
          traffic: { api: foreign ? 1 : 2 },
          setup: (c) => {
            c.handlers.api = (event, url) =>
              url.pathname === '/widgets'
                ? {
                    status,
                    headers: {
                      location: `${foreign ? ORIGINS.forbidden : ORIGINS.api}/final`,
                    },
                    body: 'redirect',
                  }
                : { body: { ok: true } };
          },
          verify: (c) => {
            c.assert.equal(
              'redirect target visited only when same origin',
              c.traffic.filter(
                (e) => e.destination === 'api' && e.path === '/final',
              ).length,
              foreign ? 0 : 1,
              'docs/mutation-pilot.md',
            );
          },
        },
      ),
    );

for (const delayed of [false, true])
  add(
    manualCase(
      `IA-050-timeout-${delayed ? 'slow' : 'fast'}`,
      `Configured timeout ${delayed ? 'aborts' : 'permits'} response`,
      {
        config: { request: settings({ timeoutMs: 250 }) },
        setup: (c) => {
          c.handlers.api = () => ({
            delay: delayed ? 8000 : 20,
            body: { ok: true },
          });
        },
        verify: (c) => {
          c.assert.equal(
            'timeout result',
            outcomes(c).map((r) => r.overall),
            [delayed ? 'execution-error' : 'pass'],
            SOURCE.results,
          );
          c.assert.truth(
            'finite timeout deadline',
            c.result.duration < 6000,
            SOURCE.safety,
          );
        },
      },
    ),
  );

for (const disabled of [false, true])
  add(
    manualCase(
      `IA-061-dry-runtime-${disabled ? 'disabled' : 'default'}`,
      'Runtime proof remains mandatory in dry mode',
      {
        mode: disabled ? 'stop' : 'dry',
        traffic: { api: 0 },
        config: {
          dryRun: true,
          ...(disabled
            ? {
                readiness: {
                  gates: { 'runtime-validation': { enabled: false } },
                },
              }
            : {}),
        },
        verify: (c) => {
          if (disabled)
            c.assert.truth(
              'actionable refusal to disable runtime proof',
              c.result.stderr.includes('cannot be disabled'),
              SOURCE.readiness,
            );
          else
            c.assert.equal(
              'not candidate-ready without runtime',
              c.artifacts['release-readiness.json']?.outcome ===
                'candidate-ready',
              false,
              SOURCE.readiness,
            );
        },
      },
    ),
  );

for (const [variant, secret, auth] of [
  ['query', 'xy', { headers: {}, query: { credential: 'xy' } }],
  ['header', 'xy', { headers: { 'X-Private': 'xy' }, query: {} }],
  [
    'query-long-control',
    'xy123456',
    { headers: {}, query: { credential: 'xy123456' } },
  ],
  [
    'api-key-control',
    'xy',
    { type: 'api-key', in: 'query', name: 'credential', value: 'xy' },
  ],
])
  add(
    manualCase(
      `IA-051-static-short-${variant}`,
      `Configured short credential ${variant} remains redacted`,
      {
        config: { auth },
        setup: (c) => {
          c.secrets.push(secret);
          c.handlers.api = (e, url) => {
            const actual =
              variant === 'header'
                ? e.headers['x-private']
                : url.searchParams.get('credential');
            return {
              status: actual === secret ? 200 : 401,
              body: { ok: actual === secret, echo: actual ?? 'missing' },
            };
          };
        },
        verify: (c) => {
          const event = c.traffic.find((e) => e.destination === 'api');
          c.assert.equal(
            'configured short credential actually received',
            variant === 'header'
              ? event?.headers['x-private']
              : new URL(event.path, ORIGINS.api).searchParams.get('credential'),
            secret,
            'docs/configuration.md#authentication',
          );
          c.assert.equal(
            'short configured credential reflection redacted',
            raw(c)[0]?.response?.json?.echo,
            '[REDACTED]',
            'docs/configuration.md#authentication',
          );
        },
      },
    ),
  );
