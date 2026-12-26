import { add, htmlCase } from './cases-inputs.mjs';
import { ORIGINS, SOURCE, htmlDocument, json, filesUnder } from './harness.mjs';
import { contracts, codes } from './cases-openapi.mjs';
import path from 'node:path';

const dry = { mode: 'dry', traffic: { api: 0 }, config: { dryRun: true } };
for (const inherited of [false, true])
  add({
    id: `IA-005-accumulation-${inherited ? 'inherited' : 'source-only'}`,
    name: 'Profile aliases and ignored regions accumulate across layers',
    source: 'docs/configuration.md#site-profiles-and-html-settings',
    mode: 'dry',
    traffic: { docs: ['GET /docs/page'], api: 0 },
    prepare: async (c) => {
      const table = (header, name) =>
        `<table><tr><th>${header}</th><th>Type</th></tr><tr><td>${name}</td><td>string</td></tr></table>`;
      const body = ['A', 'B', 'C']
        .map(
          (x) =>
            table(`Field_${x}`, `param${x}`) +
            `<aside class="noise${x}">${table('Name', `noise${x}`)}</aside>`,
        )
        .join('');
      c.handlers.docs = () => ({
        body: htmlDocument().replace(
          '<h2>Response schema</h2>',
          `<h2>Parameters</h2>${body}<h2>Response schema</h2>`,
        ),
      });
      return {
        dryRun: true,
        profiles: {
          first: {
            html: {
              tableColumns: { name: ['Field_A'] },
              ignoreSelectors: ['.noiseA'],
            },
          },
          second: {
            extends: 'first',
            html: {
              tableColumns: { name: ['Field_B'] },
              ignoreSelectors: ['.noiseB'],
            },
          },
        },
        sources: [
          {
            id: 'docs',
            kind: 'documentation/html',
            location: `${ORIGINS.docs}/docs/`,
            pages: ['page'],
            ...(inherited ? { profile: 'second' } : {}),
            html: {
              endpointSelector: 'section',
              tableColumns: { name: ['Field_C'] },
              ignoreSelectors: ['.noiseC'],
            },
          },
        ],
      };
    },
    verify: (c) =>
      c.assert.equal(
        'exact accumulated parameter names',
        contracts(c)[0]
          ?.parameters.map((p) => p.name)
          .sort(),
        inherited
          ? ['paramA', 'paramB', 'paramC']
          : ['noiseA', 'noiseB', 'paramC'],
        SOURCE.sources,
      ),
  });
for (const target of ['pre', 'code'])
  add(
    htmlCase(
      `IA-008-request-selector-${target}`,
      `Request selector applied to ${target} preserves parsed example`,
      {
        ...dry,
        html: htmlDocument({
          example: `${ORIGINS.api}/widgets?selector=proof`,
        }).replace(
          target === 'pre' ? '<pre><code>curl' : '<code>curl',
          target === 'pre'
            ? '<pre class="request"><code>curl'
            : '<code class="request">curl',
        ),
        sourceSettings: { html: { requestExampleSelector: '.request' } },
        verify: (c) => {
          c.assert.equal(
            'one parsed documented request',
            contracts(c)[0]?.requestExamples?.length,
            1,
            SOURCE.sources,
          );
          c.assert.equal(
            'request example query preserved',
            contracts(c)[0]?.requestExamples?.[0]?.url,
            `${ORIGINS.api}/widgets?selector=proof`,
            SOURCE.sources,
          );
        },
      },
    ),
  );
