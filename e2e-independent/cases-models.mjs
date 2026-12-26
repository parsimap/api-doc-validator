import { add } from './cases-inputs.mjs';
import { manualOperation, htmlDocument, ORIGINS, SOURCE } from './harness.mjs';
import { contracts } from './cases-openapi.mjs';

export function collection(url = `${ORIGINS.api}/widgets`, method = 'GET') {
  return {
    info: {
      name: 'Independent collection',
      schema:
        'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
    },
    item: [{ name: 'Widgets', request: { method, url } }],
  };
}
export function operationReport(c, method, pathname) {
  return c.reports?.find(
    (r) => r.operation.method === method && r.operation.path === pathname,
  );
}
function pairCase(
  id,
  name,
  { conflict = false, order = false, policies = [], verify, extra = {} } = {},
) {
  return {
    id,
    name,
    source: SOURCE.sources,
    mode: 'dry',
    traffic: { docs: 0, api: 0 },
    prepare: async (c) => {
      const a = await c.write('a.json', {
        schemaVersion: '1.0.0',
        operations: [
          manualOperation({
            parameters: [
              {
                name: 'limit',
                location: 'query',
                type: 'integer',
                required: false,
                example: 2,
              },
            ],
          }),
        ],
      });
      const b = await c.write('b.json', {
        schemaVersion: '1.0.0',
        operations: [
          manualOperation({
            parameters: [
              {
                name: 'limit',
                location: 'query',
                type: 'integer',
                required: conflict,
                example: 2,
              },
            ],
          }),
        ],
      });
      const sources = [
        {
          id: 'a',
          kind: 'manual/contract',
          location: a,
          revision: 'release-a',
          environment: 'independent-test',
        },
        {
          id: 'b',
          kind: 'manual/contract',
          location: b,
          revision: 'release-b',
          lineage: [{ relation: 'derived-from', sourceId: 'a' }],
        },
      ];
      return {
        dryRun: true,
        sources: order ? sources.reverse() : sources,
        reconciliation: { policies },
        ...extra,
      };
    },
    verify: (c) => {
      const conflicts =
        c.artifacts['source-conflicts.json']?.sourceConflicts ?? [];
      c.assert.equal(
        'source conflict presence',
        conflicts.length > 0,
        conflict,
        SOURCE.sources,
      );
      if (verify) verify(c);
    },
  };
}
add(
  pairCase('IA-014-repeat', 'Repeated manual kind stays distinct', {
    verify: (c) => {
      const s = c.artifacts['sources.json']?.sources ?? [];
      c.assert.truth(
        'configured a retained',
        s.some((s) => s.id === 'a'),
        SOURCE.sources,
      );
      c.assert.truth(
        'configured b retained',
        s.some((s) => s.id === 'b'),
        SOURCE.sources,
      );
      c.assert.truth(
        'both configured members present',
        ['a', 'b'].every((id) =>
          s.some((s) => s.lineage?.some((l) => l.sourceId === id)),
        ),
        SOURCE.sources,
      );
    },
  }),
);
add(
  pairCase('IA-016-agreement', 'Same facts agree without source authority', {
    verify: (c) =>
      c.assert.equal(
        'agreed requiredness',
        contracts(c)[0]?.parameters[0]?.required,
        false,
        SOURCE.sources,
      ),
  }),
);
for (const reverse of [false, true])
  add(
    pairCase(
      `IA-016-conflict-${reverse ? 'reverse' : 'forward'}`,
      'Conflicting sources stay unresolved regardless of order',
      {
        conflict: true,
        order: reverse,
        verify: (c) =>
          c.assert.equal(
            'requiredness withheld',
            contracts(c)[0]?.parameters[0]?.required,
            undefined,
            SOURCE.sources,
          ),
      },
    ),
  );
