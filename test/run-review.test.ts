import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildRunReview,
  type RunReviewInput,
} from '../src/output/run-review.js';
import { OPERATION_SET_CONFLICT_SCHEMA_VERSION } from '../src/evidence/operation-sets.js';

test('summarizes review blockers and links each operation to its evidence', () => {
  const review = String(
    buildRunReview({
      inventory: {
        schemaVersion: '1.3.0',
        operations: [
          {
            operationId: 'operation:get:/items',
            slug: 'get-items',
            method: 'GET',
            path: '/items',
            contributingSourceIds: ['source:docs'],
            corroboration: 'single-source',
            validationResult: 'fail',
            responseExtractionCompleteness: 'partial',
            findingCount: 1,
            highSeverityFindingCount: 1,
            pendingDecisionCount: 1,
            readiness: 'blocked',
            artifacts: {
              evidenceIndex: 'endpoints/get-items/evidence/index.json',
              openapiInput: 'endpoints/get-items/openapi-input.json',
              report: 'endpoints/get-items/report.json',
              review: 'endpoints/get-items/review.md',
            },
          },
        ],
      },
      readiness: {
        schemaVersion: '1.2.0',
        outcome: 'blocked',
        summary: '0 of 1 operations are candidate-ready.',
        configuration: { gates: [], exceptions: 0 },
        operations: [],
        unusedExceptions: [],
      },
      findings: {
        schemaVersion: '2.0.0',
        findings: [
          {
            id: 'get-items/finding:response',
            reportId: 'finding:response',
            operationId: 'operation:get:/items',
            endpointSlug: 'get-items',
            severity: 'high',
            category: 'response',
            summary: 'Response does not match the contract.',
            evidence: [],
            endpointReport: 'endpoints/get-items/report.json',
          },
        ],
      },
      decisions: {
        schemaVersion: '2.0.0',
        decisions: [
          {
            id: 'get-items/decision:shape',
            reportId: 'decision:shape',
            operationId: 'operation:get:/items',
            endpointSlug: 'get-items',
            status: 'pending',
            question: 'Which response shape is authoritative?',
            endpointReport: 'endpoints/get-items/report.json',
          },
        ],
      },
      crawl: {
        pages: [],
        failures: [{ url: 'https://docs.example.test/missing' }],
        truncated: true,
        mode: 'site-crawl',
        stats: {},
      },
    }),
  );

  assert.match(review, /Release readiness: \*\*blocked\*\*/);
  assert.match(review, /Validation failures: \*\*1\*\*/);
  assert.match(review, /Crawl failures: \*\*1\*\* \(crawl truncated\)/);
  assert.match(review, /Response does not match the contract/);
  assert.match(review, /Which response shape is authoritative/);
  assert.match(review, /response extraction is partial/);
  assert.match(review, /\[open\]\(endpoints\/get-items\/review\.md\)/);
  assert.match(review, /single-source/);
  assert.match(review, /source:docs/);
});

