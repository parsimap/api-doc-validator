import { add, specCase, manualCase } from './cases-inputs.mjs';
import { ORIGINS, SOURCE, specDocument, manualOperation } from './harness.mjs';
import { contracts, codes } from './cases-openapi.mjs';
import { pathToFileURL } from 'node:url';

for (const allowed of [false, true])
  add({
    id: `IA-029-prefix-${allowed ? 'exact-boundary' : 'lookalike'}`,
    name: 'External reference allow-list respects whole path segments',
    source: SOURCE.openapi,
    mode: 'dry',
    traffic: {
      docs: ['GET /spec/root.json'],
      api: 0,
      allowed: allowed ? ['GET /safe/field.json'] : 0,
    },
    prepare: async (c) => {
      const d = specDocument();
      d.paths['/widgets'].get.responses['200'].content[
        'application/json'
      ].schema = {
        $ref: `${ORIGINS.allowed}/${allowed ? 'safe' : 'safeevil'}/field.json`,
      };
      c.handlers.docs = () => ({ body: d });
      c.handlers.allowed = () => ({
        body: { type: 'object', properties: { ok: { type: 'boolean' } } },
      });
      return {
        dryRun: true,
        sources: [
          {
            id: 'spec',
            kind: 'openapi/document',
            location: `${ORIGINS.docs}/spec/root.json`,
            openapi: {
              references: {
                external: 'allow-list',
                allow: [`${ORIGINS.allowed}/safe`],
              },
            },
          },
        ],
      };
    },
    verify: (c) => {
      if (!allowed)
        c.assert.truth(
          'path lookalike rejected visibly',
          codes(c).length > 0,
          SOURCE.openapi,
        );
    },
  });
add({
  id: 'IA-029-remote-to-local',
  name: 'Remote specification cannot import a local schema',
  source: SOURCE.openapi,
  mode: 'dry',
  traffic: { docs: ['GET /spec/root.json'], api: 0 },
  prepare: async (c) => {
    const local = await c.write('never-load-local.json', {
      type: 'object',
      properties: { forbiddenLocalFileCanary: { type: 'string' } },
    });
    const d = specDocument();
    d.paths['/widgets'].get.responses['200'].content[
      'application/json'
    ].schema = { $ref: pathToFileURL(local).href };
    c.handlers.docs = () => ({ body: d });
    return {
      dryRun: true,
      sources: [
        {
          id: 'spec',
          kind: 'openapi/document',
          location: `${ORIGINS.docs}/spec/root.json`,
          openapi: {
            references: { external: 'allow-list', allow: [c.caseDir] },
          },
        },
      ],
    };
  },
  verify: (c) => {
    c.assert.truth(
      'remote-to-local diagnostic',
      codes(c).length > 0,
      SOURCE.openapi,
    );
    c.assert.truth(
      'local schema facts never imported',
      !JSON.stringify(contracts(c)).includes('forbiddenLocalFileCanary'),
      SOURCE.openapi,
    );
  },
});
for (const limit of [1, 2, 3])
  add({
    id: `IA-031-documents-${limit}`,
    name: `Reference document budget ${limit}`,
    source: SOURCE.openapi,
    mode: 'dry',
    traffic: { api: 0 },
    prepare: async (c) => {
      const d = specDocument();
      d.paths['/widgets'].get.responses['200'].content[
        'application/json'
      ].schema = { $ref: 'one.json' };
      c.handlers.docs = (e, u) => ({
        body: u.pathname.endsWith('root.json')
          ? d
          : u.pathname.endsWith('one.json')
            ? { $ref: 'two.json' }
            : { type: 'object', properties: { ok: { type: 'boolean' } } },
      });
      return {
        dryRun: true,
        sources: [
          {
            id: 'spec',
            kind: 'openapi/document',
            location: `${ORIGINS.docs}/spec/root.json`,
            openapi: { references: { maxDocuments: limit } },
          },
        ],
      };
    },
    verify: (c) => {
      const requests = c.traffic.filter((e) => e.destination === 'docs');
      c.assert.equal(
        'root fetched once',
        requests.filter((e) => e.path === '/spec/root.json').length,
        1,
        SOURCE.openapi,
      );
      c.assert.truth(
        'external reads never exceed document budget',
        requests.filter((e) => e.path !== '/spec/root.json').length <= limit,
        SOURCE.openapi,
      );
      if (limit === 3)
        c.assert.equal(
          'all finite references fetched',
          requests.map((e) => e.path).sort(),
          ['/spec/one.json', '/spec/root.json', '/spec/two.json'],
          SOURCE.openapi,
        );
      c.assert.observation(
        'root-versus-reference counting observed explicitly',
        requests.map((e) => e.path),
        SOURCE.openapi,
      );
    },
  });