for (const response of [false, true])
  add(
    htmlCase(
      `IA-008-separated-response-${response ? 'present' : 'absent'}`,
      'Response example does not contaminate request diagnostics',
      {
        ...dry,
        html: htmlDocument()
          .replace('<pre><code>curl', '<pre class="request"><code>curl')
          .replace(
            '<h2>Response example</h2><pre><code>{"ok":true}</code></pre>',
            response
              ? '<h2>Response example</h2><pre class="response"><code>{"ok":true}</code></pre>'
              : '',
          ),
        sourceSettings: {
          html: {
            requestExampleSelector: 'pre.request',
            responseExampleSelector: 'pre.response',
          },
        },
        verify: (c) => {
          c.assert.equal(
            'exactly one parsed request',
            contracts(c)[0]?.requestExamples.length,
            1,
            SOURCE.sources,
          );
          c.assert.equal(
            'no response mistaken for unparsed request',
            codes(c).includes('REQUEST_EXAMPLE_UNPARSED'),
            false,
            SOURCE.sources,
          );
          if (response)
            c.assert.equal(
              'response example parsed separately',
              contracts(c)[0]?.response.examples.length,
              1,
              SOURCE.sources,
            );
        },
      },
    ),
  );
for (const kind of [
  'content',
  'ignore',
  'headings',
  'columns',
  'attributes',
  'examples',
  'unmatched',
]) {
  let html = htmlDocument({
    parameters: [['limit', 'integer', 'false', '2', '', '1', '3']],
  });
  let settings = {};
  if (kind === 'content') {
    html = `<aside><h1>POST /decoy</h1></aside><div id="contract">${html}</div>`;
    settings = { contentSelector: '#contract' };
  }
  if (kind === 'ignore') {
    html = html.replace(
      '<main>',
      '<main><aside class="ignore"><h2>Required parameters</h2><table><tr><th>Name</th><th>Type</th></tr><tr><td>secretDecoy</td><td>string</td></tr></table></aside>',
    );
    settings = { ignoreSelectors: ['.ignore'] };
  }
  if (kind === 'headings') {
    html = html.replace('Response schema', 'Returned fields');
    settings = { headings: { responseSchema: ['Returned fields'] } };
  }
  if (kind === 'columns') {
    html = html.replace('<th>Path</th>', '<th>Canonical field</th>');
    settings = { responseTableColumns: { path: ['Canonical field'] } };
  }
  if (kind === 'attributes') {
    html = html
      .replaceAll('data-method', 'verb')
      .replaceAll('data-path', 'route');
    settings = {
      endpointSelector: 'section',
      attributes: { method: 'verb', path: 'route' },
    };
  }
  if (kind === 'examples') {
    html = html.replace('<code>curl', '<code class="request">curl');
    settings = { requestExampleSelector: '.request' };
  }
  if (kind === 'unmatched') settings = { contentSelector: '.absent' };
  add(
    htmlCase(`IA-008-${kind}`, `HTML selector ${kind}`, {
      ...dry,
      html,
      sourceSettings: { html: settings },
      ...(kind === 'unmatched' ? { mode: 'live' } : {}),
      verify: (c) => {
        if (kind === 'unmatched')
          c.assert.truth(
            'unmatched selector diagnostic',
            codes(c).length > 0 ||
              c.artifacts['extraction-coverage.json']?.inputsNeedingAttention
                ?.length > 0,
            SOURCE.sources,
          );
        else {
          c.assert.equal(
            'one intended operation',
            contracts(c).length,
            1,
            SOURCE.sources,
          );
          c.assert.equal(
            'exact endpoint path',
            contracts(c)[0]?.operation.path,
            '/widgets',
            SOURCE.sources,
          );
          c.assert.truth(
            'response field extracted',
            contracts(c)[0]?.response.fields.some((f) => f.path === 'ok'),
            SOURCE.sources,
          );
          c.assert.truth(
            'decoy excluded',
            !JSON.stringify(contracts(c)).includes('secretDecoy'),
            SOURCE.sources,
          );
        }
      },
    }),
  );
}
add(
  htmlCase('IA-009-two', 'Two operation containers keep separate identities', {
    ...dry,
    html: `<html><main>${htmlDocument().match(/<section[\s\S]*<\/section>/)[0]}${htmlDocument({ pathname: '/other', example: `${ORIGINS.api}/other` }).match(/<section[\s\S]*<\/section>/)[0]}</main></html>`,
    sourceSettings: { html: { endpointSelector: 'section' } },
    verify: (c) =>
      c.assert.equal(
        'exact two operation paths',
        contracts(c)
          .map((p) => p.operation.path)
          .sort(),
        ['/other', '/widgets'],
        SOURCE.matrix,
      ),
  }),
);
add(
  htmlCase(
    'IA-009-identity',
    'Declared endpoint identity beats concrete example',
    {
      ...dry,
      html: htmlDocument({ example: `${ORIGINS.api}/concrete/123` }),
      // The example names another operation, so neither has a request that is safe to plan.
      blockedPlan: true,
      verify: (c) => {
        const operations = c.artifacts['inventory.json']?.operations ?? [];
        c.assert.equal(
          'declared operation and the example operation are both listed',
          operations.map((o) => o.path).sort(),
          ['/concrete/123', '/widgets'],
          'docs/how-it-works.md#operations-without-a-contract',
        );
        c.assert.equal(
          'documented fields stay with the declared operation',
          contracts(c)
            .filter((p) => p.response.fields.some((f) => f.path === 'ok'))
            .map((p) => p.operation.path),
          ['/widgets'],
          SOURCE.matrix,
        );
        c.assert.truth(
          'example-only operation has a planning block',
          operations.find((o) => o.path === '/concrete/123')?.planningBlock
            ?.code,
          'docs/how-it-works.md#operations-without-a-contract',
        );
      },
    },
  ),
);
for (const reversed of [false, true]) {
  const fields = [
    ['status', 'string', 'true'],
    ['data', 'object', 'false'],
    ['id', 'integer', 'false'],
  ];
  if (reversed) fields.reverse();
  add(
    htmlCase(
      `IA-010-flat-${reversed ? 'reversed' : 'forward'}`,
      'Flat rows do not imply hierarchy',
      {
        ...dry,
        html: htmlDocument({ fields }).replace(
          '<th>Path</th>',
          '<th>Name</th>',
        ),
        verify: (c) => {
          c.assert.truth(
            'nonempty response fields',
            contracts(c)[0]?.response.fields.length > 0,
            SOURCE.matrix,
          );
          c.assert.truth(
            'no invented nested path',
            contracts(c)[0]?.response.fields.every(
              (f) => f.path === null || !f.path.includes('.'),
            ),
            SOURCE.matrix,
          );
        },
      },
    ),
  );
}
add(
  htmlCase(
    'IA-010-array',
    'Explicit array container and item paths remain separate',
    {
      ...dry,
      html: htmlDocument({
        fields: [
          ['items', 'array', 'true'],
          ['items[].id', 'integer', 'true'],
          ['items[].groups', 'array', 'false'],
          ['items[].groups[].name', 'string', 'false'],
        ],
      }),
      verify: (c) => {
        const fields = contracts(c)[0]?.response.fields ?? [];
        for (const p of [
          'items',
          'items[].id',
          'items[].groups',
          'items[].groups[].name',
        ])
          c.assert.truth(
            `canonical ${p}`,
            fields.some((f) => f.path === p),
            SOURCE.matrix,
          );
        c.assert.equal(
          'array container type',
          fields.find((f) => f.path === 'items')?.type,
          'array',
          SOURCE.matrix,
        );
      },
    },
  ),
);

