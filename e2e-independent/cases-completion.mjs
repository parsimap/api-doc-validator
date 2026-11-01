import { add, specCase, manualCase, htmlCase } from './cases-inputs.mjs';
import {
  SOURCE,
  ORIGINS,
  specDocument,
  manualOperation,
  htmlDocument,
} from './harness.mjs';
import { codes, contracts } from './cases-openapi.mjs';
import { pluginSource } from './cases-plugins.mjs';

for (const dynamic of [false, true])
  add({
    id: `IA-033-bundled-${dynamic ? 'dynamic' : 'literal'}`,
    name: 'Bundled Redoc state uses literal specification data only',
    source: SOURCE.openapi,
    mode: dynamic ? 'live' : 'dry',
    traffic: { docs: ['GET /docs/page'], api: 0 },
    prepare: async (c) => {
      c.handlers.docs = () => ({
        body: `<html><script>const __redoc_state = ${dynamic ? 'window.COMPUTED_STATE' : JSON.stringify({ spec: { data: specDocument() } })};</script></html>`,
      });
      return {
        dryRun: true,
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
    verify: (c) => {
      c.assert.equal(
        'literal state extraction only',
        contracts(c).length,
        dynamic ? 0 : 1,
        SOURCE.openapi,
      );
      if (dynamic)
        c.assert.truth(
          'dynamic state diagnostic',
          codes(c).includes('OPENAPI_DISCOVERY_UNRESOLVED'),
          SOURCE.openapi,
        );
    },
  });
for (const granted of [false, true])
  for (const type of ['script', 'specification'])
    add({
      id: `IA-034-${type}-${granted ? 'allowed' : 'blocked'}`,
      name: `Cross-origin ${type} requires explicit grant`,
      source: SOURCE.openapi,
      mode: granted ? 'dry' : 'live',
      traffic: {
        docs: [
          'GET /docs/page',
          ...(granted && type === 'script' ? ['GET /docs/spec.json'] : []),
        ],
        allowed: granted
          ? [
              `GET /${type === 'script' ? 'swagger-initializer.js' : 'spec.json'}`,
            ]
          : 0,
        api: 0,
      },
      prepare: async (c) => {
        c.handlers.docs = (e, u) => ({
          body: u.pathname.endsWith('page')
            ? `<html>${type === 'script' ? `<script src="${ORIGINS.allowed}/swagger-initializer.js"></script>` : `<script>SwaggerUIBundle({url:'${ORIGINS.allowed}/spec.json'})</script>`}</html>`
            : specDocument(),
        });
        c.handlers.allowed = () => ({
          body:
            type === 'script'
              ? `SwaggerUIBundle({url:'${ORIGINS.docs}/docs/spec.json'});fetch('${ORIGINS.forbidden}/must-not-execute');`
              : specDocument(),
          headers: {
            'content-type':
              type === 'script' ? 'application/javascript' : 'application/json',
          },
        });
        return {
          dryRun: true,
          sources: [
            {
              id: 'docs',
              kind: 'documentation/html',
              location: `${ORIGINS.docs}/docs/`,
              pages: ['page'],
              openapiDiscovery: { allow: granted ? [ORIGINS.allowed] : [] },
            },
          ],
        };
      },
      verify: (c) => {
        c.assert.equal(
          'operation extraction follows grant',
          contracts(c).length,
          granted ? 1 : 0,
          SOURCE.openapi,
        );
        if (!granted)
          c.assert.truth(
            'explicit blocked discovery code',
            codes(c).includes('OPENAPI_DISCOVERY_BLOCKED'),
            SOURCE.openapi,
          );
      },
    });
add({
  id: 'IA-030-final-reference-base',
  name: 'References resolve from a redirected document final directory',
  source: SOURCE.openapi,
  mode: 'dry',
  traffic: {
    docs: [
      'GET /initial/root.json',
      'GET /served/final.json',
      'GET /served/field.json',
    ],
    api: 0,
  },
  prepare: async (c) => {
    const d = specDocument();
    d.paths['/widgets'].get.responses['200'].content[
      'application/json'
    ].schema = { $ref: 'field.json' };
    c.handlers.docs = (e, u) =>
      u.pathname === '/initial/root.json'
        ? {
            status: 302,
            headers: { location: '/served/final.json' },
            body: 'redirect',
          }
        : {
            body:
              u.pathname === '/served/final.json'
                ? d
                : { type: 'object', properties: { ok: { type: 'boolean' } } },
          };
    return {
      dryRun: true,
      sources: [
        {
          id: 'spec',
          kind: 'openapi/document',
          location: `${ORIGINS.docs}/initial/root.json`,
        },
      ],
    };
  },
  verify: (c) =>
    c.assert.truth(
      'resolved relative field retained',
      contracts(c)[0]?.response.fields.some(
        (f) => f.path === 'ok' && f.type === 'boolean',
      ),
      SOURCE.openapi,
    ),
});
for (const granted of [false, true])
  add({
    id: `IA-030-reference-hop-${granted ? 'allowed' : 'blocked'}`,
    name: 'Every reference redirect hop is admitted before retrieval',
    source: SOURCE.openapi,
    mode: 'dry',
    traffic: {
      docs: [
        'GET /spec/root.json',
        'GET /spec/field.json',
        ...(granted ? ['GET /external/field.json'] : []),
      ],
      api: 0,
    },
    prepare: async (c) => {
      const d = specDocument();
      d.paths['/widgets'].get.responses['200'].content[
        'application/json'
      ].schema = { $ref: 'field.json' };
      c.handlers.docs = (e, u) =>
        u.pathname === '/spec/root.json'
          ? { body: d }
          : u.pathname === '/spec/field.json'
            ? {
                status: 302,
                headers: { location: '/external/field.json' },
                body: 'redirect',
              }
            : {
                body: {
                  type: 'object',
                  properties: { ok: { type: 'boolean' } },
                },
              };
      return {
        dryRun: true,
        sources: [
          {
            id: 'spec',
            kind: 'openapi/document',
            location: `${ORIGINS.docs}/spec/root.json`,
            openapi: {
              references: {
                external: granted ? 'allow-list' : 'same-location',
                allow: granted ? [`${ORIGINS.docs}/external/`] : [],
              },
            },
          },
        ],
      };
    },
    verify: (c) => {
      if (!granted)
        c.assert.truth(
          'refused reference redirect is visible',
          codes(c).length > 0,
          SOURCE.openapi,
        );
    },
  });

for (const variant of [
  'root',
  'path',
  'operation',
  'variables',
  'none',
  'literal',
]) {
  const d = specDocument({ servers: [{ url: `${ORIGINS.api}/v1` }] });
  let prefix = '/v1';
  if (variant === 'path') {
    d.paths['/widgets'].servers = [{ url: `${ORIGINS.api}/v2` }];
    prefix = '/v2';
  }
  if (variant === 'operation') {
    d.paths['/widgets'].servers = [{ url: `${ORIGINS.api}/v2` }];
    d.paths['/widgets'].get.servers = [{ url: `${ORIGINS.api}/v3` }];
    prefix = '/v3';
  }
  if (variant === 'variables') {
    d.servers = [
      {
        url: `${ORIGINS.api}/v{release}`,
        variables: { release: { default: '2' } },
      },
    ];
    prefix = '/v2';
  }
  if (variant === 'none') prefix = '';
  if (variant === 'literal') prefix = '/forced';
  const differentServerScopes = ['path', 'operation'].includes(variant);
  add(
    specCase(
      `IA-025-server-${variant}`,
      `Server/path prefix mapping ${variant}`,
      {
        document: d,
        sourceSettings: ['none', 'literal'].includes(variant)
          ? { openapi: { pathPrefix: variant === 'none' ? 'none' : '/forced' } }
          : {},
        traffic: { api: [`GET ${prefix}/widgets`] },
        setup: (c) => {
          c.handlers.api = (e, u) => ({
            status: u.pathname === `${prefix}/widgets` ? 200 : 404,
            body: { ok: true },
          });
        },
        verify: (c) => {
          if (differentServerScopes) {
            c.assert.equal(
              'effective server metadata respects declared override',
              contracts(c)[0]?.servers.urls,
              [`${ORIGINS.api}${prefix}`],
              SOURCE.openapi,
            );
            c.assert.equal(
              'normalized operation uses the effective server base path',
              contracts(c)[0]?.operation.path,
              `${prefix}/widgets`,
              SOURCE.openapi,
            );
            c.assert.equal(
              'probes use the effective server base path',
              [
                ...new Set(
                  c.traffic
                    .filter((e) => e.destination === 'api')
                    .map((e) => e.path),
                ),
              ],
              [`${prefix}/widgets`],
              SOURCE.openapi,
            );
          } else
            c.assert.equal(
              'normalized operation includes selected prefix',
              contracts(c)[0]?.operation.path,
              `${prefix}/widgets`,
              SOURCE.openapi,
            );
        },
      },
    ),
  );
}
add(
  specCase(
    'IA-024-metadata',
    'Operation metadata is imported with its own provenance',
    {
      document: (() => {
        const d = specDocument();
        Object.assign(d.paths['/widgets'].get, {
          operationId: 'stableWidgets',
          summary: 'Widgets',
          description: 'A documented widget operation.',
          tags: ['catalog'],
          deprecated: true,
        });
        return d;
      })(),
      verify: (c) => {
        const m = contracts(c)[0]?.metadata;
        for (const [k, v] of Object.entries({
          operationId: 'stableWidgets',
          summary: 'Widgets',
          description: 'A documented widget operation.',
          tags: ['catalog'],
          deprecated: true,
        }))
          c.assert.equal(`metadata ${k}`, m?.[k], v, SOURCE.openapi);
        c.assert.truth(
          'metadata evidence is nonempty',
          m?.evidenceIds.length > 0,
          SOURCE.openapi,
        );
      },
    },
  ),
);
add(
  specCase(
    'IA-025-anonymous',
    'Operation security override preserves anonymous access',
    {
      document: (() => {
        const d = specDocument();
        d.components = {
          securitySchemes: {
            auth: { type: 'apiKey', in: 'header', name: 'X-Key' },
          },
        };
        d.security = [{ auth: [] }];
        d.paths['/widgets'].get.security = [];
        return d;
      })(),
      verify: (c) => {
        const security = contracts(c)[0]?.security;
        c.assert.truth(
          'explicit anonymous security is retained',
          security &&
            Array.isArray(security.alternatives) &&
            security.alternatives.flat().length === 0,
          SOURCE.openapi,
        );
      },
    },
  ),
);

add(
  manualCase(
    'IA-040-family-fairness',
    'Large enum and optional sets cannot starve any probe family',
    {
      operation: manualOperation({
        parameters: [
          {
            name: 'limit',
            location: 'query',
            type: 'integer',
            required: true,
            example: 2,
            minimum: 1,
            maximum: 3,
          },
          {
            name: 'format',
            location: 'query',
            type: 'string',
            required: false,
            example: 'v0',
            enum: Array.from({ length: 12 }, (_, i) => `v${i}`),
          },
          {
            name: 'active',
            location: 'query',
            type: 'boolean',
            required: false,
            example: true,
          },
        ],
        requestExamples: [
          { url: `${ORIGINS.api}/widgets?limit=2&format=v0&active=true` },
        ],
      }),
      config: { probe: { maxGeneratedPerEndpoint: 6 } },
      traffic: { api: 7 },
      setup: (c) => {
        c.handlers.api = (e, u) => {
          const limit = u.searchParams.get('limit'),
            format = u.searchParams.get('format'),
            active = u.searchParams.get('active');
          const valid =
            limit !== null &&
            [1, 2, 3].includes(Number(limit)) &&
            (format === null ||
              Array.from({ length: 12 }, (_, i) => `v${i}`).includes(format)) &&
            (active === null || ['true', 'false'].includes(active));
          return { status: valid ? 200 : 400, body: { ok: valid } };
        };
      },
      verify: (c) => {
        const generated =
          c.plans[0]?.cases.filter((x) => x.rule !== 'documented-example') ??
          [];
        c.assert.equal(
          'one turn for every eligible family before repeats',
          [...new Set(generated.map((c) => c.rule))].sort(),
          [
            'boolean-toggle',
            'documented-boundary',
            'documented-enum',
            'invalid-enum',
            'optional-omission',
            'required-omission',
          ].sort(),
          SOURCE.probes,
        );
        c.assert.truth(
          'strict API confirms every expected probe',
          c.reports[0]?.executions.every((e) => e.result.overall === 'pass'),
          SOURCE.results,
        );
      },
    },
  ),
);

for (const collision of ['plugin-name', 'source-kind'])
  add({
    id: `IA-066-collision-${collision}`,
    name: `Plugin ${collision} collision is fatal before acquisition`,
    source: SOURCE.plugin,
    mode: 'stop',
    exit: 1,
    traffic: { docs: 0, api: 0 },
    prepare: async (c) => {
      const first = await c.write('first.mjs', pluginSource('provider'));
      const second = await c.write(
        'second.mjs',
        pluginSource('provider', 'valid', {
          name:
            collision === 'plugin-name'
              ? 'independent-plugin'
              : 'second-plugin',
        }).replaceAll('ia-provider', 'second-provider'),
      );
      return {
        sources: [
          { id: 'docs', kind: 'documentation/html', location: ORIGINS.docs },
        ],
        plugins: [{ module: first }, { module: second }],
      };
    },
    verify: (c) =>
      c.assert.truth(
        'collision error is actionable',
        /collid|collision|already|duplicate|same source kind/i.test(
          c.result.stderr,
        ),
        SOURCE.plugin,
      ),
  });
add(
  htmlCase(
    'IA-003-content-cannot-load',
    'Provider/plugin-like source content cannot select executable code',
    {
      mode: 'dry',
      traffic: { api: 0 },
      html: htmlDocument({
        before: `<script type="application/json">{"plugins":[{"module":"${ORIGINS.forbidden}/plugin.mjs"}]}</script><div data-provider="independent-provider" data-adapter="remote-plugin"></div>`,
      }),
      config: { dryRun: true },
      verify: (c) => {
        c.assert.equal(
          'no executable plugin selected from page',
          c.artifacts['manifest.json']?.plugins,
          [],
          SOURCE.plugin,
        );
        c.assert.equal(
          'no plugin registry without configuration',
          Boolean(c.artifacts['plugins.json']),
          false,
          SOURCE.plugin,
        );
      },
    },
  ),
);
