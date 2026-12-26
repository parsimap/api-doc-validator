import { add, manualCase, specCase } from './cases-inputs.mjs';
import {
  manualOperation,
  ORIGINS,
  SOURCE,
  specDocument,
  htmlDocument,
  json,
} from './harness.mjs';
import { contracts } from './cases-openapi.mjs';
import { pluginSource } from './cases-plugins.mjs';
import { collection } from './cases-models.mjs';
import path from 'node:path';
import { readFile, writeFile } from 'node:fs/promises';
import { canonicalContracts, determinismExclusions } from './determinism.mjs';

const raw = (c) =>
  Object.entries(c.artifacts)
    .filter(([n]) => n.includes('/evidence/') && !n.endsWith('/index.json'))
    .map(([, v]) => v);
export function normalizedContract(extra = {}) {
  return {
    endpoint: { method: 'GET', path: '/widgets' },
    parameters: [],
    sampleRequests: [{ method: 'GET', url: `${ORIGINS.api}/widgets` }],
    documentedResponseFields: [
      { name: 'ok', path: 'ok', type: 'boolean', required: true },
    ],
    sourceCompleteness: {
      parameters: { status: 'complete' },
      responses: { status: 'complete' },
      semantics: { status: 'complete' },
    },
    ...extra,
  };
}
export function providerCase(
  id,
  name,
  {
    contract = normalizedContract(),
    body = { ok: true },
    status = 200,
    config = {},
    traffic = {},
    verify,
  } = {},
) {
  return {
    id,
    name,
    source: SOURCE.plugin,
    traffic: { docs: 0, api: 1, ...traffic },
    prepare: async (c) => {
      const file = await c.write('contract.json', contract);
      const module = await c.write('plugin.mjs', pluginSource('provider'));
      c.handlers.api = () => ({ status, body });
      return {
        sources: [
          { id: 'custom', kind: 'independent/catalog', location: file },
        ],
        plugins: [{ module }],
        ...config,
      };
    },
    verify,
  };
}
const operations = [
  ['fieldAbsent', 'value', undefined, { ok: true }, { ok: true, value: 1 }],
  ['fieldPresent', 'value', undefined, { ok: true, value: 1 }, { ok: true }],
  ['equals', 'value', 2, { ok: true, value: 2 }, { ok: true, value: 3 }],
  ['notEquals', 'value', 2, { ok: true, value: 3 }, { ok: true, value: 2 }],
  [
    'typeEquals',
    'value',
    'integer',
    { ok: true, value: 2 },
    { ok: true, value: 'two' },
  ],
  [
    'valueIn',
    'value',
    ['a', 'b'],
    { ok: true, value: 'a' },
    { ok: true, value: 'c' },
  ],
  [
    'valueNotIn',
    'value',
    ['a', 'b'],
    { ok: true, value: 'c' },
    { ok: true, value: 'a' },
  ],
  [
    'arrayLengthEquals',
    'value',
    2,
    { ok: true, value: [1, 2] },
    { ok: true, value: [1] },
  ],
  [
    'arrayMinLength',
    'value',
    2,
    { ok: true, value: [1, 2] },
    { ok: true, value: [1] },
  ],
  [
    'arrayMaxLength',
    'value',
    2,
    { ok: true, value: [1] },
    { ok: true, value: [1, 2, 3] },
  ],
];
for (const [operation, field, value, passBody, failBody] of operations)
  for (const passing of [true, false])
    add(
      providerCase(
        `IA-046-${operation}-${passing ? 'pass' : 'fail'}`,
        `Semantic ${operation} ${passing ? 'confirmed' : 'contradicted'}`,
        {
          contract: normalizedContract({
            semanticAssertions: [
              {
                id: 'assert-value',
                assert: {
                  operation,
                  path: field,
                  ...(value !== undefined ? { value } : {}),
                },
              },
            ],
          }),
          body: passing ? passBody : failBody,
          verify: (c) => {
            c.assert.equal(
              'semantic assertion result',
              raw(c)[0]?.semanticValidation?.assertions?.[0]?.result,
              passing ? 'confirmed' : 'contradicted',
              'docs/how-it-works.md#three-validation-layers',
            );
          },
        },
      ),
    );