const preferA = {
  id: 'prefer-a',
  match: { kind: 'operation-parameter', property: 'required' },
  prefer: { sources: ['a'] },
};
add(
  pairCase(
    'IA-017-prefer',
    'Explicit policy selects source A while retaining conflict',
    {
      conflict: true,
      policies: [preferA],
      verify: (c) => {
        c.assert.equal(
          'preferred source requiredness',
          contracts(c)[0]?.parameters[0]?.required,
          false,
          SOURCE.sources,
        );
        c.assert.truth(
          'policy rule recorded',
          contracts(c)[0]?.reconciliationBasis?.some(
            (r) => r.ruleId === 'config:prefer-a',
          ),
          SOURCE.sources,
        );
      },
    },
  ),
);
add(
  pairCase(
    'IA-017-overlap',
    'Overlapping policies do not choose arbitrary winner',
    {
      conflict: true,
      policies: [
        preferA,
        { ...preferA, id: 'prefer-b', prefer: { sources: ['b'] } },
      ],
      verify: (c) =>
        c.assert.equal(
          'overlap unresolved',
          contracts(c)[0]?.parameters[0]?.required,
          undefined,
          SOURCE.sources,
        ),
    },
  ),
);
add(
  pairCase(
    'IA-017-absent',
    'Absent preferred modality cannot arbitrate conflict',
    {
      conflict: true,
      policies: [
        {
          id: 'missing',
          match: { kind: 'operation-parameter', property: 'required' },
          prefer: { modalities: ['decided'] },
        },
      ],
      verify: (c) =>
        c.assert.equal(
          'absent preference unresolved',
          contracts(c)[0]?.parameters[0]?.required,
          undefined,
          SOURCE.sources,
        ),
    },
  ),
);
for (const stage of ['planning', 'resolved'])
  add(
    pairCase(`IA-017-stage-${stage}`, `Policy stage ${stage}`, {
      conflict: true,
      policies: [{ ...preferA, stages: [stage] }],
      verify: (c) => {
        c.assert.equal(
          'planning requiredness',
          contracts(c)[0]?.parameters[0]?.required,
          stage === 'planning' ? false : undefined,
          SOURCE.sources,
        );
        c.assert.equal(
          'resolved requiredness',
          contracts(c, 'resolved')[0]?.parameters[0]?.required,
          stage === 'resolved' ? false : undefined,
          SOURCE.sources,
        );
      },
    }),
  );

for (const [id, url, method, expected, unmatched] of [
  ['absolute', `${ORIGINS.api}/widgets?mode=a`, 'GET', true],
  ['relative', '/widgets', 'GET', true],
  ['slash', '{{baseUrl}}/widgets/', 'GET', true],
  ['wildcard', '{{baseUrl}}/{{resource}}', 'GET', true],
  ['method', '/widgets', 'POST', false, 'operation:post:/widgets'],
  [
    'depth',
    '/{{resource}}/widgets',
    'GET',
    false,
    'operation:get:/{resource}/widgets',
  ],
])
  add({
    id: `IA-019-${id}`,
    name: `Postman canonical match ${id}`,
    source: SOURCE.sources,
    mode: 'dry',
    // An unmatched request is listed as its own operation, without a contract to plan from.
    ...(unmatched ? { blockedOperations: [unmatched] } : {}),
    traffic: { docs: 0, api: 0 },
    prepare: async (c) => {
      const m = await c.write('manual.json', {
        schemaVersion: '1.0.0',
        operations: [manualOperation()],
      });
      const p = await c.write('collection.json', collection(url, method));
      return {
        dryRun: true,
        sources: [
          { id: 'manual', kind: 'manual/contract', location: m },
          { id: 'postman', kind: 'collection/postman', location: p },
        ],
      };
    },
    verify: (c) => {
      const report = operationReport(c, 'GET', '/widgets');
      c.assert.equal(
        'canonical match flag',
        report?.postman?.matched,
        expected,
        'docs/how-it-works.md#postman-matching',
      );
      c.assert.equal(
        'collection available',
        report?.postman?.available,
        true,
        'docs/how-it-works.md#postman-matching',
      );
    },
  });

for (const kind of ['attach', 'rescue', 'conflict'])
  add({
    id: `IA-012-${kind}`,
    name: `Manual source ${kind} beside HTML`,
    source: SOURCE.manual,
    mode: 'dry',
    traffic: { docs: ['GET /docs/page'], api: 0 },
    prepare: async (c) => {
      c.handlers.docs = () => ({
        body:
          kind === 'rescue'
            ? '<html><main>No recognizable API documentation.</main></html>'
            : htmlDocument(),
      });
      const operation = manualOperation({
        documentationUrl: `${ORIGINS.docs}/docs/page`,
        ...(kind === 'conflict'
          ? { responseFields: [{ path: 'ok', type: 'string', required: true }] }
          : {}),
      });
      const m = await c.write('manual.json', {
        schemaVersion: '1.0.0',
        operations: [operation],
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
          { id: 'manual', kind: 'manual/contract', location: m },
        ],
      };
    },
    verify: (c) => {
      c.assert.equal(
        'one associated operation',
        c.reports?.length,
        1,
        SOURCE.manual,
      );
      if (kind === 'conflict')
        c.assert.truth(
          'conflict retained',
          (c.artifacts['source-conflicts.json']?.sourceConflicts ?? []).length >
            0,
          SOURCE.manual,
        );
    },
  });

