import test from 'node:test';
import assert from 'node:assert/strict';
import {
  aggregateDocumentedResponseShape,
  aggregateObservedShape,
} from '../src/observe.js';
import type {
  DocumentationContract,
  Execution,
  ShapeField,
} from '../src/types.js';

test('explicit array-item fields take precedence over itemsType without duplicate shape paths', () => {
  const fields = [
    { name: 'tags', path: 'tags', type: 'array', itemsType: 'string' },
    { name: 'item', path: 'tags[]', type: 'number', nullable: true },
  ];
  for (const ordered of [fields, [...fields].reverse()]) {
    const shape = aggregateDocumentedResponseShape([], ordered);
    assert.equal(shape.fields.length, 2);
    assert.deepEqual(
      shape.fields.find((field) => field.path === 'tags[]')?.types,
      ['number', 'null'],
    );
  }
});

test('aggregates nested fields, arrays, types and presence', () => {
  const executions: Execution[] = [
    {
      id: 'a',
      response: {
        status: 200,
        json: { items: [{ latency: 12, details: [] }], status: 'OK' },
      },
    },
    {
      id: 'b',
      response: {
        status: 200,
        json: { items: [{ latency: 14 }], status: 'OK' },
      },
    },
  ];
  const shape = aggregateObservedShape(executions);
  const byPath: Map<string, ShapeField> = new Map(
    shape.fields.map((f) => [f.path, f]),
  );
  assert.deepEqual(byPath.get('items[].latency').types, ['integer']);
  assert.equal(byPath.get('items[].latency').observedIn, 2);
  assert.equal(byPath.get('items[].details').observedIn, 1);
});

test('does not count HTTP 200 application failures as successful response shapes', () => {
  const contract: DocumentationContract = {
    successCriteria: {
      applicationStatus: { path: 'status', acceptedValues: ['OK'] },
    },
  };
  const executions: Execution[] = [
    {
      id: 'bad',
      response: { status: 200, json: { status: 'INVALID_PARAMETERS' } },
    },
    {
      id: 'good',
      response: { status: 200, json: { status: 'OK', items: [] } },
    },
  ];
  const shape = aggregateObservedShape(executions, contract);
  assert.equal(shape.successfulJsonExecutions, 1);
  assert.ok(shape.fields.some((f) => f.path === 'items'));
});

test('preserves every nested array dimension in observed matrix paths', () => {
  const shape = aggregateObservedShape([
    {
      id: 'matrix',
      response: {
        status: 200,
        json: {
          scores: [
            [0, 4114],
            [7519, 0],
          ],
        },
      },
    },
  ]);
  const byPath: Map<string, ShapeField> = new Map(
    shape.fields.map((field) => [field.path, field]),
  );
  assert.deepEqual(byPath.get('scores').types, ['array']);
  assert.deepEqual(byPath.get('scores[]').types, ['array']);
  assert.deepEqual(byPath.get('scores[][]').types, ['integer']);
});