add(
  providerCase(
    'IA-046-condition-missing',
    'Conditional notEquals excludes missing parameter',
    {
      contract: normalizedContract({
        parameters: [{ name: 'mode', location: 'query', type: 'string' }],
        semanticAssertions: [
          {
            id: 'conditional',
            when: { parameter: 'mode', notEquals: 'a' },
            assert: { operation: 'fieldAbsent', path: 'value' },
          },
        ],
      }),
      body: { ok: true, value: 'present' },
      verify: (c) => {
        const assertions = raw(c)[0]?.semanticValidation?.assertions ?? [];
        c.assert.equal(
          'missing parameter does not trigger assertion',
          assertions.length,
          0,
          'docs/how-it-works.md#three-validation-layers',
        );
      },
    },
  ),
);
add(
  providerCase(
    'IA-046-rejected',
    'Rejected responses skip successful-response semantic assertions',
    {
      contract: normalizedContract({
        semanticAssertions: [
          {
            id: 'success-only',
            assert: { operation: 'fieldPresent', path: 'value' },
          },
        ],
      }),
      status: 400,
      body: { error: 'Bad request' },
      verify: (c) => {
        c.assert.equal(
          'success assertions not evaluated',
          raw(c)[0]?.semanticValidation?.assertions?.length ?? 0,
          0,
          'docs/how-it-works.md#application-status-classification',
        );
      },
    },
  ),
);

for (const change of ['added', 'removed', 'type', 'length', 'scalar'])
  add({
    id: `IA-045-${change}`,
    name: `Structural observation ${change}`,
    source: 'docs/how-it-works.md#structural-comparison',
    traffic: { docs: 0, api: 2 },
    prepare: async (c) => {
      const contract = normalizedContract({
        parameters: [
          { name: 'toggle', location: 'query', type: 'boolean', example: true },
        ],
        sampleRequests: [{ url: `${ORIGINS.api}/widgets?toggle=true` }],
      });
      const f = await c.write('contract.json', contract);
      const module = await c.write('plugin.mjs', pluginSource('provider'));
      c.handlers.api = (e, url) => {
        const variant = url.searchParams.get('toggle') === 'false';
        const baseline = { ok: true, items: [{ id: 1 }], value: 1 };
        const body = !variant
          ? baseline
          : change === 'added'
            ? { ...baseline, extra: 'observed' }
            : change === 'removed'
              ? { ok: true, items: [{ id: 1 }] }
              : change === 'type'
                ? { ...baseline, value: 'one' }
                : change === 'length'
                  ? { ...baseline, items: [{ id: 1 }, { id: 2 }] }
                  : { ...baseline, value: 2 };
        return { body };
      };
      return {
        sources: [{ id: 'custom', kind: 'independent/catalog', location: f }],
        plugins: [{ module }],
        probe: {
          maxGeneratedPerEndpoint: 1,
          testOptionalOmission: false,
          testRequiredOmission: false,
          testBooleans: true,
          testEnums: false,
          testInvalidEnums: false,
          testDocumentedBounds: false,
        },
      };
    },
    verify: (c) => {
      const generated = raw(c).find((e) => e.rule !== 'documented-example');
      const field = {
        added: 'addedPaths',
        removed: 'removedPaths',
        type: 'typeChanges',
        length: 'arrayLengthChanges',
        scalar: 'changedValuePaths',
      }[change];
      c.assert.truth(
        'nonempty structural observation',
        generated?.structuralComparison?.[field]?.length > 0,
        'docs/how-it-works.md#structural-comparison',
      );
    },
  });

for (const complete of ['complete', 'partial', 'unavailable'])
  add(
    providerCase(
      `IA-047-${complete}`,
      `Incomplete response documentation ${complete}`,
      {
        contract: normalizedContract({
          sourceCompleteness: {
            parameters: { status: 'complete' },
            responses: { status: complete },
          },
        }),
        body: { ok: true, extra: 1 },
        verify: (c) => {
          const findings = c.artifacts['findings.json']?.findings ?? [];
          if (complete !== 'complete')
            c.assert.equal(
              'no undocumented-output finding from incomplete docs',
              findings.some((f) =>
                JSON.stringify(f).includes('undocumented-output'),
              ),
              false,
              'docs/how-it-works.md#conservative-documentation-completeness',
            );
          c.assert.equal(
            'response completeness retained',
            contracts(c)[0]?.completeness.responses.status,
            complete,
            SOURCE.output,
          );
        },
      },
    ),
  );