for (const delayed of [false, true])
  add({
    id: `IA-031-timeout-${delayed ? 'slow' : 'fast'}`,
    name: 'Remote OpenAPI acquisition timeout boundary',
    source: SOURCE.openapi,
    mode: delayed ? 'live' : 'dry',
    traffic: { docs: ['GET /spec/root.json'], api: 0 },
    prepare: async (c) => {
      c.handlers.docs = () => ({
        delay: delayed ? 8000 : 20,
        body: specDocument(),
      });
      return {
        dryRun: true,
        request: {
          timeoutMs: 250,
          retries: 0,
          concurrency: 1,
          minIntervalMsPerHost: 0,
          maxResponseBytes: 8192,
        },
        sources: [
          {
            id: 'spec',
            kind: 'openapi/document',
            location: `${ORIGINS.docs}/spec/root.json`,
          },
        ],
      };
    },
    verify: (c) => {
      c.assert.equal(
        'slow source has no extracted operation',
        contracts(c).length,
        delayed ? 0 : 1,
        SOURCE.openapi,
      );
      c.assert.truth(
        'acquisition timeout is finite',
        c.result.duration < 6000,
        SOURCE.openapi,
      );
    },
  });
for (const limit of [1, 2])
  add({
    id: `IA-034-spec-cap-${limit}`,
    name: `Discovered specification cap ${limit}`,
    source: SOURCE.openapi,
    mode: 'dry',
    traffic: {
      docs: [
        'GET /docs/page',
        'GET /docs/first.json',
        ...(limit === 2 ? ['GET /docs/second.json'] : []),
      ],
      api: 0,
    },
    prepare: async (c) => {
      const first = specDocument(),
        second = specDocument();
      second.paths = { '/other': second.paths['/widgets'] };
      second.paths['/other'].get.operationId = 'otherWidgets';
      c.handlers.docs = (e, u) => ({
        body: u.pathname.endsWith('page')
          ? `<html><script>SwaggerUIBundle({urls:[{url:'${ORIGINS.docs}/docs/first.json',name:'first'},{url:'${ORIGINS.docs}/docs/second.json',name:'second'}]})</script></html>`
          : u.pathname.endsWith('first.json')
            ? first
            : second,
      });
      return {
        dryRun: true,
        sources: [
          {
            id: 'docs',
            kind: 'documentation/html',
            location: `${ORIGINS.docs}/docs/`,
            pages: ['page'],
            openapiDiscovery: { maxSpecifications: limit },
          },
        ],
      };
    },
    verify: (c) =>
      c.assert.equal(
        'operation count follows discovery cap',
        contracts(c).length,
        limit,
        SOURCE.openapi,
      ),
  });