add(
  htmlCase('IA-006-inert', 'Static profile and scripts cannot invent facts', {
    ...dry,
    html: htmlDocument({
      before: `<script>fetch('${ORIGINS.forbidden}/execute');document.body.innerHTML='GET /evil';</script>`,
    }),
    sourceSettings: { profile: 'generic' },
    verify: (c) =>
      c.assert.equal(
        'script did not create operation',
        contracts(c).map((p) => p.operation.path),
        ['/widgets'],
        SOURCE.matrix,
      ),
  }),
);
for (const layer of ['extends', 'source', 'cli'])
  add({
    id: `IA-005-${layer}`,
    name: `Configuration precedence ${layer}`,
    source: SOURCE.sources,
    mode: 'dry',
    traffic: {
      docs: layer === 'cli' ? ['GET /docs/override'] : ['GET /docs/page'],
      api: 0,
    },
    args: layer === 'cli' ? ['--page', 'override'] : [],
    prepare: async (c) => {
      c.handlers.docs = () => ({
        body: `<div id="first">${htmlDocument({ pathname: '/first', example: ORIGINS.api + '/first' })}</div><div id="second">${htmlDocument({ pathname: '/second', example: ORIGINS.api + '/second' })}</div>`,
      });
      return {
        dryRun: true,
        profiles: {
          first: { html: { contentSelector: '#first' } },
          second: { extends: 'first', html: { contentSelector: '#second' } },
        },
        sources: [
          {
            id: 'docs',
            kind: 'documentation/html',
            location: `${ORIGINS.docs}/docs/`,
            pages: ['page'],
            profile: 'second',
            ...(layer === 'source'
              ? { html: { contentSelector: '#first' } }
              : {}),
          },
        ],
      };
    },
    verify: (c) =>
      c.assert.equal(
        'winning content selector',
        contracts(c).map((p) => p.operation.path),
        [layer === 'source' ? '/first' : '/second'],
        SOURCE.sources,
      ),
  });