for (const mode of ['live', 'dry', 'empty'])
  add({
    id: `IA-054-${mode}`,
    name: `Canonical artifact integrity ${mode}`,
    source: SOURCE.output,
    mode: mode === 'dry' ? 'dry' : 'live',
    traffic: {
      docs: mode === 'empty' ? ['GET /docs/page'] : 0,
      api: mode === 'live' ? 1 : 0,
    },
    prepare: async (c) => {
      if (mode === 'empty') {
        c.handlers.docs = () => ({
          body: '<html><main>No operations.</main></html>',
        });
        return {
          sources: [
            {
              id: 'empty',
              kind: 'documentation/html',
              location: `${ORIGINS.docs}/docs/`,
              pages: ['page'],
            },
          ],
        };
      }
      const f = await c.write('manual.json', {
        schemaVersion: '1.0.0',
        operations: [manualOperation()],
      });
      return {
        dryRun: mode === 'dry',
        sources: [{ id: 'manual', kind: 'manual/contract', location: f }],
      };
    },
    verify: (c) => {
      c.assert.equal(
        'operation inventory cardinality',
        c.artifacts['inventory.json']?.operations?.length,
        mode === 'empty' ? 0 : 1,
        SOURCE.output,
      );
      if (mode === 'empty')
        c.assert.equal(
          'empty package does not claim candidate-ready',
          c.artifacts['release-readiness.json']?.outcome === 'candidate-ready',
          false,
          SOURCE.readiness,
        );
    },
  });
add(
  manualCase(
    'IA-055-map',
    'Evidence-backed facts have resolvable source-map provenance',
    {
      verify: (c) => {
        const maps = Object.entries(c.artifacts)
          .filter(([n]) => n.endsWith('/source-map.json'))
          .map(([, v]) => v);
        c.assert.truth(
          'source map nonempty at both stages',
          maps[0]?.facts.some((f) => f.stage === 'planning') &&
            maps[0]?.facts.some((f) => f.stage === 'resolved'),
          SOURCE.matrix,
        );
        c.assert.equal(
          'coverage and inventory operation count',
          c.artifacts['extraction-coverage.json']?.totals.operations,
          c.artifacts['inventory.json']?.operations.length,
          SOURCE.output,
        );
      },
    },
  ),
);
add(
  manualCase(
    'IA-056-large-json',
    'Raw JSON remains bounded and compact reports avoid payload duplication',
    {
      setup: (c) => {
        c.handlers.api = () => ({
          body: {
            ok: true,
            items: Array.from({ length: 100 }, (_, id) => ({
              id,
              text: 'independent-row-marker',
            })),
          },
        });
      },
      verify: (c) => {
        const e = raw(c)[0];
        c.assert.equal(
          'parsed JSON does not duplicate bodyText',
          Object.hasOwn(e.response, 'bodyText'),
          false,
          SOURCE.output,
        );
        c.assert.truth(
          'compact report has no full payload',
          !JSON.stringify(c.reports).includes('independent-row-marker'),
          SOURCE.output,
        );
      },
    },
  ),
);
for (const [classifier, status, body, expected] of [
  [{ classifier: 'http-status' }, 200, { ok: true }, 'accepted'],
  [{ classifier: 'http-status' }, 404, { error: 'absent' }, 'rejected'],
  [
    { classifier: 'boolean-field', booleanField: { path: 'accepted' } },
    200,
    { ok: true },
    'unknown',
  ],
  [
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
    'application-error',
  ],
])
  add(
    manualCase(`IA-057-${expected}`, `Observed response catalog ${expected}`, {
      operation: manualOperation({
        responseFields: [
          { path: 'ok', type: 'boolean' },
          { path: 'status', type: 'string' },
        ],
      }),
      config: { acceptance: classifier },
      setup: (c) => {
        c.handlers.api = () => ({ status, body });
      },
      verify: (c) => {
        const catalog = Object.entries(c.artifacts).find(([n]) =>
          n.endsWith('/response-catalog.json'),
        )?.[1];
        c.assert.equal(
          'exact catalog acceptance',
          catalog?.observed?.[0]?.acceptance,
          expected,
          SOURCE.output,
        );
        c.assert.truth(
          'catalog references actual execution',
          catalog?.observed?.[0]?.executions?.length > 0,
          SOURCE.output,
        );
      },
    }),
  );

