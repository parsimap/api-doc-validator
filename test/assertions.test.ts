import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateAssertion,
  evaluateApplicableAssertions,
} from '../src/assertions.js';
import type { Execution, JsonValue } from '../src/types.js';

test('evaluates generic field presence/absence over array item paths', () => {
  const json = { items: [{ groups: [{}] }] };
  assert.equal(
    evaluateAssertion(
      { operation: 'fieldAbsent', path: 'items[].groups[].details' },
      json,
    ).result,
    'confirmed',
  );
  assert.equal(
    evaluateAssertion(
      { operation: 'fieldPresent', path: 'items[].groups' },
      json,
    ).result,
    'confirmed',
  );
});

test('applies assertions only when request parameter condition matches on accepted responses', () => {
  const execution = {
    request: { url: 'https://api.example.test/x?enabled=false' },
    response: { json: { items: [{}] } },
    validation: { acceptance: { result: 'accepted' } },
  };
  const result = evaluateApplicableAssertions(
    [
      {
        id: 'a',
        when: { parameter: 'enabled', equals: false },
        assert: { operation: 'fieldAbsent', path: 'items[].detail' },
      },
    ],
    execution,
  );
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
  const result = evaluateApplicableAssertions(
    [
      {
        id: 'a',
        when: { parameter: 'enabled', equals: true },
        assert: { operation: 'fieldPresent', path: 'items' },
      },
    ],
    execution,
  );
  assert.equal(result.result, 'skipped');
  assert.deepEqual(result.assertions, []);
});

test('fieldPresent stores a compact observation summary instead of the full array', () => {
  const json = { items: Array.from({ length: 16 }, (_, i) => ({ id: i })) };
  const result = evaluateAssertion(
    { operation: 'fieldPresent', path: 'items' },
    json,
  );
  assert.equal(result.result, 'confirmed');
  assert.equal(result.matchCount, 1);
  assert.deepEqual(result.observedTypes, ['array']);
  assert.deepEqual(result.arrayLengths, [16]);
  assert.equal('observed' in result, false);
});

test('resolves primitive values through repeated nested-array segments', () => {
  const result = evaluateAssertion(
    { operation: 'typeEquals', path: 'scores[][]', value: 'integer' },
    {
      scores: [
        [0, 4114],
        [7519, 0],
      ],
    },
  );
  assert.equal(result.result, 'confirmed');
  assert.equal(result.matchCount, 4);
  assert.deepEqual(result.observedTypes, ['integer']);
});

test('every semantic assertion operation has confirmed and contradicted behavior', () => {
  const cases = [
    {
      operation: 'fieldAbsent',
      path: 'missing',
      confirmed: {},
      contradicted: { missing: 1 },
    },
    {
      operation: 'fieldPresent',
      path: 'value',
      confirmed: { value: 1 },
      contradicted: {},
    },
    {
      operation: 'equals',
      path: 'value',
      value: 2,
      confirmed: { value: 2 },
      contradicted: { value: '2' },
    },
    {
      operation: 'notEquals',
      path: 'value',
      value: 2,
      confirmed: { value: 3 },
      contradicted: { value: 2 },
    },
    {
      operation: 'typeEquals',
      path: 'value',
      value: 'integer',
      confirmed: { value: 2 },
      contradicted: { value: 2.5 },
    },
    {
      operation: 'valueIn',
      path: 'value',
      value: ['a', 'b'],
      confirmed: { value: 'b' },
      contradicted: { value: 'c' },
    },
    {
      operation: 'valueNotIn',
      path: 'value',
      value: ['a', 'b'],
      confirmed: { value: 'c' },
      contradicted: { value: 'a' },
    },
    {
      operation: 'arrayLengthEquals',
      path: 'value',
      value: 2,
      confirmed: { value: [1, 2] },
      contradicted: { value: [1] },
    },
    {
      operation: 'arrayMinLength',
      path: 'value',
      value: 2,
      confirmed: { value: [1, 2] },
      contradicted: { value: [1] },
    },
    {
      operation: 'arrayMaxLength',
      path: 'value',
      value: 2,
      confirmed: { value: [1, 2] },
      contradicted: { value: [1, 2, 3] },
    },
  ];
  for (const entry of cases) {
    const assertion = {
      operation: entry.operation,
      path: entry.path,
      value: entry.value,
    };
    assert.equal(
      evaluateAssertion(assertion, entry.confirmed).result,
      'confirmed',
      `${entry.operation} positive`,
    );
    assert.equal(
      evaluateAssertion(assertion, entry.contradicted).result,
      'contradicted',
      `${entry.operation} negative`,
    );
  }
  assert.equal(
    evaluateAssertion(
      { operation: 'futureOperation', path: 'value' },
      { value: 1 },
    ).result,
    'unsupported',
  );
});

