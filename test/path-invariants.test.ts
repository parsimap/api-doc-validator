import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeOperationPath, operationPathsMatch } from '../src/postman.js';

function generatedPaths(seed: number, count: number): string[] {
  let state = seed >>> 0;
  const next = () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state;
  };
  const segments = [
    'items',
    'users',
    'v1',
    '{id}',
    ':name',
    '%E0%A4%A',
    '{{tenant}}',
  ];
  return Array.from({ length: count }, () => {
    const length = 1 + (next() % 4);
    const path = Array.from(
      { length },
      () => segments[next() % segments.length],
    ).join('/');
    return `${next() % 2 ? '/' : ''}${path}${next() % 2 ? '/' : ''}${next() % 2 ? '?q=1' : ''}${next() % 2 ? '#fragment' : ''}`;
  });
}

test('operation path normalization is idempotent and never throws for seeded inputs', () => {
  for (const value of generatedPaths(0x5eed1234, 250)) {
    const once = normalizeOperationPath(value);
    assert.equal(normalizeOperationPath(once), once, value);
  }
});

test('operation matching is symmetric and ignores query, fragment, and trailing slash', () => {
  const left = generatedPaths(0x1234abcd, 250);
  const right = generatedPaths(0xcafef00d, 250);
  for (const [index, value] of left.entries()) {
    const pair = right[index];
    assert.equal(
      operationPathsMatch(value, pair),
      operationPathsMatch(pair, value),
      `${value} <> ${pair}`,
    );
    assert.equal(
      normalizeOperationPath(`${value.split(/[?#]/)[0]}?x=1#part`),
      normalizeOperationPath(value),
      value,
    );
    assert.equal(
      normalizeOperationPath(`${value.split(/[?#]/)[0]}/`),
      normalizeOperationPath(value),
      value,
    );
  }
});

test('one template segment matches exactly one concrete segment', () => {
  assert.equal(operationPathsMatch('/items/{id}', '/items/42'), true);
  assert.equal(operationPathsMatch('/items/{id}', '/items/42/details'), false);
  assert.equal(operationPathsMatch('/items/{id}', '/items'), false);
  assert.equal(
    normalizeOperationPath('https://{{host}}/v1/items'),
    '/v1/items',
  );
});