for (const enabled of [false, true])
  add(
    specCase(
      `IA-058-${enabled ? 'enabled' : 'disabled'}`,
      `Candidate generation ${enabled}`,
      {
        config: { openapiOutput: { enabled } },
        verify: (c) =>
          c.assert.equal(
            'candidate is opt-in',
            Boolean(c.candidate),
            enabled,
            SOURCE.output,
          ),
      },
    ),
  );
add(
  specCase(
    'IA-059-runtime-field',
    'Observed fields never become required in generated schema',
    {
      config: { openapiOutput: { enabled: true } },
      setup: (c) => {
        c.handlers.api = () => ({ body: { ok: true, runtimeOnly: 3 } });
      },
      verify: (c) => {
        const schema =
          c.candidate?.paths?.['/widgets']?.get?.responses?.['200']?.content?.[
            'application/json'
          ]?.schema;
        c.assert.equal(
          'runtime-only field never required',
          schema?.required?.includes('runtimeOnly') ?? false,
          false,
          SOURCE.output,
        );
      },
    },
  ),
);
add(
  specCase(
    'IA-060-roundtrip',
    'Candidate reimport preserves normalized identities and parameters',
    {
      config: { openapiOutput: { enabled: true } },
      verify: async (c) => {
        const first = contracts(c).map((x) => ({
          operation: x.operation.id,
          parameters: x.parameters.map(({ evidenceIds, ...p }) => p),
        }));
        const filename = path.join(c.output, 'openapi/generated.yaml');
        const second = await c.runAgain({
          sources: [
            { id: 'candidate', kind: 'openapi/document', location: filename },
          ],
        });
        c.assert.equal(
          'roundtrip normalized equivalence',
          contracts(second).map((x) => ({
            operation: x.operation.id,
            parameters: x.parameters.map(({ evidenceIds, ...p }) => p),
          })),
          first,
          SOURCE.openapi,
        );
      },
    },
  ),
);

for (const full of [false, true])
  add({
    id: `IA-063-${full ? 'all-sources' : 'manual-collection'}`,
    name: `Best readiness reachable with ${full ? 'all agreeing sources' : 'manual and collection control'}`,
    source: SOURCE.readiness,
    traffic: { docs: full ? ['GET /docs/page'] : 0, api: 1 },
    prepare: async (c) => {
      const m = await c.write('manual.json', {
        schemaVersion: '1.0.0',
        operations: [
          manualOperation({
            service: 'Widgets',
            ...(full ? { requestExamples: [] } : {}),
          }),
        ],
      });
      const p = await c.write('collection.json', collection());
      const sources = [
        { id: 'manual', kind: 'manual/contract', location: m },
        { id: 'postman', kind: 'collection/postman', location: p },
      ];
      if (full) {
        const d = specDocument();
        d.paths['/widgets'].get.operationId = 'Widgets';
        const s = await c.write('spec.json', d);
        sources.push(
          { id: 'spec', kind: 'openapi/document', location: s },
          {
            id: 'docs',
            kind: 'documentation/html',
            location: `${ORIGINS.docs}/docs/`,
            pages: ['page'],
            html: {
              endpointSelector: 'section',
              requestExampleSelector: 'pre.request',
              responseExampleSelector: 'pre.response',
            },
          },
        );
        c.handlers.docs = () => ({
          body: htmlDocument()
            .replace(
              '<h1>GET /widgets</h1>',
              '<h1>Widgets</h1><p>This operation lists the widgets visible in the current environment. The service accepts an ordinary read request and returns one documented boolean field named ok. The field is present in every successful response and indicates that the operation completed. No request parameters or authentication are required for this local demonstration. A successful request uses the exact URL shown below. The response table is exhaustive for this operation and its documented example illustrates the complete successful response. This static documentation includes all of the information needed to reproduce the baseline without executing browser scripts. Additional fields are not part of the documented response.</p>',
            )
            .replace('<pre><code>curl', '<pre class="request"><code>curl')
            .replace('<pre><code>{"ok"', '<pre class="response"><code>{"ok"'),
        });
      }
      return { sources, openapiOutput: { enabled: true } };
    },
    verify: (c) => {
      c.assert.equal(
        'perfect supported API validation passes',
        c.artifacts['inventory.json']?.operations?.[0]?.validationResult,
        'pass',
        SOURCE.results,
      );
      c.assert.equal(
        'best readiness is reachable',
        c.artifacts['release-readiness.json']?.outcome,
        'candidate-ready',
        SOURCE.readiness,
      );
    },
  });