for (const selection of ['a', 'b', 'both'])
  add({
    id: `IA-004-${selection}`,
    name: `Source selection ${selection} preserves referenced ancestry`,
    source: SOURCE.sources,
    mode: 'dry',
    traffic: {
      docs:
        selection === 'both'
          ? ['GET /a/page', 'GET /b/page']
          : [`GET /${selection}/page`],
      api: 0,
    },
    args:
      selection === 'both'
        ? ['--source', 'a', '--source', 'b']
        : ['--source', selection],
    prepare: async (c) => {
      c.handlers.docs = () => ({ body: htmlDocument() });
      return {
        dryRun: true,
        sources: [
          {
            id: 'a',
            kind: 'documentation/html',
            location: `${ORIGINS.docs}/a/`,
            pages: ['page'],
          },
          {
            id: 'b',
            kind: 'documentation/html',
            location: `${ORIGINS.docs}/b/`,
            pages: ['page'],
            lineage: [{ relation: 'derived-from', sourceId: 'a' }],
          },
        ],
      };
    },
    verify: (c) => {
      if (selection === 'b') {
        c.assert.truth(
          'referenced ancestor registered',
          c.artifacts['sources.json']?.sources?.some((s) => s.id === 'a'),
          SOURCE.sources,
        );
        c.assert.truth(
          'referenced ancestor listed',
          c.artifacts['manifest.json']?.configuration?.referencedSources?.some(
            (s) => s.id === 'a',
          ),
          SOURCE.sources,
        );
      }
    },
  });

for (const digits of [
  'persian',
  'arabic',
  'ambiguous-decimal',
  'ambiguous-group',
  'ambiguous-minus',
  'string',
  'boolean',
]) {
  const data = {
    persian: ['integer', '۱۲', 12],
    arabic: ['integer', '١٢', 12],
    'ambiguous-decimal': ['number', '۱٫۵', '۱٫۵'],
    'ambiguous-group': ['integer', '۱,۰۰۰', '۱,۰۰۰'],
    'ambiguous-minus': ['integer', '−۱', '−۱'],
    string: ['string', '۱۲', '۱۲'],
    boolean: ['boolean', 'false', false],
  }[digits];
  add({
    id: `IA-011-${digits}`,
    name: `Scalar normalization ${digits}`,
    source: SOURCE.matrix,
    mode: 'dry',
    traffic: { docs: 0, api: 0 },
    prepare: async (c) => {
      const file = await c.write('manual.json', {
        schemaVersion: '1.0.0',
        operations: [
          manualOperation({
            parameters: [
              {
                name: 'value',
                location: 'query',
                type: data[0],
                example: data[1],
                default: data[1],
                enum: [data[1]],
              },
            ],
          }),
        ],
      });
      return {
        dryRun: true,
        sources: [{ id: 'manual', kind: 'manual/contract', location: file }],
      };
    },
    verify: (c) => {
      const p = contracts(c)[0]?.parameters[0];
      for (const field of ['example', 'default'])
        c.assert.equal(
          `normalized ${field}`,
          p?.[field],
          data[2],
          SOURCE.matrix,
        );
      c.assert.equal('normalized enum', p?.enum, [data[2]], SOURCE.matrix);
    },
  });
}

for (const field of ['responses', 'parameters'])
  add({
    id: `IA-012-partial-${field}`,
    name: `Manual ${field} defaults partial`,
    source: SOURCE.manual,
    mode: 'dry',
    traffic: { docs: 0, api: 0 },
    prepare: async (c) => {
      const op = manualOperation({
        completeness: undefined,
        parameters: [
          { name: 'limit', location: 'query', type: 'integer', example: 2 },
        ],
      });
      const f = await c.write('manual.json', {
        schemaVersion: '1.0.0',
        operations: [op],
      });
      return {
        dryRun: true,
        sources: [{ id: 'manual', kind: 'manual/contract', location: f }],
      };
    },
    verify: (c) =>
      c.assert.equal(
        'undeclared completeness partial',
        contracts(c)[0]?.completeness[field]?.status,
        'partial',
        SOURCE.manual,
      ),
  });

add({
  id: 'IA-003-legacy',
  name: 'Compatible legacy docs configuration',
  source: SOURCE.sources,
  mode: 'dry',
  traffic: { docs: ['GET /docs/page'], api: 0 },
  prepare: async (c) => {
    c.handlers.docs = () => ({ body: htmlDocument() });
    return { docsRoot: `${ORIGINS.docs}/docs/`, pages: ['page'], dryRun: true };
  },
  verify: (c) =>
    c.assert.truth(
      'legacy configured documentation identity',
      c.artifacts['sources.json']?.sources?.some(
        (s) => s.id === 'documentation',
      ),
      SOURCE.sources,
    ),
});
