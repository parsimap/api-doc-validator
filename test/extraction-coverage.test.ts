import test from 'node:test';
import assert from 'node:assert/strict';
import { buildExtractionCoverage } from '../src/output/extraction-coverage.js';
import { EXTRACTION_COVERAGE_SCHEMA_PATH } from '../src/output/artifact-schemas.js';
import { validateArtifact } from '../src/output/artifact-validation.js';
import { semanticHtmlAdapter } from '../src/sources/documentation-adapters/semantic-html.js';

const context = {
  capturedAt: '2026-01-01T00:00:00.000Z',
  provider: { name: 'html-documentation', version: '1.0.0' },
};

test('extraction coverage reports concrete dimensions and actionable needs without a score', async () => {
  const complete = await semanticHtmlAdapter.extract(
    {
      url: 'https://docs.example.test/items',
      html: `<main><h1>Items</h1><h2>Request</h2><ul><li><code>limit</code><code>integer</code></li></ul>
      <pre>GET https://api.example.test/items?limit=1</pre>
      <h2>Response structure</h2><ul><li><code>id</code><code>integer</code></li></ul></main>`,
    },
    context,
  );
  const sparse = await semanticHtmlAdapter.extract(
    {
      url: 'https://docs.example.test/thing',
      html: '<main><h1>Thing</h1><p>Use <code>GET /thing/{id}</code> to fetch.</p><table><tr><th>Field</th></tr><tr><td>id</td></tr></table></main>',
    },
    context,
  );
  const unrecognized = await semanticHtmlAdapter.extract(
    {
      url: 'https://docs.example.test/about',
      html: '<main><h1>About</h1><p>Hello</p></main>',
    },
    context,
  );

  const coverage = buildExtractionCoverage({
    sources: [
      {
        id: 'docs',
        kind: 'documentation/html',
        provider: 'html-documentation',
        profiles: ['generic'],
      },
    ],
    results: [complete, sparse, unrecognized].map((result) => ({
      configuredSourceId: 'docs',
      result,
    })),
    operations: [
      {
        operationId: complete.operationCandidates[0].id,
        slug: 'get-items',
        contract: complete.operationCandidates[0].contract,
        executions: [],
      },
      {
        operationId: 'operation:get:/thing/{id}',
        slug: 'get-thing-id',
        contract: {
          endpoint: { method: 'GET', path: '/thing/{id}' },
          parameters: [],
          sourceCompleteness: {
            parameters: { status: 'unavailable' },
            responses: { status: 'unavailable' },
          },
        },
        executions: [],
      },
    ],
  });

  assert.deepEqual(
    validateArtifact(EXTRACTION_COVERAGE_SCHEMA_PATH, coverage),
    [],
  );
  assert.equal('score' in coverage.totals, false);
  assert.deepEqual(coverage.totals.parameters, {
    complete: 1,
    partial: 0,
    unavailable: 1,
  });
  assert.deepEqual(coverage.totals.responses, {
    complete: 1,
    partial: 0,
    unavailable: 1,
  });
  assert.equal(coverage.totals.inputs, 3);
  assert.deepEqual(coverage.operations[0].sourceIds, ['docs']);
  assert.ok(
    coverage.operations[0].unsupportedStructures.includes(
      'STATIC_HTML_LIKELY_INCOMPLETE',
    ),
  );
  assert.deepEqual(
    coverage.operations[0].needs.map((need) => need.code),
    ['NO_REPRODUCIBLE_BASELINE', 'EXTRACTION_WARNINGS'],
  );
  assert.deepEqual(
    coverage.operations[1].needs.map((need) => need.code),
    [
      'PARAMETERS_UNAVAILABLE',
      'RESPONSE_SCHEMA_UNAVAILABLE',
      'NO_REPRODUCIBLE_BASELINE',
      'EXTRACTION_WARNINGS',
    ],
  );
  const about = coverage.inputsNeedingAttention.find(
    (input) => input.locator === 'https://docs.example.test/about',
  );
  assert.ok(about?.diagnostics.includes('NO_ENDPOINT_IDENTITY'));
  assert.ok((about?.suggestions.length ?? 0) > 0);
  assert.equal(coverage.sources[0].inputs, 3);
  assert.ok((coverage.sources[0].diagnostics.NO_ENDPOINT_IDENTITY ?? 0) >= 1);
});
