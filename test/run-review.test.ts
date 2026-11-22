import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildRunReview,
  type RunReviewInput,
} from '../src/output/run-review.js';

test('summarizes review blockers and links each operation to its evidence', () => {
  const review = String(
    buildRunReview({
      inventory: {
        schemaVersion: '1.1.0',
        operations: [
          {
            operationId: 'operation:get:/items',
            slug: 'get-items',
            method: 'GET',
            path: '/items',
            contributingSourceIds: ['source:docs'],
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
});

test('renders explicit empty states', () => {
  const review = String(
    buildRunReview({
      inventory: { schemaVersion: '1.1.0', operations: [] },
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
      schemaVersion: '1.1.0',
      operations: [
        {
          operationId: 'operation:post:/orders',
          slug: 'post-orders',
          method: 'POST',
          path: '/orders',
          contributingSourceIds: ['source:collection'],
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
  assert.match(review, /## Operations without a contract/);
  assert.match(
    review,
    /\| POST \/orders \| source:collection, source:page \| \[open\]\(endpoints\/post-orders\/review\.md\) \|/,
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
  assert.doesNotMatch(withoutBlock, /Operations without a contract/);
});
