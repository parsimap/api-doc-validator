import {
  ORIGINS,
  SOURCE,
  manualOperation,
  specDocument,
  htmlDocument,
} from './harness.mjs';
export const cases = [];
export const add = (c) => cases.push(c);
export function manualCase(id, name, options = {}) {
  const operation = options.operation ?? manualOperation();
  return {
    id,
    name,
    source: options.source ?? SOURCE.manual,
    traffic: { docs: 0, api: 1, ...options.traffic },
    mode: options.mode,
    prepare: async (c) => {
      await options.setup?.(c);
      const file = await c.write('manual.json', {
        schemaVersion: '1.0.0',
        operations: [operation],
      });
      return {
        sources: [{ id: 'manual', kind: 'manual/contract', location: file }],
        ...options.config,
      };
    },
    verify: options.verify,
  };
}
export function specCase(
  id,
  name,
  {
    document = specDocument(),
    sourceSettings = {},
    config = {},
    ...options
  } = {},
) {
  return {
    id,
    name,
    source: SOURCE.openapi,
    traffic: { docs: 0, api: 1, ...options.traffic },
    ...options,
    prepare: async (c) => {
      await options.setup?.(c);
      const file = await c.write('spec.json', document);
      return {
        sources: [
          {
            id: 'spec',
            kind: 'openapi/document',
            location: file,
            ...sourceSettings,
          },
        ],
        ...config,
      };
    },
  };
}
export function htmlCase(
  id,
  name,
  { html = htmlDocument(), sourceSettings = {}, config = {}, ...options } = {},
) {
  return {
    id,
    name,
    source: SOURCE.sources,
    traffic: { docs: ['GET /docs/page'], api: 1, ...options.traffic },
    ...options,
    prepare: async (c) => {
      c.handlers.docs = () => ({ body: html });
      return {
        sources: [
          {
            id: 'docs',
            kind: 'documentation/html',
            location: `${ORIGINS.docs}/docs/`,
            pages: ['page'],
            ...sourceSettings,
            html: { endpointSelector: 'section', ...sourceSettings.html },
          },
        ],
        ...config,
      };
    },
  };
}

add(
  manualCase(
    'IA-012-standalone',
    'Standalone manual contract runs documented baseline',
    {
      verify: (c) => {
        c.assert.equal(
          'one operation report',
          c.reports?.length,
          1,
          SOURCE.manual,
        );
        c.assert.equal(
          'baseline overall pass',
          c.reports?.[0]?.executions?.[0]?.result?.overall,
          'pass',
          SOURCE.results,
        );
      },
    },
  ),
);

const invalid = [
  ['IA-001-unknown', { dryrun: true }, ['dryrun', 'dryRun']],
  ['IA-001-renamed', { docsUrl: ORIGINS.docs }, ['docsUrl', 'docsRoot']],
  ['IA-001-type', { maxPages: 'three' }, ['maxPages']],
  [
    'IA-001-all-errors',
    { dryrun: true, maxPages: 'three' },
    ['dryrun', 'maxPages'],
  ],
  [
    'IA-002-duplicate',
    {
      sources: [
        { id: 'same', kind: 'documentation/html', location: ORIGINS.docs },
        { id: 'same', kind: 'documentation/html', location: ORIGINS.docs },
      ],
    },
    ['same'],
  ],
  [
    'IA-002-kind',
    { sources: [{ id: 'bad', kind: 'unknown/kind', location: ORIGINS.docs }] },
    ['kind'],
  ],
  [
    'IA-002-provider',
    {
      sources: [
        {
          id: 'bad',
          kind: 'documentation/html',
          location: ORIGINS.docs,
          provider: 'unregistered',
        },
      ],
    },
    ['provider'],
  ],
  [
    'IA-002-lineage',
    {
      sources: [
        {
          id: 'bad',
          kind: 'documentation/html',
          location: ORIGINS.docs,
          lineage: [{ relation: 'derived-from', sourceId: 'absent' }],
        },
      ],
    },
    ['absent'],
  ],
  [
    'IA-002-kind-setting',
    {
      sources: [
        {
          id: 'bad',
          kind: 'collection/postman',
          location: 'missing.json',
          pages: ['page'],
        },
      ],
    },
    ['pages'],
  ],
  [
    'IA-002-missing-file',
    {
      sources: [
        { id: 'bad', kind: 'manual/contract', location: 'missing.json' },
      ],
    },
    ['missing'],
  ],
  [
    'IA-003-modern-legacy',
    {
      docsRoot: ORIGINS.docs,
      sources: [
        { id: 'docs', kind: 'documentation/html', location: ORIGINS.docs },
      ],
    },
    ['sources'],
  ],
  [
    'IA-006-missing-profile',
    {
      sources: [
        {
          id: 'docs',
          kind: 'documentation/html',
          location: ORIGINS.docs,
          profile: 'missing',
        },
      ],
    },
    ['missing'],
  ],
  [
    'IA-006-cyclic-profile',
    {
      sources: [
        {
          id: 'docs',
          kind: 'documentation/html',
          location: ORIGINS.docs,
          profile: 'a',
        },
      ],
      profiles: {
        a: { extends: 'b', html: {} },
        b: { extends: 'a', html: {} },
      },
    },
    ['cycl'],
  ],
  [
    'IA-006-reserved-profile',
    {
      sources: [
        { id: 'docs', kind: 'documentation/html', location: ORIGINS.docs },
      ],
      profiles: { generic: { html: {} } },
    },
    ['generic'],
  ],
  [
    'IA-008-invalid-selector',
    {
      sources: [
        {
          id: 'docs',
          kind: 'documentation/html',
          location: ORIGINS.docs,
          html: { contentSelector: '[' },
        },
      ],
    },
    ['selector'],
  ],
];
for (const [id, config, messages] of invalid)
  add({
    id,
    name: `Reject invalid input: ${id}`,
    mode: 'stop',
    exit: 1,
    source: SOURCE.config,
    traffic: { docs: 0, api: 0 },
    prepare: async () => ({
      sources: [
        { id: 'docs', kind: 'documentation/html', location: ORIGINS.docs },
      ],
      ...config,
    }),
    verify: (c) => {
      for (const message of messages)
        c.assert.truth(
          `actionable ${message}`,
          new RegExp(message, 'i').test(c.result.stderr + c.result.stdout),
          SOURCE.config,
        );
    },
  });