for (const over of [false, true])
  add({
    id: `IA-048-pages-${over ? 'over' : 'exact'}`,
    name: `Crawl page budget ${over ? 'above' : 'at'} limit`,
    source: SOURCE.matrix,
    mode: 'dry',
    traffic: { docs: ['GET /docs/', 'GET /docs/a', 'GET /docs/b'], api: 0 },
    prepare: async (c) => {
      c.handlers.docs = (e, u) => ({
        body: htmlDocument({
          after:
            u.pathname === '/docs/'
              ? `<a href="a">A</a><a href="b">B</a>${over ? '<a href="c">C</a>' : ''}`
              : '',
        }),
      });
      return {
        dryRun: true,
        sources: [
          {
            id: 'docs',
            kind: 'documentation/html',
            location: `${ORIGINS.docs}/docs/`,
            maxPages: 3,
          },
        ],
      };
    },
    verify: (c) => {
      c.assert.equal(
        'crawl truncation exactness',
        c.artifacts['discovery.json']?.truncated,
        over,
        SOURCE.matrix,
      );
      c.assert.equal(
        'genuine remaining pages',
        c.artifacts['discovery.json']?.stats.remaining,
        over ? 1 : 0,
        SOURCE.matrix,
      );
    },
  });
add({
  id: 'IA-048-redirect-root',
  name: 'Redirected root self-links do not consume page budget twice',
  source: SOURCE.matrix,
  mode: 'dry',
  traffic: { docs: ['GET /docs', 'GET /docs/', 'GET /docs/a'], api: 0 },
  prepare: async (c) => {
    c.handlers.docs = (e, u) =>
      u.pathname === '/docs'
        ? { status: 302, headers: { location: '/docs/' }, body: 'redirect' }
        : {
            body: htmlDocument({
              after:
                u.pathname === '/docs/'
                  ? '<a href="/docs/">self</a><a href="/docs/a">A</a>'
                  : '',
            }),
          };
    return {
      dryRun: true,
      sources: [
        {
          id: 'docs',
          kind: 'documentation/html',
          location: `${ORIGINS.docs}/docs`,
          maxPages: 2,
        },
      ],
    };
  },
  verify: (c) =>
    c.assert.equal(
      'no false truncation',
      c.artifacts['discovery.json']?.truncated,
      false,
      SOURCE.matrix,
    ),
});
add({
  id: 'IA-081-links',
  name: 'Crawl filters fragments, outside root, assets and denied links',
  source:
    'ARCHITECTURE_AND_ROADMAP.md#layer-2-documentation-acquisition-and-crawling',
  mode: 'dry',
  traffic: { docs: ['GET /docs/', 'GET /docs/a'], api: 0 },
  prepare: async (c) => {
    c.handlers.docs = (e, u) => ({
      body: htmlDocument({
        after:
          u.pathname === '/docs/'
            ? `<a href="a#first">A</a><a href="a#second">same</a><a href="/outside">outside</a><a href="asset.png">asset</a><a href="manual.pdf">download</a><a href="blocked">denied</a><a href="${ORIGINS.forbidden}/outside">foreign</a>`
            : '',
      }),
    });
    return {
      dryRun: true,
      sources: [
        {
          id: 'docs',
          kind: 'documentation/html',
          location: `${ORIGINS.docs}/docs/`,
          deny: ['blocked'],
        },
      ],
    };
  },
  verify: (c) =>
    c.assert.equal(
      'only two documents acquired',
      c.artifacts['discovery.json']?.stats.fetched,
      2,
      SOURCE.sources,
    ),
});

