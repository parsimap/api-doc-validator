import test from 'node:test';
import assert from 'node:assert/strict';
import {
  reviewMarkdown,
  type ReviewOpenApiInput,
  type ReviewReport,
} from '../src/report.js';

const lineSet = (markdown: string) => new Set(markdown.split('\n'));

test('an empty review states that each section has nothing to show', () => {
  assert.equal(
    reviewMarkdown({}, {}),
    [
      '# ',
      '',
      '- Documentation: undefined',
      '- Endpoint: `? ?`',
      '- Validation: **not-run** (no request was executed)',
      '- Release readiness: evaluated for the whole run; see this operation in [run-review.md](../../run-review.md) and its gates in [release-readiness.json](../../release-readiness.json).',
      '- Pending decisions: **0** (questions for a human reviewer; independent of validation failures and source conflicts)',
      '- Response extraction completeness: **unknown**',
      '',
      '## Contract',
      '',
      '_No parameters were parsed._',
      '',
      '## Documented response fields',
      '',
      '_No documented response field structure was parsed._',
      '',
      '## Response variants',
      '',
      '_No runtime response variants were observed._',
      '',
      '## Response observations',
      '',
      '_No response-schema deviations were observed._',
      '',
      '## Execution summary',
      '',
      '_No runtime requests executed._',
      '',
      '## Important verified semantics',
      '',
      '_No documented behavior was verified._',
      '',
      '## Structural observations',
      '',
      '_No accepted baseline/probe pair was available._',
      '',
      '## Findings',
      '',
      '_No evidence-backed contradictions detected by the implemented checks._',
      '',
      '## Source conflicts',
      '',
      '_No source conflicts detected._',
      '',
      '## Human decisions',
      '',
      '_No human decisions required._',
      '',
      '## Evidence retrieval',
      '',
      'Raw request/response evidence is stored under `evidence/`, indexed in [evidence/index.json](evidence/index.json), and should be loaded only when a specific claim or finding needs inspection.',
      '',
    ].join('\n'),
  );
});

test('parameter, field, and execution tables fill missing cells with placeholders', () => {
  const input: ReviewOpenApiInput = {
    operation: { service: 'Acme', method: 'GET', path: '/items' },
    parameters: [
      { name: 'bare' },
      {
        name: 'full',
        in: 'query',
        required: true,
        type: 'string',
        default: { page: 1 },
        enum: ['a', 'b'],
        description: 'Full',
      },
      { name: 'nullable', required: false, default: null },
    ],
    responseSchema: {
      fields: [
        { name: 'fallback' },
        {
          path: 'items[].id',
          name: 'id',
          type: 'integer',
          itemsType: 'none',
          presence: 'always',
          conditionRef: 'c1',
          pathConfidence: 'explicit',
          description: 'ID',
        },
      ],
    },
  };
  const report: ReviewReport = {
    documentationUrl: 'https://docs.example.test',
    sourceCompleteness: {
      responses: { status: 'complete' },
    } as ReviewReport['sourceCompleteness'],
    executions: [
      { id: 'e1', rule: 'r1', result: {} },
      {
        id: 'e2',
        rule: 'r2',
        result: {
          httpStatus: 200,
          acceptance: 'accepted',
          applicationStatus: 'OK',
          expectation: 'confirmed',
          overall: 'pass',
        },
        evidenceRef: 'evidence/e2.json',
      },
    ],
  };
  const lines = lineSet(reviewMarkdown(input, report));
  for (const expected of [
    '# Acme',
    '- Endpoint: `GET /items`',
    '- Response extraction completeness: **complete**',
    '| bare |  | ? |  |  |  |  |',
    '| full | query | true | string | {"page":1} | a, b | Full |',
    '| nullable |  | false |  |  |  |  |',
    '| fallback |  |  |  |  |  |  |',
    '| items[].id | integer | none | always | c1 | explicit | ID |',
    '| e1 | r1 | 0 |  |  |  |  |  |',
    '| e2 | r2 | 200 | accepted | OK | confirmed | pass | [evidence/e2.json](evidence/e2.json) |',
  ])
    assert.ok(lines.has(expected), `missing line: ${expected}`);
});

test('binary responses name their media type and format, with fallbacks', () => {
  const binary = (
    body: NonNullable<ReviewOpenApiInput['responseSchema']>['body'],
  ) =>
    reviewMarkdown({ responseSchema: { body } }, {})
      .split('\n')
      .find((line) => line.startsWith('Binary response:'));
  assert.equal(
    binary({ mediaTypes: ['image/png', 'image/jpeg'], format: 'binary' }),
    'Binary response: `image/png, image/jpeg` (binary).',
  );
  assert.equal(
    binary({ type: 'string', kind: 'file' }),
    'Binary response: `string` (file).',
  );
  assert.equal(binary({}), 'Binary response: `binary` (binary).');
});