test('lists configured-source operation-set conflicts', () => {
  const review = String(
    buildRunReview({
      inventory: {
        schemaVersion: '1.3.0',
        operations: [
          {
            operationId: 'operation:post:/items',
            slug: 'post-items',
            method: 'POST',
            path: '/items',
            contributingSourceIds: ['collection'],
            corroboration: 'single-source',
            validationResult: 'not-run',
            responseExtractionCompleteness: 'unavailable',
            findingCount: 0,
            highSeverityFindingCount: 0,
            pendingDecisionCount: 0,
            readiness: 'review-required',
            artifacts: {
              evidenceIndex: 'endpoints/post-items/evidence/index.json',
              openapiInput: 'endpoints/post-items/openapi-input.json',
              report: 'endpoints/post-items/report.json',
              review: 'endpoints/post-items/review.md',
            },
          },
        ],
      },
      readiness: {
        schemaVersion: '1.2.0',
        outcome: 'review-required',
        summary: '',
        configuration: { gates: [], exceptions: 0 },
        operations: [],
        unusedExceptions: [],
      },
      findings: { schemaVersion: '2.0.0', findings: [] },
      decisions: { schemaVersion: '2.0.0', decisions: [] },
      crawl: {
        pages: [],
        failures: [],
        truncated: false,
        mode: 'selected-pages',
        stats: {},
      },
      operationSetConflicts: [
        {
          schemaVersion: OPERATION_SET_CONFLICT_SCHEMA_VERSION,
          id: 'operation-set-conflict:post-items',
          operationId: 'operation:post:/items',
          supportingSourceIds: ['collection'],
          missingSourceIds: ['docs'],
          evidenceIds: ['evidence:method', 'evidence:path'],
        },
      ],
    }),
  );

  assert.match(review, /## Operation-set conflicts/);
  assert.match(review, /\| POST \/items \| collection \| docs \|/);
});

test('renders explicit empty states', () => {
  const review = String(
    buildRunReview({
      inventory: { schemaVersion: '1.3.0', operations: [] },
      readiness: {
        schemaVersion: '1.2.0',
        outcome: 'candidate-ready',
        summary: 'Nothing requires review.',
        configuration: { gates: [], exceptions: 0 },
        operations: [],
        unusedExceptions: [],
      },
      findings: { schemaVersion: '2.0.0', findings: [] },
      decisions: { schemaVersion: '2.0.0', decisions: [] },
      crawl: {
        pages: [],
        failures: [],
        truncated: false,
        mode: 'selected-pages',
        stats: {},
      },
    }),
  );

  assert.match(review, /No operations were discovered/);
  assert.match(review, /No high-severity findings/);
  assert.match(review, /No pending decisions/);
  assert.match(review, /No response extraction gaps/);
});

test('lists operations identified without a contract, and omits the section when there are none', () => {
  const input: RunReviewInput = {
    inventory: {
      schemaVersion: '1.3.0',
      operations: [
        {
          operationId: 'operation:post:/orders',
          slug: 'post-orders',
          method: 'POST',
          path: '/orders',
          contributingSourceIds: ['source:collection'],
          corroboration: 'single-source',
          validationResult: 'not-run',
          responseExtractionCompleteness: 'unavailable',
          findingCount: 0,
          highSeverityFindingCount: 0,
          pendingDecisionCount: 1,
          planningBlock: {
            code: 'OPERATION_CONTRACT_UNAVAILABLE',
            reason: 'No source supplied a contract for POST /orders.',
            identifiedBy: ['source:collection', 'source:page'],
          },
          readiness: 'review-required',
          artifacts: {
            evidenceIndex: 'endpoints/post-orders/evidence/index.json',
            openapiInput: 'endpoints/post-orders/openapi-input.json',
            report: 'endpoints/post-orders/report.json',
            review: 'endpoints/post-orders/review.md',
          },
        },
      ],
    },
    readiness: {
      schemaVersion: '1.2.0',
      outcome: 'review-required',
      summary: '0 of 1 operations are candidate-ready.',
      configuration: { gates: [], exceptions: 0 },
      operations: [],
      unusedExceptions: [],
    },
    findings: { schemaVersion: '2.0.0', findings: [] },
    decisions: { schemaVersion: '2.0.0', decisions: [] },
    crawl: {
      pages: [],
      failures: [],
      truncated: false,
      mode: 'selected-pages',
      stats: {},
    },
  };

  const review = String(buildRunReview(input));
  assert.match(review, /## Operations not planned/);
  assert.match(
    review,
    /\| POST \/orders \| OPERATION_CONTRACT_UNAVAILABLE \| source:collection, source:page \| \[open\]\(endpoints\/post-orders\/review\.md\) \|/,
  );

  const withoutBlock = String(
    buildRunReview({
      ...input,
      inventory: {
        ...input.inventory,
        operations: input.inventory.operations.map(
          ({ planningBlock: _planningBlock, ...operation }) => operation,
        ),
      },
    }),
  );
  assert.doesNotMatch(withoutBlock, /Operations not planned/);
});

test('lists per-operation extraction needs as a table linked to each review', () => {
  const base = {
    readiness: {
      schemaVersion: '1.2.0',
      outcome: 'review-required',
      summary: '',
      configuration: { gates: [], exceptions: 0 },
      operations: [],
      unusedExceptions: [],
    },
    findings: { schemaVersion: '2.0.0', findings: [] },
    decisions: { schemaVersion: '2.0.0', decisions: [] },
    crawl: {
      pages: [],
      failures: [],
      truncated: false,
      mode: 'selected-pages',
      stats: {},
    },
  } as unknown as Omit<RunReviewInput, 'inventory' | 'coverage'>;
  const inventory = {
    schemaVersion: '1.2.0',
    operations: [
      {
        operationId: 'operation:get:/geocode/forward',
        slug: 'get-geocode-forward',
        method: 'GET',
        path: '/geocode/forward',
        contributingSourceIds: [],
        corroboration: 'unattributed',
        validationResult: 'not-run',
        responseExtractionCompleteness: 'complete',
        findingCount: 0,
        highSeverityFindingCount: 0,
        pendingDecisionCount: 0,
        readiness: 'review-required',
        artifacts: {
          evidenceIndex: '',
          openapiInput: '',
          report: '',
          review: 'endpoints/get-geocode-forward/review.md',
        },
      },
    ],
  } as unknown as RunReviewInput['inventory'];
  const totals = {
    inputs: 2,
    inputsWithOperations: 2,
    inputsNeedingAttention: 2,
    operations: 3,
    reproducibleBaselines: 1,
    parameters: { complete: 3, partial: 0, unavailable: 0 },
    responses: { complete: 3, partial: 0, unavailable: 0 },
    responseFields: { explicit: 0, structural: 0, unresolved: 0 },
  };
  const operation = (operationId: string, codes: string[]) => ({
    operationId,
    needs: codes.map((code) => ({ code })),
  });
  const lines = buildRunReview({
    ...base,
    inventory,
    coverage: {
      totals,
      operations: [
        operation('operation:get:/geocode/forward', [
          'NO_REPRODUCIBLE_BASELINE',
          'EXTRACTION_WARNINGS',
        ]),
        operation('operation:get:/tile/snapshot', [
          'RESPONSE_SCHEMA_UNAVAILABLE',
        ]),
        operation('operation:get:/complete', []),
      ],
    } as unknown as RunReviewInput['coverage'],
  }).text.split('\n');
  const start = lines.indexOf('- Reproducible baselines: **1 of 3**');
  assert.deepEqual(lines.slice(start + 2, start + 6), [
    '| Endpoint | Needs | Review |',
    '| --- | --- | --- |',
    '| GET /geocode/forward | `NO_REPRODUCIBLE_BASELINE`, `EXTRACTION_WARNINGS` | [open](endpoints/get-geocode-forward/review.md) |',
    '| operation:get:/tile/snapshot | `RESPONSE_SCHEMA_UNAVAILABLE` | — |',
  ]);
  assert.equal(lines[start + 6], '');

  const none = buildRunReview({
    ...base,
    inventory,
    coverage: {
      totals,
      operations: [operation('operation:get:/complete', [])],
    } as unknown as RunReviewInput['coverage'],
  }).text;
  assert.match(none, /_No operation needs extraction configuration\._/);
  assert.doesNotMatch(none, /\| Endpoint \| Needs \| Review \|/);
});

test('the operations table names the readiness gates that block each operation', () => {
  const entry = (method: string, path: string) => ({
    operationId: `operation:${method.toLowerCase()}:${path}`,
    slug: `${method.toLowerCase()}${path.replace(/\//g, '-')}`,
    method,
    path,
    contributingSourceIds: ['source:docs'],
    corroboration: 'single-source' as const,
    validationResult: 'fail' as const,
    responseExtractionCompleteness: 'complete' as const,
    findingCount: 0,
    highSeverityFindingCount: 0,
    pendingDecisionCount: 0,
    readiness: 'blocked' as const,
    artifacts: {
      evidenceIndex: 'e.json',
      openapiInput: 'o.json',
      report: 'r.json',
      review: 'review.md',
    },
  });
  const gate = (
    id: string,
    outcome: 'pass' | 'excepted' | 'review-required' | 'blocked',
  ) => ({ id, outcome, summary: id, references: [] as string[] });
  const readiness: RunReviewInput['readiness'] = {
    schemaVersion: '1.2.0',
    outcome: 'blocked',
    summary: '0 of 2 operations are candidate-ready.',
    configuration: { gates: [], exceptions: 0 },
    operations: [
      {
        operationId: 'operation:get:/items',
        slug: 'get-items',
        outcome: 'blocked',
        gates: [
          gate('source-conflicts', 'review-required'),
          gate('runtime-validation', 'blocked'),
          gate('pending-decisions', 'pass'),
          gate('high-severity-findings', 'excepted'),
        ],
      },
      {
        operationId: 'operation:get:/ready',
        slug: 'get-ready',
        outcome: 'candidate-ready',
        gates: [gate('runtime-validation', 'pass')],
      },
    ],
    unusedExceptions: [],
  };
  const review = String(
    buildRunReview({
      inventory: {
        schemaVersion: '1.3.0',
        operations: [entry('GET', '/items'), entry('GET', '/ready')],
      },
      readiness,
      findings: { schemaVersion: '2.0.0', findings: [] },
      decisions: { schemaVersion: '2.0.0', decisions: [] },
      crawl: {
        pages: [],
        failures: [],
        truncated: false,
        mode: 'site-crawl',
        stats: {},
      },
    }),
  );
  const lines = review.split('\n');
  const header = lines.find((line) => line.startsWith('| Endpoint |')) ?? '';
  const column = header.split(' | ').indexOf('Blocking gates');
  assert.ok(column > 0);
  const cell = (label: string) =>
    lines.find((line) => line.startsWith(`| ${label} |`))?.split(' | ')[column];
  assert.equal(
    cell('GET /items'),
    'runtime-validation (blocked), source-conflicts (review-required)',
  );
  assert.equal(cell('GET /ready'), '—');
  // Every gate named in the column exists in the readiness artifact with that outcome.
  for (const named of cell('GET /items')?.split(', ') ?? []) {
    const [id, outcome] = named.replace(')', '').split(' (');
    assert.ok(
      readiness.operations[0].gates.some(
        (item) => item.id === id && item.outcome === outcome,
      ),
    );
  }
  assert.match(
    review,
    /\[release-readiness\.json\]\(release-readiness\.json\)/,
  );
});
