import test from 'node:test';
import assert from 'node:assert/strict';
import { compareResponseJson } from '../src/response-diff.js';

test('records structural and value changes without semantic conclusions', () => {
  const baseline = {
    items: [{ latency: { value: 10 }, groups: [{ details: [{ x: 1 }] }] }],
  };
  const probe = { items: [{ latency: { value: 12 }, groups: [{}] }] };
  const diff = compareResponseJson(baseline, probe);
  assert.equal(diff.completed, true);
  assert.equal(diff.sameStructure, false);
  assert.ok(diff.removedPaths.includes('items[].groups[].details'));
  assert.ok(
    diff.changedValuePaths.some((x) => x.path === 'items[].latency.value'),
  );
});
