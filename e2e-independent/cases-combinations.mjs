import { add, manualCase, specCase } from './cases-inputs.mjs';
import {
  ORIGINS,
  SOURCE,
  manualOperation,
  specDocument,
  htmlDocument,
} from './harness.mjs';
import { contracts, codes } from './cases-openapi.mjs';
import { collection, operationReport } from './cases-models.mjs';
import { pluginSource } from './cases-plugins.mjs';
import { normalizedContract } from './cases-artifacts.mjs';

for (const key of ['GET /widgets', '/widgets', 'GET /unmatched'])
  add(
    manualCase(
      `IA-013-${key.startsWith('GET /unmatched') ? 'unmatched' : key.startsWith('GET') ? 'method' : 'path'}`,
      'Manual override targeting is explicit evidence',
      {
        operation: manualOperation({
          parameters: [
            { name: 'limit', location: 'query', type: 'integer', example: 2 },
          ],
        }),
        config: {
          manualOverrides: {
            [key]: {
              parameters: [
                {
                  name: 'limit',
                  location: 'query',
                  type: 'integer',
                  example: '۱۲',
                },
              ],
            },
          },
        },
        verify: (c) => {
          c.assert.equal(
            'normalized targeted override',
            contracts(c)[0]?.parameters[0]?.example,
            key === 'GET /unmatched' ? 2 : 12,
            SOURCE.matrix,
          );
          if (key !== 'GET /unmatched')
            c.assert.truth(
              'original plus override values retained',
              c.artifacts['evidence-ledger.json']?.evidence?.some(
                (e) => e.value === 2,
              ) &&
                c.artifacts['evidence-ledger.json']?.evidence?.some(
                  (e) => e.value === 12,
                ),
              SOURCE.matrix,
            );
        },
      },
    ),
  );
add({
  id: 'IA-013-url-rescue',
  name: 'Exact URL override rescues unrecognized page',
  source: SOURCE.matrix,
  traffic: { docs: ['GET /docs/page'], api: 1 },
  prepare: async (c) => {
    c.handlers.docs = () => ({
      body: '<html><main>Proprietary content</main></html>',
    });
    return {
      sources: [
        {
          id: 'docs',
          kind: 'documentation/html',
          location: `${ORIGINS.docs}/docs/`,
          pages: ['page'],
        },
      ],
      manualOverrides: { [`${ORIGINS.docs}/docs/page`]: normalizedContract() },
    };
  },
  verify: (c) =>
    c.assert.equal(
      'rescued intended operation',
      contracts(c)[0]?.operation.path,
      '/widgets',
      SOURCE.matrix,
    ),
});
add(
  manualCase(
    'IA-015-modalities',
    'Declared, observed and explicit reviewer-decision evidence retain modality',
    {
      operation: manualOperation({
        parameters: [
          { name: 'limit', location: 'query', type: 'integer', example: 2 },
        ],
      }),
      config: {
        manualOverrides: {
          'GET /widgets': {
            parameters: [
              { name: 'limit', location: 'query', type: 'integer', example: 3 },
            ],
            humanDecisions: [
              {
                id: 'reviewed-limit',
                parameter: 'limit',
                status: 'resolved',
                resolution: { publicValues: [2, 3] },
              },
            ],
          },
        },
      },
      verify: (c) => {
        const modalities = new Set(
          c.artifacts['evidence-ledger.json']?.evidence?.map((e) => e.modality),
        );
        for (const m of ['declared', 'observed', 'decided'])
          c.assert.truth(`has ${m} evidence`, modalities.has(m), SOURCE.matrix);
      },
    },
  ),
);
add(
  manualCase(
    'IA-018-override-policy',
    'Configured override outranks source policy',
    {
      operation: manualOperation({
        parameters: [
          { name: 'limit', location: 'query', type: 'integer', example: 2 },
        ],
      }),
      config: {
        manualOverrides: {
          'GET /widgets': {
            parameters: [
              { name: 'limit', location: 'query', type: 'integer', example: 3 },
            ],
          },
        },
        reconciliation: {
          policies: [
            {
              id: 'prefer-manual',
              match: { kind: 'operation-parameter', property: 'example' },
              prefer: { sources: ['manual'] },
            },
          ],
        },
      },
      verify: (c) =>
        c.assert.equal(
          'override wins planning example',
          contracts(c)[0]?.parameters[0]?.example,
          3,
          SOURCE.matrix,
        ),
    },
  ),
);
for (const kind of ['unavailable', 'supplied-unmatched', 'matched'])
  add({
    id: `IA-020-${kind}`,
    name: `Postman availability ${kind}`,
    source: 'docs/how-it-works.md#postman-matching',
    traffic: { docs: 0, api: 1 },
    prepare: async (c) => {
      const manual = await c.write('manual.json', {
        schemaVersion: '1.0.0',
        operations: [manualOperation()],
      });
      const sources = [
        { id: 'manual', kind: 'manual/contract', location: manual },
      ];
      if (kind !== 'unavailable') {
        const file = await c.write(
          'collection.json',
          collection(
            kind === 'matched'
              ? `${ORIGINS.api}/widgets`
              : `${ORIGINS.api}/other`,
          ),
        );
        sources.push({
          id: 'postman',
          kind: 'collection/postman',
          location: file,
        });
      }
      return { sources };
    },
    verify: (c) => {
      const report = operationReport(c, 'GET', '/widgets');
      c.assert.equal(
        'operations listed',
        c.reports?.length,
        kind === 'supplied-unmatched' ? 2 : 1,
        'docs/how-it-works.md#postman-matching',
      );
      c.assert.equal(
        'postman available',
        report?.postman.available,
        kind !== 'unavailable',
        SOURCE.sources,
      );
      c.assert.equal(
        'postman matched',
        report?.postman.matched,
        kind === 'matched',
        SOURCE.sources,
      );
    },
  });