for (const kind of ['manual', 'spec', 'html']) {
  const id = `IA-035-${kind}`;
  const options = {
    mode: 'dry',
    traffic: { api: 0 },
    config: { dryRun: true },
  };
  add(
    kind === 'manual'
      ? manualCase(id, `Dry-run ${kind}`, options)
      : kind === 'spec'
        ? specCase(id, `Dry-run ${kind}`, options)
        : htmlCase(id, `Dry-run ${kind}`, options),
  );
}

for (const profile of ['generic', 'docusaurus', 'mkdocs-material', 'gitbook'])
  add(
    htmlCase(`IA-007-${profile}`, `Built-in ${profile} static extraction`, {
      html: htmlDocument({
        before: '<nav><a href="/forbidden">Decoy</a></nav>',
      })
        .replace('<main>', '<main><article class="markdown md-content__inner">')
        .replace('</main>', '</article></main>'),
      sourceSettings: { profile },
      verify: (c) => {
        c.assert.equal(
          'one intended operation',
          c.reports?.length,
          1,
          SOURCE.sources,
        );
      },
    }),
  );

for (const version of ['3.0.3', '3.1.0'])
  add(
    specCase(`IA-021-json-${version}`, `Import OpenAPI ${version} JSON`, {
      document: specDocument({ openapi: version }),
      verify: (c) =>
        c.assert.equal(
          'one normalized operation',
          c.reports?.length,
          1,
          SOURCE.openapi,
        ),
    }),
  );
add(
  specCase('IA-021-swagger-2.0', 'Import Swagger 2.0 through conversion', {
    document: {
      swagger: '2.0',
      info: { title: 'Independent API', version: '1' },
      host: new URL(ORIGINS.api).host,
      schemes: ['http'],
      paths: {
        '/widgets': {
          get: {
            produces: ['application/json'],
            responses: {
              200: {
                description: 'OK',
                schema: {
                  type: 'object',
                  properties: { ok: { type: 'boolean' } },
                },
              },
            },
          },
        },
      },
    },
    verify: (c) => {
      c.assert.equal(
        'one normalized operation',
        c.reports?.length,
        1,
        SOURCE.openapi,
      );
      c.assert.truth(
        'conversion diagnostic',
        JSON.stringify(c.artifacts).includes('OPENAPI_CONVERTED_FROM_SWAGGER2'),
        SOURCE.openapi,
      );
    },
  }),
);
for (const version of ['4.0.0', null])
  add(
    specCase(
      `IA-021-unsupported-${version}`,
      `Unsupported specification version ${version}`,
      {
        document: specDocument(
          version === null ? { openapi: undefined } : { openapi: version },
        ),
        traffic: { api: 0 },
        verify: (c) => {
          c.assert.truth(
            'unsupported version diagnostic',
            JSON.stringify(c.artifacts).includes('OPENAPI_UNSUPPORTED_VERSION'),
            SOURCE.openapi,
          );
          c.assert.equal(
            'no invented operation',
            c.reports?.length,
            0,
            SOURCE.openapi,
          );
        },
      },
    ),
  );
