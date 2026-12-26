import { add, cases, manualCase } from './cases-inputs.mjs';
import { ORIGINS, SOURCE, manualOperation, json } from './harness.mjs';
import { contracts } from './cases-openapi.mjs';
import { normalizedContract, providerCase } from './cases-artifacts.mjs';

for (const [type, value, expected] of [
  ['integer', '۱۲', 12],
  ['integer', '١٢', 12],
  ['number', '۱٫۵', '۱٫۵'],
  ['string', '۱۲', '۱۲'],
  ['boolean', 'false', false],
]) {
  const suffix = `${type}-${value === '۱۲' ? 'persian' : value === '١٢' ? 'arabic' : value === 'false' ? 'false' : 'ambiguous'}`;
  add(
    providerCase(
      `IA-011-all-fields-${suffix}`,
      `Normalize documented scalar fields ${suffix}`,
      {
        contract: normalizedContract({
          parameters: [
            {
              name: 'value',
              location: 'query',
              type,
              example: value,
              default: value,
              allowedValues: [value],
              ...(['integer', 'number'].includes(type)
                ? { min: value, max: value }
                : {}),
            },
          ],
          documentedResponseFields: [
            { name: 'value', path: 'value', type, example: value },
          ],
        }),
        config: { dryRun: true },
        traffic: { api: 0 },
        verify: (c) => {
          const p = contracts(c)[0]?.parameters[0];
          for (const field of ['example', 'default'])
            c.assert.equal(
              `normalized parameter ${field}`,
              p?.[field],
              expected,
              SOURCE.matrix,
            );
          c.assert.equal(
            'normalized enum values',
            p?.enum,
            [expected],
            SOURCE.matrix,
          );
          if (['integer', 'number'].includes(type)) {
            c.assert.equal(
              'normalized minimum',
              p?.minimum,
              expected,
              SOURCE.matrix,
            );
            c.assert.equal(
              'normalized maximum',
              p?.maximum,
              expected,
              SOURCE.matrix,
            );
          }
          c.assert.equal(
            'normalized response example',
            contracts(c)[0]?.response.fields[0]?.example,
            expected,
            SOURCE.matrix,
          );
        },
      },
    ),
  );
}
add(
  manualCase(
    'IA-018-human-values',
    'Resolved human public values outrank documented enum',
    {
      operation: manualOperation({
        parameters: [
          {
            name: 'limit',
            location: 'query',
            type: 'integer',
            enum: [1, 2],
            example: 1,
          },
        ],
      }),
      config: {
        manualOverrides: {
          'GET /widgets': {
            humanDecisions: [
              {
                id: 'reviewed-enum',
                parameter: 'limit',
                status: 'resolved',
                resolution: { publicValues: ['۳'] },
              },
            ],
          },
        },
      },
      verify: (c) => {
        const input = Object.entries(c.artifacts).find(([n]) =>
          n.endsWith('/openapi-input.json'),
        )?.[1];
        c.assert.equal(
          'reviewed values normalized in compact contract',
          input?.parameters.find((p) => p.name === 'limit')?.enum,
          [3],
          SOURCE.output,
        );
      },
    },
  ),
);

for (const [variant, body, state] of [
  // Name-based selection reads only top-level fields; nested ones need `fieldPaths`.
  ['unique-nested', { ok: true, data: { status: 'OK' } }, 'unknown'],
  [
    'top-level',
    { ok: true, status: 'OK', data: { status: 'ERROR' } },
    'accepted',
  ],
  [
    'ambiguous',
    { ok: true, a: { status: 'OK' }, b: { status: 'ERROR' } },
    'unknown',
  ],
  ['missing', { ok: true }, 'unknown'],
])
  add(
    providerCase(
      `IA-043-unresolved-${variant}`,
      `Runtime status resolution ${variant} preserves documented unknown path`,
      {
        contract: normalizedContract({
          documentedResponseFields: [
            { name: 'ok', path: 'ok', type: 'boolean' },
            {
              name: 'status',
              path: null,
              pathConfidence: 'unresolved',
              type: 'string',
            },
          ],
          successCriteria: {
            applicationStatus: {
              path: null,
              name: 'status',
              successValues: ['OK'],
              failureValues: ['ERROR'],
              pathConfidence: 'unresolved',
            },
          },
        }),
        body,
        config: {
          acceptance: {
            classifier: 'application-status',
            applicationStatus: {
              fieldNames: ['status'],
              successValues: ['OK'],
              failureValues: ['ERROR'],
            },
          },
        },
        verify: (c) => {
          c.assert.equal(
            'runtime acceptance resolution',
            c.reports[0]?.executions[0]?.result.acceptance,
            state,
            SOURCE.results,
          );
          c.assert.equal(
            'documented path remains unresolved',
            contracts(c)[0]?.response.fields.find((f) => f.name === 'status')
              ?.path,
            null,
            'docs/how-it-works.md#conservative-hierarchy-resolution',
          );
        },
      },
    ),
  );