add(
  specCase(
    'IA-027-keyword-limit',
    'Unsupported parameter constraint remains diagnosed',
    {
      document: (() => {
        const d = specDocument();
        d.paths['/widgets'].get.parameters = [
          {
            name: 'filter',
            in: 'query',
            schema: { type: 'string', minLength: 2 },
          },
        ];
        return d;
      })(),
      verify: (c) => {
        c.assert.truth(
          'named limitation diagnostic',
          codes(c).includes('OPENAPI_PARAMETER_CONSTRAINT_NOT_IMPORTED'),
          SOURCE.openapi,
        );
        c.assert.equal(
          'unsupported parameter minLength not invented',
          contracts(c)[0]?.parameters[0]?.minLength,
          undefined,
          SOURCE.openapi,
        );
      },
    },
  ),
);

for (const foreign of [false, true])
  add({
    id: `IA-030-spec-${foreign ? 'foreign' : 'same'}`,
    name: 'Remote specification redirects enforce origin before destination fetch',
    source: SOURCE.openapi,
    mode: 'dry',
    traffic: {
      docs: foreign
        ? ['GET /spec/root.json']
        : ['GET /spec/root.json', 'GET /spec/final.json'],
      api: 0,
    },
    prepare: async (c) => {
      c.handlers.docs = (e, u) =>
        u.pathname.endsWith('root.json')
          ? {
              status: 302,
              headers: {
                location: `${foreign ? ORIGINS.forbidden : ORIGINS.docs}/spec/final.json`,
              },
              body: 'redirect',
            }
          : { body: specDocument() };
      return {
        dryRun: true,
        sources: [
          {
            id: 'spec',
            kind: 'openapi/document',
            location: `${ORIGINS.docs}/spec/root.json`,
          },
        ],
      };
    },
    ...(foreign ? { mode: 'live' } : {}),
    verify: (c) => {
      if (foreign)
        c.assert.truth(
          'blocked redirect diagnostic',
          codes(c).length > 0,
          SOURCE.openapi,
        );
      else
        c.assert.equal(
          'allowed redirected operation',
          contracts(c).length,
          1,
          SOURCE.openapi,
        );
    },
  });
for (const remote of [false, true])
  for (const over of [false, true])
    add({
      id: `IA-031-bytes-${remote ? 'remote' : 'local'}-${over ? 'over' : 'exact'}`,
      name: 'OpenAPI document byte boundary',
      source: SOURCE.openapi,
      mode: over ? 'live' : 'dry',
      traffic: { docs: remote ? ['GET /spec/root.json'] : 0, api: 0 },
      prepare: async (c) => {
        const text = JSON.stringify(specDocument());
        const limit = Buffer.byteLength(text) - (over ? 1 : 0);
        let location;
        if (remote) {
          location = `${ORIGINS.docs}/spec/root.json`;
          c.handlers.docs = () => ({
            body: text,
            headers: { 'content-type': 'application/json' },
          });
        } else location = await c.write('spec.json', text);
        return {
          dryRun: true,
          sources: [
            {
              id: 'spec',
              kind: 'openapi/document',
              location,
              openapi: { references: { maxBytes: limit } },
            },
          ],
        };
      },
      verify: (c) => {
        c.assert.equal(
          'operation extraction at byte boundary',
          contracts(c).length,
          over ? 0 : 1,
          SOURCE.openapi,
        );
        if (over)
          c.assert.truth(
            'size bound diagnostic visible',
            codes(c).length > 0,
            SOURCE.openapi,
          );
      },
    });