test('response variants and observations summarize what was seen', () => {
  const lines = lineSet(
    reviewMarkdown(
      {
        responseVariants: {
          empty: {},
          listed: {
            httpStatuses: [200, 201],
            applicationStatus: ['OK'],
            fields: [{}, {}],
          },
          observed: {
            httpStatus: 400,
            observedStatuses: ['ERR', 7],
            schemaRef: '#/components/schemas/Error',
            observedSchema: { fields: [{}] },
            evidence: ['e1', 'e2'],
          },
          summarized: { observedSchema: { fields: [{}, {}, {}] } },
        },
        responseObservations: {
          typeConflicts: [{}],
          undocumentedFields: [{}, {}],
          unobservedDocumentedFields: [{}, {}, {}],
          conditionalFields: [{}],
        },
      },
      {},
    ),
  );
  for (const expected of [
    '| empty |  |  | 0 summarized field(s) |  |',
    '| listed | 200, 201 | OK | 2 summarized field(s) |  |',
    '| observed | 400 | ERR, 7 | #/components/schemas/Error | e1, e2 |',
    '| summarized |  |  | 3 summarized field(s) |  |',
    '- 1 type conflict(s); 2 stable undocumented field(s); 3 unobserved documented field(s); 1 conditional field root(s).',
  ])
    assert.ok(lines.has(expected), `missing line: ${expected}`);
  assert.ok(
    lineSet(reviewMarkdown({ responseObservations: {} }, {})).has(
      '_No response-schema deviations were observed._',
    ),
  );
});

test('verified behavior, structural changes, findings, conflicts, and decisions are listed', () => {
  const markdown = reviewMarkdown(
    {
      conditionalBehavior: [
        { verification: 'unverified', when: { mode: 'x' } },
        {
          verification: 'confirmed',
          when: { mode: 'y' },
          effect: { 'items.length': 0 },
          evidence: ['e1'],
        },
      ],
      verifiedBehavior: [
        { result: 'confirmed', claim: 'Sorted', evidence: ['e2', 'e3'] },
      ],
      findings: [
        { severity: 'high', category: 'limits', summary: 'Too big.' },
        {
          severity: 'info',
          category: 'enum',
          summary: 'Extra.',
          evidence: ['e4'],
        },
      ],
      sourceConflicts: [
        { id: 'docs-only', summary: 'Docs.', documentation: ['a'] },
        { parameter: 'mode', summary: 'Postman.', postman: ['b'] },
        { id: 'plain', summary: 'Plain.' },
      ],
      decisions: [
        { id: 'd1', status: 'pending', question: 'Which?' },
        {
          id: 'd2',
          status: 'resolved',
          question: 'What?',
          resolution: { value: 1 },
        },
      ] as ReviewOpenApiInput['decisions'],
    },
    {
      executions: [
        {
          id: 'p1',
          result: {},
          evidenceRef: 'evidence/p1.json',
          structuralChanges: {
            sameStructure: false,
            removedSubtrees: ['a'],
            addedSubtrees: ['b', 'c'],
            arrayLengthChanges: [{}],
            changedValues: [{}, {}],
          },
        },
        {
          id: 'p2',
          result: {},
          evidenceRef: 'evidence/p2.json',
          structuralChanges: { sameStructure: true },
        },
      ],
    },
  );
  const lines = lineSet(markdown);
  for (const expected of [
    '- Pending decisions: **1** (questions for a human reviewer; independent of validation failures and source conflicts)',
    '- **unverified**: when `{"mode":"x"}`, `assertion undefined` (not tested)',
    '- **confirmed**: when `{"mode":"y"}`, `items.length 0` (`e1`)',
    '- **confirmed**: Sorted (`e2`, `e3`)',
    '- **p1**: structure changed; removed: a; added: b, c; 1 array-cardinality change(s); 2 scalar path change(s). Details: [evidence/p1.json](evidence/p1.json)',
    '- **p2**: structure unchanged. Details: [evidence/p2.json](evidence/p2.json)',
    '- **[HIGH] limits:** Too big. Evidence: none',
    '- **[INFO] enum:** Extra. Evidence: `e4`',
    '- **docs-only:** Docs.',
    '  - Documentation: `["a"]`',
    '  - Postman: `[]`',
    '- **mode:** Postman.',
    '  - Documentation: `[]`',
    '  - Postman: `["b"]`',
    '- **plain:** Plain.',
    '- **pending — d1:** Which?',
    '- **resolved — d2:** What?',
    '  - Resolution: `{"value":1}`',
  ])
    assert.ok(lines.has(expected), `missing line: ${expected}`);
  // A conflict without values from either source gets no value lines.
  const plainIndex = markdown.split('\n').indexOf('- **plain:** Plain.');
  assert.equal(markdown.split('\n')[plainIndex + 1], '');

  const verifiedOnly = lineSet(
    reviewMarkdown(
      {
        verifiedBehavior: [
          { result: 'contradicted', claim: 'Paged', evidence: ['e9'] },
        ],
      },
      {},
    ),
  );
  assert.ok(verifiedOnly.has('- **contradicted**: Paged (`e9`)'));
});

