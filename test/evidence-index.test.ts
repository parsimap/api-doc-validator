import test from 'node:test';
import assert from 'node:assert/strict';
import { buildEvidenceIndex } from '../src/output/evidence-index.js';

test('indexes execution outcomes without copying requests or response payloads', () => {
  const index = buildEvidenceIndex([
    {
      id: 'documented-example-1',
      rule: 'documented-example',
      request: {
        url: 'https://api.example.test/items?key=secret',
        headers: { authorization: 'secret' },
      },
      attempts: [{ latencyMs: 12.5 }],
      response: {
        status: 200,
        json: { secret: 'payload' },
        bodyText: '{"secret":"payload"}',
      },
      validation: { result: 'pass', acceptance: { result: 'accepted' } },
    },
  ]);

  assert.deepEqual(index.executions[0], {
    executionId: 'documented-example-1',
    probeFamily: 'documented-example',
    result: 'pass',
    httpStatus: 200,
    acceptance: 'accepted',
    latencyMs: 12.5,
    payloadKind: 'json',
    observations: { structuralComparison: false, semanticAssertionResults: [] },
    artifact: 'evidence/documented-example-1.json',
  });
  assert.ok(!JSON.stringify(index).includes('secret'));
  assert.ok(!JSON.stringify(index).includes('{\"secret\":\"payload\"}'));
});

test('classifies unavailable, empty, text, and binary evidence payloads', () => {
  const index = buildEvidenceIndex([
    { id: 'skipped', response: { skipped: true } },
    { id: 'empty', response: { status: 204, bodyBytes: 0 } },
    {
      id: 'text',
      response: { status: 200, contentType: 'text/plain', bodyText: 'ok' },
    },
    {
      id: 'binary',
      response: {
        status: 200,
        contentType: 'image/png',
        bodyBytes: 12,
        bodyText: 'bytes',
      },
    },
  ]);
  assert.deepEqual(
    index.executions.map((entry) => entry.payloadKind),
    ['unavailable', 'empty', 'text', 'binary'],
  );
});

test('keeps an execution named index from overwriting the catalog', () => {
  const index = buildEvidenceIndex([
    { id: 'index', response: { status: 204, bodyBytes: 0 } },
  ]);
  assert.equal(index.executions[0].artifact, 'evidence/execution-index.json');
});