add(
  manualCase(
    'IA-038-no-url',
    'Missing API target produces blocked dry-run plan instead of crash',
    {
      operation: manualOperation({ requestExamples: [] }),
      config: { apiBaseUrl: null, dryRun: true },
      traffic: { api: 0 },
      verify: (c) => {
        c.assert.truth(
          'baseline block explained',
          c.plans?.[0]?.blockedReason ||
            c.plans?.[0]?.cases.some(
              (x) => x.safety.classification === 'blocked',
            ),
          SOURCE.openapi,
        );
      },
    },
  ),
);
add(
  manualCase(
    'IA-041-before-first',
    'Probe plan is persisted before first runtime request',
    {
      traffic: { api: ['GET /widgets'] },
      verify: (c) =>
        c.assert.truth(
          'receiver observed pre-existing plan',
          c.traffic.find((e) => e.destination === 'api')?.plansPresent.length >
            0,
          SOURCE.output,
        ),
    },
  ),
);
add({
  id: 'IA-075-identity-redaction',
  name: 'Plugin credentials and identity traverse canonical artifacts',
  source: SOURCE.plugin,
  traffic: { docs: 0, api: 1, token: 1 },
  prepare: async (c) => {
    const m = await c.write('manual.json', {
      schemaVersion: '1.0.0',
      operations: [manualOperation()],
    });
    const module = await c.write('plugin.mjs', pluginSource('auth'));
    c.secrets.push('xy');
    c.handlers.token = () => ({ body: { token: 'xy' } });
    c.handlers.api = (e) => ({
      body: { ok: true, received: e.headers.authorization },
    });
    return {
      sources: [{ id: 'manual', kind: 'manual/contract', location: m }],
      plugins: [
        {
          module,
          allowNetwork: true,
          options: { tokenUrl: `${ORIGINS.token}/token` },
        },
      ],
      auth: { type: 'plugin', provider: 'ia-auth' },
    };
  },
  verify: (c) => {
    c.assert.truth(
      'manifest references plugin registry',
      c.artifacts['manifest.json']?.artifacts.plugins === 'plugins.json',
      SOURCE.plugin,
    );
    c.assert.truth(
      'registry names loaded plugin',
      c.artifacts['plugins.json']?.plugins.some(
        (p) => p.name === 'independent-plugin',
      ),
      SOURCE.plugin,
    );
  },
});
add({
  id: 'IA-078-discovery-plugin',
  name: 'Discovery, provenance, plugin credentials and candidate projection compose',
  source: SOURCE.plugin,
  traffic: {
    docs: ['GET /docs/page', 'GET /docs/spec.json'],
    api: 1,
    token: 1,
  },
  prepare: async (c) => {
    c.handlers.docs = (e, u) => ({
      body: u.pathname.endsWith('page')
        ? `<html><script>SwaggerUIBundle({url:'${ORIGINS.docs}/docs/spec.json'})</script></html>`
        : specDocument(),
    });
    c.handlers.token = () => ({ body: { token: 'Ia-Combined-37' } });
    c.handlers.api = (e) => ({
      status: e.headers.authorization === 'Bearer Ia-Combined-37' ? 200 : 401,
      body: { ok: true },
    });
    c.secrets.push('Ia-Combined-37');
    const module = await c.write('plugin.mjs', pluginSource('auth'));
    return {
      sources: [
        {
          id: 'docs',
          kind: 'documentation/html',
          location: `${ORIGINS.docs}/docs/`,
          pages: ['page'],
        },
      ],
      plugins: [
        {
          module,
          allowNetwork: true,
          options: { tokenUrl: `${ORIGINS.token}/token` },
        },
      ],
      auth: { type: 'plugin', provider: 'ia-auth' },
      openapiOutput: { enabled: true },
    };
  },
  verify: (c) => {
    c.assert.truth(
      'valid candidate composed with plugin authentication',
      c.candidate,
      SOURCE.output,
    );
    c.assert.equal(
      'combined runtime passes',
      c.reports[0]?.executions[0]?.result.overall,
      'pass',
      SOURCE.results,
    );
  },
});
add({
  id: 'IA-079-supported-matrix',
  name: 'Published support features have independent executable representation',
  source: SOURCE.openapi,
  mode: 'dry',
  traffic: { docs: 0, api: 0 },
  prepare: async (c) => {
    const file = await c.write('spec.json', specDocument());
    return {
      dryRun: true,
      sources: [{ id: 'spec', kind: 'openapi/document', location: file }],
    };
  },
  verify: (c) => {
    c.assert.equal(
      'published supported version imported',
      contracts(c).length,
      1,
      SOURCE.openapi,
    );
    c.assert.observation(
      'full document-to-case traceability is audited in COVERAGE.md rather than inferred from this smoke case',
      'See coverage report',
      SOURCE.matrix,
    );
  },
});
add({
  id: 'IA-080-two-operations',
  name: 'Discovery-to-dry-run emits multiple valid operation packages',
  source: SOURCE.openapi,
  mode: 'dry',
  traffic: { docs: ['GET /docs/page', 'GET /docs/spec.json'], api: 0 },
  prepare: async (c) => {
    const d = specDocument();
    d.paths['/other'] = {
      get: {
        ...structuredClone(d.paths['/widgets'].get),
        operationId: 'otherWidgets',
      },
    };
    c.handlers.docs = (e, u) => ({
      body: u.pathname.endsWith('page')
        ? `<html><redoc spec-url='${ORIGINS.docs}/docs/spec.json'></redoc></html>`
        : d,
    });
    return {
      dryRun: true,
      openapiOutput: { enabled: true },
      sources: [
        {
          id: 'docs',
          kind: 'documentation/html',
          location: `${ORIGINS.docs}/docs/`,
          pages: ['page'],
        },
      ],
    };
  },
  verify: (c) =>
    c.assert.equal(
      'two nonempty plans produced',
      c.plans.length,
      2,
      SOURCE.openapi,
    ),
});
for (const secret of ['xy', '7', '~'])
  add({
    id: `IA-075-short-${secret.length}${secret === '~' ? '-symbol' : ''}`,
    name: `Returned ${secret.length}-character header credential preserves redaction and schema validity`,
    source: SOURCE.plugin,
    traffic: { docs: 0, api: 1, token: 1 },
    prepare: async (c) => {
      const file = await c.write('manual.json', {
        schemaVersion: '1.0.0',
        operations: [manualOperation()],
      });
      const source = pluginSource('auth')
        .replace("headers:['Authorization']", "headers:['X-Private']")
        .replace(
          "headers:{Authorization:'Bearer '+data.token}",
          "headers:{'X-Private':data.token}",
        );
      const module = await c.write('plugin.mjs', source);
      c.handlers.token = () => ({ body: { token: secret } });
      c.handlers.api = () => ({ body: { ok: true, credential: secret } });
      // A single-character literal cannot be distinguished from unrelated digits in metadata by substring scanning.
      // These cases assert exact credential-bearing fields and retain all schema/graph invariants instead.
      return {
        sources: [{ id: 'manual', kind: 'manual/contract', location: file }],
        plugins: [
          {
            module,
            allowNetwork: true,
            options: { tokenUrl: `${ORIGINS.token}/token` },
          },
        ],
        auth: { type: 'plugin', provider: 'ia-auth' },
      };
    },
    verify: (c) => {
      const raw = Object.entries(c.artifacts).find(
        ([n]) => n.includes('/evidence/') && !n.endsWith('index.json'),
      )?.[1];
      c.assert.equal(
        'returned short credential reaches API',
        c.traffic.find((e) => e.destination === 'api')?.headers['x-private'],
        secret,
        SOURCE.plugin,
      );
      c.assert.equal(
        'short header value is redacted',
        raw?.request?.headers?.['X-Private'] ??
          raw?.request?.headers?.['x-private'],
        '[REDACTED]',
        SOURCE.plugin,
      );
      c.assert.equal(
        'reflected short credential is redacted',
        raw?.response?.json?.credential,
        '[REDACTED]',
        SOURCE.plugin,
      );
    },
  });