for (const save of [false, true])
  add({
    id: `IA-053-${save ? 'save' : 'default'}`,
    name: `Inspect fixture ${save ? 'opt-in' : 'default'}`,
    source: SOURCE.inspect,
    mode: 'inspect',
    traffic: { docs: ['GET /docs/page'], api: 0 },
    args: [
      '--report',
      'inspection.json',
      ...(save ? ['--save-fixtures', 'fixtures'] : []),
    ],
    prepare: async (c) => {
      c.secrets.push('Ia-InspectToken-379');
      c.handlers.docs = () => ({
        body: htmlDocument({
          before: `<script>fetch('${ORIGINS.forbidden}/execute')</script><iframe src="${ORIGINS.forbidden}/frame"></iframe><form><input value="Ia-InspectToken-379"></form><div onclick="alert('Ia-InspectToken-379')">ignored handler</div>`,
        }),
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
        auth: { type: 'bearer', token: 'Ia-InspectToken-379' },
      };
    },
    verify: async (c) => {
      const report = await json(path.join(c.caseDir, 'inspection.json'));
      c.assert.equal(
        'inspection runtimeRequests',
        report.runtimeRequests,
        0,
        SOURCE.inspect,
      );
      c.assert.equal(
        'inspection mode',
        report.mode,
        'read-only',
        SOURCE.inspect,
      );
      const fixtures = await filesUnder(path.join(c.caseDir, 'fixtures'));
      c.assert.equal(
        'fixture creation only on opt-in',
        fixtures.length > 0,
        save,
        SOURCE.inspect,
      );
      if (save) {
        for (const file of fixtures) {
          const text = await (
            await import('node:fs/promises')
          ).readFile(file, 'utf8');
          for (const forbidden of [
            '<script',
            '<iframe',
            '<form',
            'onclick=',
            'Ia-InspectToken-379',
          ])
            c.assert.truth(
              `sanitized fixture excludes ${forbidden}`,
              !text.includes(forbidden),
              SOURCE.inspect,
            );
        }
      }
    },
  });
add({
  id: 'IA-052-unavailable',
  name: 'Inspect explains incomplete extraction',
  source: SOURCE.inspect,
  mode: 'inspect',
  traffic: { docs: ['GET /docs/page'], api: 0 },
  args: ['--report', 'inspection.json'],
  prepare: async (c) => {
    c.handlers.docs = () => ({
      body: '<html><main>API documentation unavailable.</main></html>',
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
    };
  },
  verify: async (c) => {
    const report = await json(path.join(c.caseDir, 'inspection.json'));
    c.assert.truth(
      'actionable extraction needs',
      report.inputs?.some((i) => i.suggestedActions?.length),
      SOURCE.inspect,
    );
  },
});