test('assertion operations handle missing paths, wrong types, nested arrays, mixed values, and root evaluation', () => {
  for (const operation of [
    'equals',
    'notEquals',
    'typeEquals',
    'valueIn',
    'valueNotIn',
    'arrayLengthEquals',
    'arrayMinLength',
    'arrayMaxLength',
  ]) {
    assert.equal(
      evaluateAssertion({ operation, path: 'missing', value: 1 }, {}).result,
      'contradicted',
      `${operation} missing path`,
    );
  }
  for (const operation of [
    'arrayLengthEquals',
    'arrayMinLength',
    'arrayMaxLength',
  ]) {
    assert.equal(
      evaluateAssertion(
        { operation, path: 'value', value: 1 },
        { value: 'not-an-array' },
      ).result,
      'contradicted',
      `${operation} wrong type`,
    );
  }
  assert.equal(
    evaluateAssertion(
      { operation: 'equals', path: 'items[].values[]', value: 7 },
      { items: [{ values: [7, 7] }, { values: [7] }] },
    ).result,
    'confirmed',
  );
  assert.equal(
    evaluateAssertion(
      { operation: 'equals', path: 'items[].values[]', value: 7 },
      { items: [{ values: [7, 8] }] },
    ).result,
    'contradicted',
  );
  assert.equal(
    evaluateAssertion(
      { operation: 'typeEquals', path: '$', value: 'object' },
      { value: 1 },
    ).result,
    'confirmed',
  );
  assert.equal(
    evaluateAssertion(
      { operation: 'arrayLengthEquals', path: '$', value: 2 },
      [1, 2],
    ).result,
    'confirmed',
  );
});

test('observation summaries bound distinct primitive values', () => {
  const result = evaluateAssertion(
    { operation: 'valueIn', path: 'values[]', value: [0, 1, 2, 3, 4, 5, 6] },
    { values: [0, 1, 2, 3, 4, 5, 6] },
  );
  assert.equal(result.result, 'confirmed');
  assert.equal(result.matchCount, 7);
  assert.deepEqual(result.observedValues, [0, 1, 2, 3, 4]);
});

test('conditions support typed equals and notEquals but do not match missing or invalid request URLs', () => {
  const assertions = [
    {
      id: 'boolean',
      when: { parameter: 'enabled', equals: false },
      assert: { operation: 'fieldPresent', path: 'ok' },
    },
    {
      id: 'number',
      when: { parameter: 'limit', equals: 10 },
      assert: { operation: 'fieldPresent', path: 'ok' },
    },
    {
      id: 'string',
      when: { parameter: 'mode', notEquals: 'slow' },
      assert: { operation: 'fieldPresent', path: 'ok' },
    },
  ];
  const accepted = (url: string) => ({
    request: { url },
    response: { json: { ok: true } },
    validation: { acceptance: { result: 'accepted' } },
  });
  const matching = evaluateApplicableAssertions(
    assertions,
    accepted('https://api.example.test/x?enabled=false&limit=10&mode=fast'),
  );
  assert.equal(matching.result, 'confirmed');
  assert.deepEqual(
    matching.assertions.map((item) => (item as { id?: string }).id),
    ['boolean', 'number', 'string'],
  );
  assert.equal(
    evaluateApplicableAssertions(
      [assertions[2]],
      accepted('https://api.example.test/x'),
    ).result,
    'not-tested',
  );
  assert.equal(
    evaluateApplicableAssertions([assertions[2]], accepted('not a URL')).result,
    'not-tested',
  );
});

test('semantic assertion summaries cover confirmed, contradicted, partial, not-tested, and skipped', () => {
  const execution = (
    acceptance: string | undefined,
    json: JsonValue = { value: 1 },
  ): Execution => ({
    request: { url: 'https://api.example.test/x' },
    response: { json },
    validation: { acceptance: { result: acceptance } },
  });
  const confirmed = {
    id: 'confirmed',
    assert: { operation: 'equals', path: 'value', value: 1 },
  };
  const contradicted = {
    id: 'contradicted',
    assert: { operation: 'equals', path: 'value', value: 2 },
  };
  const unsupported = {
    id: 'unsupported',
    assert: { operation: 'futureOperation', path: 'value' },
  };

  assert.equal(
    evaluateApplicableAssertions([confirmed], execution('accepted')).result,
    'confirmed',
  );
  assert.equal(
    evaluateApplicableAssertions([contradicted], execution('accepted')).result,
    'contradicted',
  );
  assert.equal(
    evaluateApplicableAssertions(
      [confirmed, unsupported],
      execution('accepted'),
    ).result,
    'partial',
  );
  assert.equal(
    evaluateApplicableAssertions([], execution('accepted')).result,
    'not-tested',
  );
  for (const acceptance of ['rejected', 'unknown', undefined]) {
    assert.equal(
      evaluateApplicableAssertions([confirmed], execution(acceptance)).result,
      'skipped',
    );
  }
  const noJson: Execution = {
    request: { url: 'https://api.example.test/x' },
    response: {},
    validation: { acceptance: { result: 'accepted' } },
  };
  assert.equal(
    evaluateApplicableAssertions([confirmed], noJson).result,
    'skipped',
  );
});