for (const [keyword, schema] of [
  [
    'if',
    {
      type: 'object',
      if: { required: ['ok'] },
      then: { properties: { ok: { type: 'boolean' } } },
      else: { not: { required: ['ok'] } },
    },
  ],
  [
    'patternProperties',
    { type: 'object', patternProperties: { '^x': { type: 'string' } } },
  ],
  [
    'prefixItems',
    {
      type: 'array',
      prefixItems: [{ type: 'string' }],
      items: { type: 'string' },
    },
  ],
  [
    'dependentSchemas',
    { type: 'object', dependentSchemas: { ok: { required: ['other'] } } },
  ],
  ['unevaluatedProperties', { type: 'object', unevaluatedProperties: false }],
  [
    'unevaluatedItems',
    { type: 'array', items: { type: 'string' }, unevaluatedItems: false },
  ],
  ['contains', { type: 'array', contains: { type: 'string' } }],
  ['dynamicRef', { type: 'object', $dynamicRef: '#independent' }],
]) {
  const d = specDocument();
  d.paths['/widgets'].get.responses['200'].content['application/json'].schema =
    schema;
  add(
    specCase(
      `IA-026-keyword-${keyword}`,
      `Unsupported schema keyword ${keyword} remains explicit`,
      {
        document: d,
        mode: 'dry',
        traffic: { api: 0 },
        config: { dryRun: true },
        verify: (c) =>
          c.assert.truth(
            'unsupported keyword diagnostic',
            codes(c).includes('OPENAPI_UNSUPPORTED_KEYWORD'),
            SOURCE.openapi,
          ),
      },
    ),
  );
}
for (const [variant, media, body, expected] of [
  ['valid', 'image/png', Buffer.from([137, 80, 78, 71]), 'pass'],
  ['wrong-media', 'text/plain', Buffer.from([137, 80, 78, 71]), 'fail'],
  ['empty', 'image/png', Buffer.alloc(0), 'fail'],
]) {
  const d = specDocument();
  d.paths['/widgets'].get.responses['200'].content = {
    'image/png': { schema: { type: 'string', format: 'binary' } },
  };
  add(
    specCase(`IA-044-binary-${variant}`, `Binary response ${variant}`, {
      document: d,
      setup: (c) => {
        c.handlers.api = () => ({ body, headers: { 'content-type': media } });
      },
      verify: (c) => {
        c.assert.equal(
          'binary generic contract result',
          c.reports[0]?.executions[0]?.result.overall,
          expected,
          SOURCE.results,
        );
        c.assert.equal(
          'documented binary body retained',
          contracts(c)[0]?.response.binary?.kind,
          'binary',
          SOURCE.openapi,
        );
      },
    }),
  );
}
for (const concurrency of [1, 2])
  add(
    manualCase(
      `IA-050-concurrency-${concurrency}`,
      'Runtime concurrency observed at receiver',
      {
        operation: manualOperation({
          requestExamples: Array.from({ length: 6 }, (_, i) => ({
            url: `${ORIGINS.api}/widgets?case=${i}`,
          })),
        }),
        config: {
          request: {
            timeoutMs: 2000,
            retries: 0,
            concurrency,
            minIntervalMsPerHost: 0,
            maxResponseBytes: 8192,
          },
        },
        traffic: { api: 6 },
        setup: (c) => {
          c.handlers.api = () => ({ delay: 150, body: { ok: true } });
        },
        verify: (c) =>
          c.assert.equal(
            'exact receiving concurrency peak',
            c.maxActive.api,
            concurrency,
            SOURCE.safety,
          ),
      },
    ),
  );
add(
  manualCase(
    'IA-050-pacing',
    'Same-host runtime starts obey configured minimum interval',
    {
      operation: manualOperation({
        requestExamples: Array.from({ length: 4 }, (_, i) => ({
          url: `${ORIGINS.api}/widgets?case=${i}`,
        })),
      }),
      config: {
        request: {
          timeoutMs: 2000,
          retries: 0,
          concurrency: 2,
          minIntervalMsPerHost: 100,
          maxResponseBytes: 8192,
        },
      },
      traffic: { api: 4 },
      verify: (c) => {
        const starts = c.traffic
          .filter((e) => e.destination === 'api')
          .map((e) => e.at)
          .sort((a, b) => a - b);
        c.assert.truth(
          'nonempty pacing intervals',
          starts.length >= 2,
          SOURCE.safety,
        );
        c.assert.truth(
          // The first request also opens the connection, so it arrives late and shortens the first gap.
          'starts spaced within measurement allowance',
          starts.slice(1).every((v, i) => v - starts[i] >= (i ? 80 : 50)),
          SOURCE.safety,
        );
      },
    },
  ),
);
for (const retries of [0, 1])
  add(
    manualCase(
      `IA-050-retries-${retries}`,
      'Transport retries remain bounded',
      {
        config: {
          request: {
            timeoutMs: 1000,
            retries,
            concurrency: 1,
            minIntervalMsPerHost: 0,
            maxResponseBytes: 8192,
          },
        },
        traffic: { api: retries + 1 },
        setup: (c) => {
          let attempts = 0;
          c.handlers.api = () =>
            ++attempts === 1 ? { reset: true } : { body: { ok: true } };
        },
        verify: (c) => {
          c.assert.truth(
            'attempt cap bounded',
            c.traffic.filter((e) => e.destination === 'api').length <=
              retries + 1,
            SOURCE.safety,
          );
        },
      },
    ),
  );
