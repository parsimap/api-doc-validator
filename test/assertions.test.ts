import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateAssertion, evaluateApplicableAssertions } from '../src/assertions.js';

test('evaluates generic field presence/absence over array item paths', () => {
  const json = { items: [{ groups: [{}] }] };
  assert.equal(evaluateAssertion({ operation: 'fieldAbsent', path: 'items[].groups[].details' }, json).result, 'confirmed');
  assert.equal(evaluateAssertion({ operation: 'fieldPresent', path: 'items[].groups' }, json).result, 'confirmed');
});

test('applies assertions only when request parameter condition matches on accepted responses', () => {
  const execution = {
    request: { url: 'https://api.example.test/x?enabled=false' },
    response: { json: { items: [{}] } },
    validation: { acceptance: { result: 'accepted' } },
  };
  const result = evaluateApplicableAssertions([{
    id: 'a', when: { parameter: 'enabled', equals: false }, assert: { operation: 'fieldAbsent', path: 'items[].detail' },
  }], execution);
  assert.equal(result.result, 'confirmed');
  assert.equal(result.assertions.length, 1);
  assert.equal(result.assertions[0].result, 'confirmed');
});

test('skips success-response semantic assertions for rejected requests', () => {
  const execution = {
    request: { url: 'https://api.example.test/x?enabled=true' },
    response: { json: { status: 'UNAUTHORIZED' } },
    validation: { acceptance: { result: 'rejected' } },
  };
  const result = evaluateApplicableAssertions([{
    id: 'a', when: { parameter: 'enabled', equals: true }, assert: { operation: 'fieldPresent', path: 'items' },
  }], execution);
  assert.equal(result.result, 'skipped');
  assert.deepEqual(result.assertions, []);
});

test('fieldPresent stores a compact observation summary instead of the full array', () => {
  const json = { items: Array.from({ length: 16 }, (_, i) => ({ id: i })) };
  const result = evaluateAssertion({ operation: 'fieldPresent', path: 'items' }, json);
  assert.equal(result.result, 'confirmed');
  assert.equal(result.matchCount, 1);
  assert.deepEqual(result.observedTypes, ['array']);
  assert.deepEqual(result.arrayLengths, [16]);
  assert.equal('observed' in result, false);
});

test('resolves primitive values through repeated nested-array segments', () => {
  const result = evaluateAssertion(
    { operation: 'typeEquals', path: 'scores[][]', value: 'integer' },
    { scores: [[0, 4114], [7519, 0]] },
  );
  assert.equal(result.result, 'confirmed');
  assert.equal(result.matchCount, 4);
  assert.deepEqual(result.observedTypes, ['integer']);
});