for (const kind of ['empty-file', 'empty-operations', 'invalid-operation'])
  add({
    id: `IA-002-manual-${kind}`,
    name: `Invalid manual source ${kind} fails before HTML acquisition`,
    source: SOURCE.config,
    mode: 'stop',
    exit: 1,
    traffic: { docs: 0, api: 0 },
    prepare: async (c) => {
      const text =
        kind === 'empty-file'
          ? ''
          : kind === 'empty-operations'
            ? { schemaVersion: '1.0.0', operations: [] }
            : {
                schemaVersion: '1.0.0',
                operations: [
                  {
                    endpoint: { method: 'GET', path: 'missing-leading-slash' },
                  },
                ],
              };
      const file = await c.write('invalid.json', text);
      return {
        sources: [
          { id: 'docs', kind: 'documentation/html', location: ORIGINS.docs },
          { id: 'bad', kind: 'manual/contract', location: file },
        ],
      };
    },
    verify: (c) =>
      c.assert.truth(
        'invalid manual file path reported',
        c.result.stderr.includes('invalid.json'),
        SOURCE.config,
      ),
  });
for (const flag of ['--docs', '--postman'])
  add({
    id: `IA-003-cli-${flag.slice(2)}`,
    name: `Modern sources conflict with legacy ${flag} CLI`,
    source: SOURCE.config,
    mode: 'stop',
    exit: 1,
    args: [flag, flag === '--docs' ? ORIGINS.docs : 'collection.json'],
    traffic: { docs: 0, api: 0 },
    prepare: async () => ({
      sources: [
        { id: 'docs', kind: 'documentation/html', location: ORIGINS.docs },
      ],
    }),
    verify: (c) =>
      c.assert.truth(
        'migration message names conflicting source modes',
        /sources|legacy|cannot be combined/i.test(c.result.stderr),
        SOURCE.config,
      ),
  });

const full = cases.find((c) => c.id === 'IA-063-all-sources');
for (const variant of [
  'declared-root',
  'no-response-example',
  'declared-root-no-response-example',
])
  add({
    ...full,
    id: `IA-063-full-${variant}`,
    name: `All-source readiness cause isolation ${variant}`,
    prepare: async (c) => {
      const config = await full.prepare(c);
      if (variant.includes('declared-root')) {
        const source = config.sources.find((s) => s.id === 'manual');
        const doc = await json(source.location);
        doc.operations[0].responseFields.unshift({
          path: '$',
          type: 'object',
          required: true,
        });
        await c.write('manual.json', doc);
      }
      if (variant.includes('no-response-example')) {
        const original = c.handlers.docs;
        c.handlers.docs = (...args) => {
          const response = original(...args);
          const marker =
            '<h2>Response example</h2><pre class="response"><code>{"ok":true}</code></pre>';
          if (!response.body.includes(marker))
            throw new Error('Control did not find response example');
          return { ...response, body: response.body.replace(marker, '') };
        };
      }
      return config;
    },
    verify: (c) => {
      if (variant.includes('declared-root'))
        c.assert.equal(
          'root claim no longer unresolved',
          contracts(c, 'resolved')[0]?.unresolvedClaimGroupIds.length,
          0,
          SOURCE.output,
        );
      c.assert.observation(
        'isolated readiness and decisions',
        {
          readiness: c.artifacts['release-readiness.json']?.outcome,
          decisions: c.reports[0]?.decisions,
        },
        SOURCE.readiness,
      );
    },
  });

for (const sample of [false, true])
  add({
    id: `IA-063-sample-${sample ? 'present' : 'absent'}`,
    name: 'Documented JSON example does not demote a complete explicit response schema',
    source: SOURCE.readiness,
    traffic: { docs: 0, api: 1 },
    prepare: async (c) => {
      const operation = manualOperation({
        responseFields: [
          { path: '$', type: 'object', required: true },
          { path: 'ok', type: 'boolean', required: true },
        ],
        ...(sample ? { responseExamples: [{ ok: true }] } : {}),
      });
      const manual = await c.write('manual.json', {
        schemaVersion: '1.0.0',
        operations: [operation],
      });
      const postman = await c.write('postman.json', {
        info: {
          name: 'Widgets',
          schema:
            'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
        },
        item: [
          {
            name: 'Widgets',
            request: { method: 'GET', url: `${ORIGINS.api}/widgets` },
          },
        ],
      });
      return {
        sources: [
          { id: 'manual', kind: 'manual/contract', location: manual },
          { id: 'postman', kind: 'collection/postman', location: postman },
        ],
      };
    },
    verify: (c) => {
      c.assert.equal(
        'explicit complete response status retained',
        contracts(c)[0]?.completeness.responses.status,
        'complete',
        SOURCE.matrix,
      );
      c.assert.equal(
        'complete agreeing source becomes candidate ready',
        c.artifacts['release-readiness.json']?.outcome,
        'candidate-ready',
        SOURCE.readiness,
      );
    },
  });
for (const sample of [false, true])
  add(
    manualCase(
      `IA-047-example-${sample ? 'present' : 'absent'}`,
      'Response example cannot suppress checks against an exhaustive field schema',
      {
        operation: manualOperation(
          sample ? { responseExamples: [{ ok: true }] } : {},
        ),
        setup: (c) => {
          c.handlers.api = () => ({ body: { ok: true, extra: 1 } });
        },
        verify: (c) =>
          c.assert.truth(
            'undocumented extra field is still reported for complete schema',
            c.artifacts['findings.json']?.findings.some(
              (f) =>
                f.category === 'undocumented-output' &&
                f.details?.path === 'extra',
            ),
            'docs/how-it-works.md#conservative-documentation-completeness',
          ),
      },
    ),
  );