test('a source conflict lists the values that differ and links to report.json', () => {
  const lines = reviewMarkdown(
    {
      sourceConflicts: [
        {
          id: 'postman-parameter-difference',
          summary:
            'Documentation and matching Postman requests expose different query-parameter sets.',
          onlyInDocumentation: ['request_id'],
          onlyInPostman: [],
        },
        {
          parameter: 'mode',
          summary: 'Postman uses values the documentation does not list.',
          documentation: ['a'],
          postman: ['a', 'b'],
          postmanOnly: ['b', 2],
        },
      ],
    },
    {},
  ).split('\n');
  const start = lines.indexOf('## Source conflicts');
  assert.deepEqual(lines.slice(start + 2, start + 12), [
    '- **postman-parameter-difference:** Documentation and matching Postman requests expose different query-parameter sets.',
    '  - Only in documentation: `request_id`',
    '- **mode:** Postman uses values the documentation does not list.',
    '  - Documentation: `["a"]`',
    '  - Postman: `["a","b"]`',
    '  - Values only in Postman: `b`, `2`',
    '',
    'The Postman differences above are also recorded in `sourceConflicts` and `postman.parameterDifferences` of [report.json](report.json).',
    '',
    '## Human decisions',
  ]);
});

test('a source conflict keeps falsy values and cannot break out of its code spans', () => {
  const lines = reviewMarkdown(
    {
      sourceConflicts: [
        {
          parameter: 'flag',
          summary: 'Sources disagree.',
          documentation: false,
          postman: 0,
          postmanOnly: ['', 'a`b', '`x`', 'line1\n## injected'],
        },
      ],
    },
    {},
  ).split('\n');
  const start = lines.indexOf('## Source conflicts');
  assert.deepEqual(lines.slice(start + 2, start + 6), [
    '- **flag:** Sources disagree.',
    '  - Documentation: `false`',
    '  - Postman: `0`',
    '  - Values only in Postman: `""`, ``a`b``, `` `x` ``, `line1 ## injected`',
  ]);
  assert.ok(!lines.includes('## injected'));
});

test('the review header shows the validation result and the executions that decide it', () => {
  const failing = (id: string) => ({
    id,
    result: {
      httpStatus: 200,
      acceptance: 'accepted',
      expectedAcceptance: 'rejected',
      applicationStatus: 'OK',
      overall: 'fail',
      reason: 'Expected rejection.',
    },
    evidenceRef: `evidence/executions/${id}.json`,
  });
  const report: ReviewReport = {
    executions: [
      { id: 'baseline', result: { httpStatus: 200, overall: 'pass' } },
      failing('invalid-enum-search-precision-sentinel'),
    ],
  };
  const lines = reviewMarkdown({}, report).split('\n');
  const header = lines.slice(lines.indexOf('- Endpoint: `? ?`') + 1);
  assert.deepEqual(header.slice(0, 2), [
    '- Validation: **fail** (at least one execution contradicted the documented behavior)',
    '  - `invalid-enum-search-precision-sentinel`: expected `rejected`, observed `accepted` (HTTP 200, application status `OK`). Expected rejection. Evidence: [evidence/executions/invalid-enum-search-precision-sentinel.json](evidence/executions/invalid-enum-search-precision-sentinel.json)',
  ]);
  assert.match(
    header[2],
    /^- Release readiness: .*\(\.\.\/\.\.\/run-review\.md\)/,
  );

  const many = reviewMarkdown(
    {},
    { executions: ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map(failing) },
  ).split('\n');
  assert.equal(many.filter((line) => line.startsWith('  - `')).length, 5);
  assert.ok(many.includes('  - 2 more in the execution summary below.'));
});

test('runtime text in the review header cannot break code spans or start new blocks', () => {
  const markdown = reviewMarkdown(
    {},
    {
      executions: [
        {
          id: 'probe`x',
          result: {
            httpStatus: 200,
            acceptance: 'accepted',
            expectedAcceptance: 'rejected',
            applicationStatus: '`status',
            overall: 'fail',
            reason: 'First line.\n## injected\r\n- item',
          },
          evidenceRef: 'evidence/executions/probe.json',
        },
      ],
    },
  );
  const lines = markdown.split('\n');
  assert.ok(!lines.includes('## injected'));
  assert.ok(!lines.some((line) => line.startsWith('- item')));
  const deciding = lines.find((line) => line.startsWith('  - '));
  assert.equal(
    deciding,
    '  - ``probe`x``: expected `rejected`, observed `accepted` (HTTP 200, application status `` `status ``). First line. ## injected - item Evidence: [evidence/executions/probe.json](evidence/executions/probe.json)',
  );
});