for (const variant of ['empty-body', 'declared-root'])
  add({
    id: `IA-063-${variant}`,
    name: `Readiness cause control ${variant}`,
    source: SOURCE.readiness,
    traffic: { docs: 0, api: 1 },
    prepare: async (c) => {
      const operation = manualOperation({
        responseFields:
          variant === 'empty-body'
            ? []
            : [
                { path: '$', type: 'object', required: true },
                { path: 'ok', type: 'boolean', required: true },
              ],
      });
      const manual = await c.write('manual.json', {
        schemaVersion: '1.0.0',
        operations: [operation],
      });
      const postman = await c.write('collection.json', collection());
      if (variant === 'empty-body')
        c.handlers.api = () => ({
          status: 204,
          body: '',
          headers: { 'content-type': 'text/plain' },
        });
      return {
        sources: [
          { id: 'manual', kind: 'manual/contract', location: manual },
          { id: 'postman', kind: 'collection/postman', location: postman },
        ],
      };
    },
    verify: (c) => {
      if (variant === 'declared-root')
        c.assert.equal(
          'best verdict reachable when root is explicitly documented',
          c.artifacts['release-readiness.json']?.outcome,
          'candidate-ready',
          SOURCE.readiness,
        );
      else {
        c.assert.equal(
          'empty response has no unresolved root claim',
          contracts(c, 'resolved')[0]?.unresolvedClaimGroupIds.length,
          0,
          SOURCE.output,
        );
        c.assert.observation(
          'empty documented body still requires response-shape review',
          c.artifacts['release-readiness.json']?.outcome,
          SOURCE.readiness,
        );
      }
    },
  });

add(
  manualCase(
    'IA-062-unused',
    'Readiness exceptions for undiscovered operation remain visibly unused',
    {
      config: {
        readiness: {
          exceptions: [
            {
              operation: 'GET /absent',
              gate: 'response-extraction',
              reason: 'Independent unused exception',
              approvedBy: 'independent-review',
              references: ['independent:approval'],
            },
          ],
        },
      },
      verify: (c) => {
        c.assert.equal(
          'unused exception retained',
          c.artifacts['release-readiness.json']?.unusedExceptions?.length,
          1,
          SOURCE.readiness,
        );
        c.assert.truth(
          'unused exception manifest warning',
          c.artifacts['manifest.json']?.warnings?.some((w) =>
            JSON.stringify(w).toLowerCase().includes('unused'),
          ),
          SOURCE.readiness,
        );
      },
    },
  ),
);

add(
  manualCase(
    'IA-064-repeat',
    'Planning and resolved contracts repeat with explicit volatile reference mapping',
    {
      verify: async (c) => {
        const second = await c.runAgain();
        c.assert.equal(
          'complete repeated planning/resolved contracts',
          canonicalContracts(second.artifacts),
          canonicalContracts(c.artifacts),
          SOURCE.matrix,
        );
        c.assert.observation(
          'exact canonicalization rules',
          determinismExclusions,
          SOURCE.matrix,
        );
      },
    },
  ),
);
