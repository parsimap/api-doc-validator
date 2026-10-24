import test from 'node:test';
import assert from 'node:assert/strict';
import { createDefaultProviderRegistry, htmlDocumentationSource } from '../src/sources/default-registry.js';
import { DeterministicHandlerRegistry } from '../src/sources/registry.js';

interface TestHandler {
  name: string;
  canHandle(input: string): boolean | { score: number; reason: string };
}

test('selects an explicitly named handler and records the reason', () => {
  const registry = new DeterministicHandlerRegistry<string, TestHandler>()
    .register({ name: 'fallback', canHandle: () => true }, 'fallback')
    .register({ name: 'custom', canHandle: () => true }, 'registered');
  const selected = registry.select('input', 'fallback', 'adapter');
  assert.equal(selected.handler?.name, 'fallback');
  assert.equal(selected.diagnostic.code, 'HANDLER_SELECTED');
  assert.equal(selected.diagnostic.details?.reason, 'explicit user selection');
});

test('reports equal-precedence handlers as ambiguous instead of selecting by registration order', () => {
  const registry = new DeterministicHandlerRegistry<string, TestHandler>()
    .register({ name: 'first', canHandle: () => ({ score: 1, reason: 'same' }) }, 'registered')
    .register({ name: 'second', canHandle: () => ({ score: 1, reason: 'same' }) }, 'registered');
  const selected = registry.select('input', undefined, 'adapter');
  assert.equal(selected.handler, undefined);
  assert.equal(selected.diagnostic.code, 'AMBIGUOUS_HANDLER');
});

test('wraps the legacy semantic extractor in a versioned provider result', async () => {
  const registry = createDefaultProviderRegistry();
  const page = {
    url: 'https://docs.example.test/items',
    contentType: 'text/html',
    html: `<main><h1>Items</h1><h2>Request</h2>
      <code>GET https://api.example.test/items?limit=2</code>
      <h3>Optional Parameters</h3><ul><li><code>limit</code><code>integer</code></li></ul>
      <h2>Response Structure</h2><ul><li><code>items</code><code>array</code></li></ul>
      <p>This documentation describes the item listing endpoint and its bounded response.</p></main>`,
  };
  const first = await registry.extract(htmlDocumentationSource(page), '2026-10-24T10:00:00.000Z');
  const second = await registry.extract(htmlDocumentationSource(page), '2026-10-24T11:00:00.000Z');

  assert.equal(first.source.schemaVersion, '1.0.0');
  assert.equal(first.source.kind, 'documentation/html');
  assert.equal(first.operationCandidates.length, 1);
  assert.equal(first.operationCandidates[0].contract.endpoint?.path, '/items');
  assert.ok(first.evidence.some((entry) => entry.subject.property === 'method' && entry.value === 'GET'));
  assert.ok(first.diagnostics.filter((entry) => entry.code === 'HANDLER_SELECTED').length === 2);
  assert.equal(first.source.id, second.source.id);
  assert.deepEqual(first.evidence.map((entry) => entry.id), second.evidence.map((entry) => entry.id));
});

test('returns a structured unavailable result when no endpoint can be identified', async () => {
  const result = await createDefaultProviderRegistry().extract(htmlDocumentationSource({
    url: 'https://docs.example.test/about',
    html: '<main><h1>About this API</h1><p>General documentation without an operation.</p></main>',
  }), '2026-10-24T10:00:00.000Z');

  assert.equal(result.completeness, 'unavailable');
  assert.deepEqual(result.operationCandidates, []);
  assert.ok(result.diagnostics.some((entry) => entry.code === 'NO_ENDPOINT_IDENTITY'));
});

test('reports unsupported extraction structures without retaining their payloads', async () => {
  const result = await createDefaultProviderRegistry().extract(htmlDocumentationSource({
    url: 'https://docs.example.test/items',
    contentType: 'text/html',
    html: `<main><h1>Items</h1><p><code>GET /items</code></p>
      <h2>Request example</h2><pre><code>curl --request GET</code></pre>
      <h2>Request parameters</h2><table><tr><th>Argument label</th><th>Data type</th></tr><tr><td>limit</td><td>integer</td></tr></table>
      <h2>Response Structure</h2><p>Fields are described in an unsupported visual diagram.</p>
      <p>This endpoint returns an item collection with optional pagination and filtering controls.</p></main>`,
  }), '2026-10-24T10:00:00.000Z');

  assert.ok(result.diagnostics.some((entry) => entry.code === 'REQUEST_EXAMPLE_UNPARSED'));
  assert.ok(result.diagnostics.some((entry) => entry.code === 'UNSUPPORTED_PARAMETER_TABLE_HEADERS'));
  assert.ok(result.diagnostics.some((entry) => entry.code === 'RESPONSE_HIERARCHY_UNAVAILABLE'));
  assert.ok(!JSON.stringify(result.diagnostics).includes('curl --request GET'));
  assert.ok(!JSON.stringify(result.diagnostics).includes('Argument label'));
});

test('reports multiple endpoint identities instead of silently hiding selection', async () => {
  const result = await createDefaultProviderRegistry().extract(htmlDocumentationSource({
    url: 'https://docs.example.test/operations',
    contentType: 'text/html',
    html: `<main><h1>Operations</h1><p><code>GET /items</code></p>
      <h2>Request examples</h2>
      <pre><code>GET https://api.example.test/items</code></pre>
      <pre><code>POST https://api.example.test/items</code></pre>
      <h2>Response Structure</h2><ul><li><code>items</code><code>array</code></li></ul></main>`,
  }), '2026-10-24T10:00:00.000Z');

  const diagnostic = result.diagnostics.find((entry) => entry.code === 'MULTIPLE_ENDPOINT_CANDIDATES');
  assert.equal(diagnostic?.details?.candidateCount, 2);
  assert.equal(diagnostic?.operationId, 'operation:get:/items');
});

test('extracts explicit operation containers as independent candidates from one source', async () => {
  const result = await createDefaultProviderRegistry().extract(htmlDocumentationSource({
    url: 'https://docs.example.test/items',
    contentType: 'text/html',
    html: `<main><h1>Items API</h1>
      <section data-method="GET" data-path="/items"><h2>List items</h2><h3>Response Structure</h3><ul><li><code>items</code><code>array</code></li></ul></section>
      <section data-method="POST" data-path="/items"><h2>Create item</h2><h3>Required Parameters</h3><ul><li><code>name</code><code>string</code></li></ul></section>
    </main>`,
  }), '2026-10-24T10:00:00.000Z');

  assert.deepEqual(result.operationCandidates.map((candidate) => candidate.id), ['operation:get:/items', 'operation:post:/items']);
  assert.equal(result.diagnostics.find((entry) => entry.code === 'MULTIPLE_ENDPOINT_BLOCKS')?.details?.operationCount, 2);
  assert.equal(new Set(result.operationCandidates.flatMap((candidate) => candidate.sourceEvidenceIds)).size, result.evidence.length);
  for (const candidate of result.operationCandidates) {
    assert.ok(candidate.sourceEvidenceIds.length > 0);
    assert.ok(candidate.sourceEvidenceIds.every((id) => result.evidence.some((item) => item.id === id && item.subject.operationId === candidate.id)));
  }
});
